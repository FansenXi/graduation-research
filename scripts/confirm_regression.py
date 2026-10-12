"""Persistent isolated model workers: equivalence/profile, repeats, then confirmation.

Uses the existing scalar policy and canonical rollout unchanged. No training,
quantisation, batch inference, soft reset, skipped wait, or shortened horizon.
"""
import argparse
from collections import defaultdict
from copy import deepcopy
from datetime import datetime, timezone
import fcntl
import json
import multiprocessing as mp
import os
from pathlib import Path
import queue
import resource
import signal
import subprocess
import sys
import time
import traceback
import uuid

from confirmation_contract import validate_design, split_indices, paired_counts, stable_against_reference, choose_mode


def now():return datetime.now(timezone.utc).isoformat()


def read(path):return json.loads(Path(path).read_text())


def save(path, value):
    path=Path(path);temp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    with temp.open('x') as f:
        json.dump(value,f,indent=2,allow_nan=False);f.flush();os.fsync(f.fileno())
    os.replace(temp,path)


def configure(root):
    root=Path(root)
    os.environ.update(USE_TF='0',USE_TORCH='1',WANDB_MODE='disabled',MUJOCO_GL='egl',CUDA_VISIBLE_DEVICES='0',
                      LIBERO_CONFIG_PATH=str(root/'cache/libero_config'),TOKENIZERS_PARALLELISM='false',
                      OMP_NUM_THREADS='4',MKL_NUM_THREADS='4',OPENBLAS_NUM_THREADS='1',
                      TF_NUM_INTRAOP_THREADS='1',TF_NUM_INTEROP_THREADS='1')
    soft,hard=resource.getrlimit(resource.RLIMIT_NOFILE)
    ceiling=65535 if hard==resource.RLIM_INFINITY else min(65535,hard)
    resource.setrlimit(resource.RLIMIT_NOFILE,(max(soft,ceiling),hard))
    pilot=root/'src/实验验证/vla_update_pilot';sys.path.insert(0,str(pilot))
    return pilot


def signatures(checkpoint):
    return {p.name:[p.stat().st_dev,p.stat().st_ino,p.stat().st_size,p.stat().st_mtime_ns,p.stat().st_ctime_ns]
            for p in Path(checkpoint).iterdir() if p.is_file() and p.suffix in ('.safetensors','.pt','.json','.model')
            and p.name not in ('config.json','generation_config.json') and not p.name.endswith('.bak')}


def worker(root, checkpoint, identity, execution, wid, commands, results, output):
    log=Path(output)/'logs'/f'worker-{wid}.log'
    with log.open('x',buffering=1) as stream:
        sys.stdout=stream;sys.stderr=stream
        try:
            pilot=configure(root)
            import numpy as np
            import torch
            torch.set_num_threads(4)
            torch.serialization.add_safe_globals([np.core.multiarray._reconstruct,np.ndarray,np.dtype,
                                                 np.dtypes.Float64DType,np.dtypes.Float32DType])
            from pilot_core import rollout,array_hash,digest,file_hash
            from runtime import load_runtime
            began=time.perf_counter()
            # Upstream model init writes auto-map/code files. Serialise those writes.
            with (Path(root)/'cache/confirmation-model-load.lock').open('a+') as lock:
                fcntl.flock(lock.fileno(),fcntl.LOCK_EX)
                upstream,cfg,components=load_runtime(Path(root)/'openvla-oft',checkpoint)
            from runtime import predictor
            from libero.libero import benchmark
            suite=benchmark.get_benchmark_dict()[execution['suite']](task_order_index=0)
            matches=[i for i in range(suite.n_tasks) if suite.get_task(i).name==execution['task']]
            if len(matches)!=1:raise ValueError('Task missing/duplicated')
            task=suite.get_task(matches[0]);states=suite.get_task_init_states(matches[0])
            if len(states)<50:raise ValueError('Official pool lacks 50 initial states')
            resize=upstream.get_image_resize_size(cfg)
            infer=predictor(upstream,cfg,components,task.language)
            # Warm fixed history inputs; no reserved initial state is executed.
            history=Path(root)/'runs/parent-history';bank=read(history/'bank.json')
            trace=next(t for t in bank['banks'] if t['task']==task.name)
            if file_hash(history/trace['path']) != trace['sha256']:
                raise ValueError('Fixed history trace changed')
            if bank['policy_sha256'] != execution['history_policy_sha256']:
                raise ValueError('History bank is from another parent')
            with np.load(history/trace['path'],allow_pickle=False) as data:
                fixed={k:data[k][0].copy() for k in ('full_image','wrist_image','state')}
            reference_fixed=np.asarray(infer(deepcopy(fixed)),dtype=np.float32)
            if reference_fixed.shape!=(8,7) or not np.isfinite(reference_fixed).all():
                raise ValueError('Invalid fixed-input action chunks')
            commands_fixed=np.stack([upstream.process_action(a.copy(),cfg.model_family) for a in reference_fixed])
            if commands_fixed.shape!=(8,7) or not np.isfinite(commands_fixed).all():
                raise ValueError('Invalid fixed-input processed commands')
            results.put({'kind':'ready','worker':wid,'pid':os.getpid(),'load_wall_seconds':time.perf_counter()-began,
                         'fixed_actions':reference_fixed.tolist(),'fixed_commands':commands_fixed.tolist(),
                         'cuda_allocated_bytes':torch.cuda.memory_allocated(),'cuda_reserved_bytes':torch.cuda.memory_reserved()})
            while True:
                job=commands.get()
                if job is None:break
                if signatures(checkpoint)!=job['model_signature']:
                    raise ValueError('Checkpoint changed during fixed session')
                env=None;rows=[];started=time.perf_counter()
                cpu_before=resource.getrusage(resource.RUSAGE_SELF)
                folder=Path(output)/'jobs'/job['id'];folder.mkdir(parents=True,exist_ok=False)
                try:
                    with (folder/'episodes.jsonl').open('x',buffering=1) as records:
                        for index in job['indices']:
                            state=np.asarray(states[index],dtype=np.float64)
                            seed=int(digest([cfg.seed,task.name,index])[:8],16)%(2**31)
                            upstream.set_seed_everywhere(seed)
                            if env is None:env,language=upstream.get_libero_env(task,cfg.model_family,cfg.env_img_res)
                            env.seed(0)
                            outcome,trace=rollout(env,state,lambda obs:upstream.prepare_observation(obs,resize)[0],
                                infer,lambda a:upstream.process_action(a,cfg.model_family),
                                upstream.get_libero_dummy_action(cfg.model_family),
                                max_steps=upstream.TASK_MAX_STEPS[cfg.task_suite_name],wait_steps=cfg.num_steps_wait,
                                chunk_size=cfg.num_open_loop_steps,sync=torch.cuda.synchronize,capture=job['capture'])
                            row={'task':task.name,'initial_state_id':index,'initial_state_sha256':array_hash(state),
                                 'seed':seed,'policy_sha256':identity['sha256'],'execution_config_sha256':execution['sha256'],
                                 'phase':job['phase'],'repeat_id':job.get('repeat_id'),**outcome}
                            if job['capture'] and outcome['status']!='error':
                                filename=f'{index:03d}.npz'
                                fields=('query_step','state','action_chunks','executed_actions')
                                np.savez_compressed(folder/filename,**{k:trace[k] for k in fields})
                                row['trace']=str(folder/filename)
                            records.write(json.dumps(row)+'\n');rows.append(row)
                            print('CASE',job['id'],index,row['status'],row['steps'],flush=True)
                            if outcome['status']=='error':raise RuntimeError(outcome['error'])
                finally:
                    if env is not None:env.close()
                cpu_after=resource.getrusage(resource.RUSAGE_SELF)
                results.put({'kind':'result','worker':wid,'job':job['id'],'rows':rows,
                             'wall_seconds':time.perf_counter()-started,
                             'cpu_seconds':cpu_after.ru_utime+cpu_after.ru_stime-cpu_before.ru_utime-cpu_before.ru_stime,
                             'cuda_peak_allocated_bytes':torch.cuda.max_memory_allocated(),
                             'cuda_peak_reserved_bytes':torch.cuda.max_memory_reserved()})
        except BaseException as exc:
            print(traceback.format_exc(),flush=True)
            results.put({'kind':'fatal','worker':wid,'error':f'{type(exc).__name__}: {exc}','traceback':traceback.format_exc()})


class Session:
    def __init__(self,args):
        self.args=args;self.root=Path(args.root);self.output=Path(args.output)
        self.design=validate_design(read(args.design));self.pilot=configure(self.root)
        self.design_path=Path(args.design);self.processes=[];self.commands=[];self.results=mp.get_context('spawn').Queue()
        self.workers_count=4;self.results_log=[];self.monitor=None
        self.state={'design_id':self.design['design_id'],'started_at_utc':now(),'stage':'preflight','completed':False,
                    'formal_rollouts':0,'confirmation_accessed':False,'shutdown_performed':False,'training_performed':False}
        self.checkpoints={'parent':self.root/'models/parent-runtime',
            'child':self.root/f"runs/{self.design['child_branch']}/checkpoints/{self.design['child_branch']}--500_chkpt"}
        self.historical={}
        for policy,name in [('parent','parent-explore'),('child','child500-explore')]:
            path=self.root/f"runs/{self.design['child_branch']}/evaluations/{name}/episodes.jsonl"
            self.historical[policy]=[r for r in map(json.loads,path.read_text().splitlines()) if r['task']==self.design['task']]
        if any(len(rows)!=20 for rows in self.historical.values()):raise ValueError('Exploratory reference incomplete')

    def publish(self):self.state['updated_at_utc']=now();save(self.output/'session.json',self.state)

    def change(self,stage):self.state['stage']=stage;self.publish();print('STAGE',stage,flush=True)

    def get_result(self):
        deadline=time.monotonic()+900
        while time.monotonic()<deadline:
            try:r=self.results.get(timeout=2)
            except queue.Empty:
                if any(p.exitcode is not None and p.exitcode!=0 for p in self.processes):
                    raise RuntimeError('Model worker exited unexpectedly')
                continue
            if r['kind']=='fatal':raise RuntimeError(str(r))
            self.results_log.append(r);return r
        raise TimeoutError('Worker response deadline exceeded')

    def jobs(self,phase,indices,mode,capture=False,repeat_id=None):
        lanes=2 if mode==4 else 1;jobs=[]
        for policy,offset in [('parent',0),('child',1)]:
            for lane,part in enumerate(split_indices(indices,lanes)):
                if not part:continue
                jobs.append({'id':f'{phase}-{policy}-{lane}','phase':phase,'indices':part,'capture':capture,
                             'policy':policy,'worker':offset+lane*2,'model_signature':self.sigs[policy],'repeat_id':repeat_id})
        return jobs

    def execute(self,jobs,mode):
        start=time.perf_counter();collected=[]
        if mode==1:
            for job in jobs:
                self.commands[job['worker']].put(job);r=self.get_result()
                if r.get('job')!=job['id']:raise ValueError('Unexpected result identity')
                collected.append(r)
        else:
            expected={job['id'] for job in jobs}
            for job in jobs:self.commands[job['worker']].put(job)
            while expected:
                r=self.get_result()
                if r.get('job') not in expected:raise ValueError('Unexpected/duplicate result')
                expected.remove(r['job']);collected.append(r)
        wall=time.perf_counter()-start
        grouped={policy:sorted([row for job in jobs if job['policy']==policy for r in collected if r['job']==job['id'] for row in r['rows']],key=lambda r:r['initial_state_id']) for policy in ('parent','child')}
        save(self.output/'phases'/f"{jobs[0]['phase']}.json",{'jobs':jobs,'results':collected,'wall_seconds':wall,'counts':paired_counts(grouped['parent'],grouped['child'])})
        return grouped,wall

    def trace_equivalence(self,a,b):
        import numpy as np
        mismatches=[];max_diff=0.
        for policy in ('parent','child'):
            left={r['initial_state_id']:r for r in a[policy]};right={r['initial_state_id']:r for r in b[policy]}
            if left.keys()!=right.keys():raise ValueError('Calibration cases differ')
            for index in left:
                x,y=left[index],right[index]
                for key in ('status','success','steps','queries','seed','initial_state_sha256','policy_sha256'):
                    if x[key]!=y[key]:mismatches.append([policy,index,key])
                with np.load(x['trace'],allow_pickle=False) as tx,np.load(y['trace'],allow_pickle=False) as ty:
                    for key in ('query_step','state','action_chunks','executed_actions'):
                        if tx[key].shape!=ty[key].shape:mismatches.append([policy,index,key+'-shape']);continue
                        if not np.isfinite(tx[key]).all() or not np.isfinite(ty[key]).all():
                            mismatches.append([policy,index,key+'-nonfinite']);continue
                        difference=float(np.max(np.abs(tx[key]-ty[key]))) if tx[key].size else 0.
                        if not np.isfinite(difference):
                            mismatches.append([policy,index,key+'-nonfinite-difference']);continue
                        max_diff=max(max_diff,difference)
                        if difference>self.design['numeric_action_atol']:mismatches.append([policy,index,key])
        return {'equivalent':not mismatches,'mismatches':mismatches,'max_abs_difference':max_diff}

    def run(self):
        from pilot_core import file_hash,digest
        from runtime import checkpoint_identity,runtime_versions,check_repo
        self.output.mkdir(parents=True,exist_ok=False)
        for name in ('logs','jobs','phases'):(self.output/name).mkdir()
        self.publish()
        self.state['design_sha256']=file_hash(self.design_path)
        self.state['runner_sha256']=file_hash(__file__)
        check_repo(self.root/'openvla-oft')
        lockdata=read(self.pilot/'source_lock.json')
        libero=self.root/'LIBERO'
        commit=subprocess.check_output(['git','-C',str(libero),'rev-parse','HEAD'],text=True).strip()
        if commit!=lockdata['repositories']['libero']['commit']:raise ValueError('LIBERO version changed')
        if subprocess.check_output(['git','-C',str(libero),'diff','--name-only'],text=True).strip():raise ValueError('LIBERO source modified')
        self.identities={};self.sigs={}
        for policy,path in self.checkpoints.items():
            self.identities[policy]=checkpoint_identity(path)
            if self.identities[policy]['sha256']!=self.design[policy+'_sha256']:raise ValueError('Frozen model identity differs')
            self.sigs[policy]=signatures(path)
        execution={'task':self.design['task'],'suite':self.design['suite'],'config':read(self.pilot/'pilot.json')['official_smoke_eval'],
            'core_sha256':file_hash(self.pilot/'pilot_core.py'),'runtime_sha256':file_hash(self.pilot/'runtime.py'),
            'oft_commit':lockdata['repositories']['oft']['commit'],'libero_commit':commit,'packages':runtime_versions(),
            'engine_sha256':file_hash(__file__),'contract_sha256':file_hash(Path(__file__).with_name('confirmation_contract.py')),
            'env_seed':0,'algorithm':'Existing batch-1 canonical rollout, isolated process RNG; models persist across jobs'}
        execution['history_policy_sha256']=self.identities['parent']['sha256']
        execution['history_bank_sha256']=file_hash(self.root/'runs/parent-history/bank.json')
        execution['sha256']=digest(execution);self.state['execution']=execution
        self.state['identities']=self.identities;self.state['signature_cache_scope']='Full SHA at session entry/end; inode,size,mtime,ctime checked before every job'
        ctx=mp.get_context('spawn')
        self.change('load_four_model_workers')
        ready=[]
        for wid in range(self.workers_count):
            commands=ctx.Queue();self.commands.append(commands)
            policy='parent' if wid%2==0 else 'child'
            p=ctx.Process(target=worker,args=(str(self.root),str(self.checkpoints[policy]),self.identities[policy],execution,wid,commands,self.results,str(self.output)))
            p.start();self.processes.append(p)
            r=self.get_result()
            if r['kind']!='ready' or r['worker']!=wid:raise ValueError('Unexpected worker readiness')
            ready.append(r);save(self.output/'worker-readiness.json',ready)
        # Compare fixed inputs across resident copies before numerical loop profiling.
        import numpy as np
        for a,b in [(ready[0],ready[2]),(ready[1],ready[3])]:
            for field in ('fixed_actions','fixed_commands'):
                x,y=np.asarray(a[field]),np.asarray(b[field])
                if x.shape!=y.shape or not np.isfinite(x).all() or not np.isfinite(y).all() or np.max(np.abs(x-y))>self.design['numeric_action_atol']:
                    raise ValueError('Resident model copies disagree on fixed input')
        self.monitor=subprocess.Popen(['nvidia-smi','--query-gpu=timestamp,utilization.gpu,memory.used,utilization.memory','--format=csv,noheader','-lms','500'],stdout=(self.output/'gpu-telemetry.csv').open('x'),stderr=subprocess.DEVNULL)
        self.change('equivalence_and_throughput')
        indices=self.design['profile_indices']
        base,wall=self.execute(self.jobs('profile-serial',indices,1,True),1)
        baseline_repeat,_=self.execute(self.jobs('profile-serial-repeat',indices,1,True),1)
        native=self.trace_equivalence(base,baseline_repeat)
        profiles=[{'mode':1,'wall_seconds':wall,'equivalent':True,'native_repeat':native}]
        for mode in (2,4):
            rows,elapsed=self.execute(self.jobs(f'profile-{mode}',indices,mode,True),mode)
            comparison=self.trace_equivalence(base,rows)
            # Never turn baseline instability into an inflated equivalence tolerance.
            comparison['equivalent']=comparison['equivalent'] and native['equivalent']
            profiles.append({'mode':mode,'wall_seconds':elapsed,**comparison})
        mode=choose_mode(profiles);self.state['selected_mode']=mode;self.state['profiles']=profiles;self.publish()
        save(self.output/'performance.json',{'profiles':profiles,'selected_mode':mode,'scope':'Small warm-model calibration; startup and all profiling overhead retained in session costs. No new evaluation algorithm claimed.'})
        self.change('repeat_exploratory_pool')
        stability=[];repeat_results=[]
        for round_id in (1,2):
            rows,wall=self.execute(self.jobs(f'repeat-{round_id}',range(*self.design['repeat_indices']),mode,False,round_id),mode)
            self.state['formal_rollouts']+=40
            checks={policy:stable_against_reference(rows[policy],self.historical[policy]) for policy in ('parent','child')}
            stability.append(checks);repeat_results.append({'round':round_id,'counts':paired_counts(rows['parent'],rows['child']),'stability':checks,'wall_seconds':wall})
            self.state['repeat_results']=repeat_results;self.publish()
        if all(check['stable'] for checks in stability for check in checks.values()):
            self.change('reserved_confirmation')
            self.state['confirmation_accessed']=True;self.publish()
            rows,wall=self.execute(self.jobs('confirmation',range(*self.design['confirmation_indices']),mode,False),mode)
            self.state['formal_rollouts']+=40;self.state['confirmation']={'counts':paired_counts(rows['parent'],rows['child']),'wall_seconds':wall}
        else:
            self.state['confirmation_skipped_reason']='Repeated exploratory outcomes differ from recorded reference; retain reserved pool and investigate stability first'
        self.change('final_integrity_check')
        for policy,path in self.checkpoints.items():
            if signatures(path)!=self.sigs[policy] or checkpoint_identity(path)['sha256']!=self.identities[policy]['sha256']:
                raise ValueError('Checkpoint changed during session')
        if file_hash(self.design_path)!=self.state['design_sha256'] or file_hash(__file__)!=self.state['runner_sha256']:
            raise ValueError('Frozen protocol/runner changed during execution')
        self.state.update(completed=True,stage='complete',finished_at_utc=now(),decision='UNDECIDED',
            scope='Repeatability and disjoint official initial-state pool only; no independent update-lineage generalisation or statistical acceptance guarantee')
        self.publish();print('CONFIRMATION_COMPLETE',self.output,flush=True)

    def stop(self):
        for command in self.commands:command.put(None)
        for p in self.processes:p.join(timeout=5)
        for p in self.processes:
            if p.is_alive():p.terminate();p.join(timeout=5)
        if self.monitor is not None:self.monitor.terminate();self.monitor.wait(timeout=5)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',default='/root/autodl-tmp/graduation-research')
    p.add_argument('--design',required=True);p.add_argument('--output',required=True)
    a=p.parse_args()
    def interrupted(signum,frame):raise InterruptedError(f'Session interrupted by signal {signum}')
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
    session=Session(a)
    with (session.root/'cache/parent-gpu.lock').open('a+') as lock:
        fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        busy=subprocess.check_output(['nvidia-smi','--query-compute-apps=pid','--format=csv,noheader,nounits'],text=True)
        if any(line.strip().isdigit() for line in busy.splitlines()):raise RuntimeError('GPU already in use')
        try:session.run()
        except BaseException as exc:
            if session.output.exists():
                session.state.update(stage='failed',error=f'{type(exc).__name__}: {exc}',traceback=traceback.format_exc());session.publish()
            raise
        finally:session.stop()


if __name__=='__main__':main()
