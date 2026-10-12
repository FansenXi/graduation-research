"""Bounded parent-only Goal task screening with isolated resident GPU workers."""
import argparse
from copy import deepcopy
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
from confirm_regression import configure,signatures,save,read,now
from confirmation_contract import choose_mode,split_indices
from task_screen_contract import validate_design,summarise,shortlist,freeze_selection


def parent_worker(root,checkpoint,identity,execution,wid,commands,results,output):
    with (Path(output)/'logs'/f'worker-{wid}.log').open('x',buffering=1) as log:
        sys.stdout=log;sys.stderr=log
        try:
            configure(root)
            import numpy as np
            import torch
            torch.set_num_threads(4)
            torch.serialization.add_safe_globals([np.core.multiarray._reconstruct,np.ndarray,np.dtype,np.dtypes.Float64DType,np.dtypes.Float32DType])
            from pilot_core import rollout,array_hash,digest,file_hash
            from runtime import load_runtime,predictor
            start=time.perf_counter()
            with (Path(root)/'cache/confirmation-model-load.lock').open('a+') as lock:
                fcntl.flock(lock.fileno(),fcntl.LOCK_EX)
                u,cfg,components=load_runtime(Path(root)/'openvla-oft',checkpoint)
            from libero.libero import benchmark
            suite=benchmark.get_benchmark_dict()['libero_goal'](task_order_index=0)
            tasks={suite.get_task(i).name:(i,suite.get_task(i)) for i in range(suite.n_tasks)}
            history=Path(root)/'runs/parent-history';bank=read(history/'bank.json')
            if bank['policy_sha256']!=identity['sha256'] or file_hash(history/'bank.json')!=execution['history_bank_sha256']:
                raise ValueError('History bank identity changed')
            fixed_trace=next(t for t in bank['banks'] if t['task']=='put_the_bowl_on_the_stove')
            if file_hash(history/fixed_trace['path'])!=fixed_trace['sha256']:raise ValueError('History trace changed')
            with np.load(history/fixed_trace['path'],allow_pickle=False) as trace:
                fixed={k:trace[k][0].copy() for k in ('full_image','wrist_image','state')}
            actions=np.asarray(predictor(u,cfg,components,tasks[fixed_trace['task']][1].language)(deepcopy(fixed)),dtype=np.float32)
            processed=np.stack([u.process_action(a.copy(),cfg.model_family) for a in actions])
            if actions.shape!=(8,7) or processed.shape!=(8,7) or not np.isfinite(actions).all() or not np.isfinite(processed).all():
                raise ValueError('Invalid fixed-input prediction')
            results.put({'kind':'ready','worker':wid,'pid':os.getpid(),'load_seconds':time.perf_counter()-start,
                         'fixed_actions':actions.tolist(),'fixed_commands':processed.tolist(),'cuda_reserved_bytes':torch.cuda.memory_reserved()})
            cached_states={};resize=u.get_image_resize_size(cfg)
            while True:
                job=commands.get()
                if job is None:break
                if signatures(checkpoint)!=job['model_signature']:raise ValueError('Checkpoint changed')
                folder=Path(output)/'jobs'/job['id'];folder.mkdir(parents=True,exist_ok=False)
                start=time.perf_counter();before=resource.getrusage(resource.RUSAGE_SELF)
                env=None;active_task=None;rows=[];example_statuses=set()
                try:
                    with (folder/'episodes.jsonl').open('x',buffering=1) as records:
                        for case in job['cases']:
                            name=case['task'];index=case['initial_state_id'];task_id,task=tasks[name]
                            if name not in cached_states:cached_states[name]=suite.get_task_init_states(task_id)
                            if len(cached_states[name])<50:raise ValueError('Official initial-state pool incomplete')
                            state=np.asarray(cached_states[name][index],dtype=np.float64)
                            seed=int(digest([cfg.seed,name,index])[:8],16)%(2**31)
                            u.set_seed_everywhere(seed)
                            if name!=active_task:
                                if env is not None:env.close()
                                env,language=u.get_libero_env(task,cfg.model_family,cfg.env_img_res)
                                active_task=name;infer=predictor(u,cfg,components,language)
                            env.seed(0)
                            outcome,trace=rollout(env,state,lambda obs:u.prepare_observation(obs,resize)[0],infer,
                                lambda action:u.process_action(action,cfg.model_family),u.get_libero_dummy_action(cfg.model_family),
                                max_steps=u.TASK_MAX_STEPS[cfg.task_suite_name],wait_steps=cfg.num_steps_wait,
                                chunk_size=cfg.num_open_loop_steps,sync=torch.cuda.synchronize,capture=True)
                            row={'task':name,'initial_state_id':index,'initial_state_sha256':array_hash(state),
                                 'seed':seed,'policy_sha256':identity['sha256'],'execution_config_sha256':execution['sha256'],
                                 'phase':job['phase'],**outcome}
                            if trace['query_step'].size:
                                filename=f'{name}--{index:03d}.npz'
                                fields=('query_step','state','action_chunks','executed_actions')
                                np.savez_compressed(folder/filename,**{k:trace[k] for k in fields})
                                row['trace']=str(folder/filename);row['trace_sha256']=file_hash(folder/filename)
                                # A few query-frame examples aid diagnosis without changing rollout timing.
                                example=(name,outcome['status'])
                                if job['phase']=='screen' and example not in example_statuses:
                                    image_file=folder/(filename[:-4]+'--inputs.npz')
                                    np.savez_compressed(image_file,**{k:trace[k] for k in ('query_step','full_image','wrist_image','state')})
                                    row['diagnostic_inputs']=str(image_file);row['diagnostic_inputs_sha256']=file_hash(image_file)
                                    example_statuses.add(example)
                            records.write(json.dumps(row,allow_nan=False)+'\n');records.flush();rows.append(row)
                            print('CASE',job['id'],name,index,outcome['status'],outcome['steps'],flush=True)
                            if outcome['status']=='error':raise RuntimeError(outcome['error'])
                finally:
                    if env is not None:env.close()
                after=resource.getrusage(resource.RUSAGE_SELF)
                results.put({'kind':'result','worker':wid,'job':job['id'],'rows':rows,'wall_seconds':time.perf_counter()-start,
                             'cpu_seconds':after.ru_utime+after.ru_stime-before.ru_utime-before.ru_stime})
        except BaseException as exc:
            print(traceback.format_exc(),flush=True)
            results.put({'kind':'fatal','worker':wid,'error':f'{type(exc).__name__}: {exc}','traceback':traceback.format_exc()})


def trace_equivalence(a,b,atol):
    import numpy as np
    def index(rows):
        result={(r['task'],r['initial_state_id']):r for r in rows}
        if len(result)!=len(rows):raise ValueError('Duplicate calibration case')
        return result
    left,right=index(a),index(b)
    if left.keys()!=right.keys():raise ValueError('Calibration coverage differs')
    mismatch=[];maximum=0.
    for case,x in left.items():
        y=right[case]
        for key in ('status','success','steps','queries','seed','initial_state_sha256','policy_sha256'):
            if x[key]!=y[key]:mismatch.append([*case,key])
        with np.load(x['trace'],allow_pickle=False) as tx,np.load(y['trace'],allow_pickle=False) as ty:
            for key in ('query_step','state','action_chunks','executed_actions'):
                p,q=tx[key],ty[key]
                if p.shape!=q.shape or not np.isfinite(p).all() or not np.isfinite(q).all():
                    mismatch.append([*case,key+'-invalid']);continue
                delta=float(np.max(np.abs(p-q))) if p.size else 0.
                if not np.isfinite(delta):mismatch.append([*case,key+'-nonfinite']);continue
                maximum=max(maximum,delta)
                if delta>atol:mismatch.append([*case,key])
    return {'equivalent':not mismatch,'mismatches':mismatch,'max_abs_difference':maximum}


class ScreenSession:
    def __init__(self,args):
        self.root=Path(args.root).resolve();self.output=Path(args.output).resolve();self.design_path=Path(args.design).resolve()
        self.design=validate_design(read(self.design_path));self.checkpoint=self.root/'models/parent-runtime'
        self.processes=[];self.commands=[];self.queue=mp.get_context('spawn').Queue();self.monitor=None
        self.state={'design_id':self.design['design_id'],'completed':False,'stage':'preflight','started_at_utc':now(),
                    'confirmation_accessed':False,'child_evaluated':False,'training_performed':False,'rollouts_completed':0}

    def publish(self):self.state['updated_at_utc']=now();save(self.output/'session.json',self.state)
    def change(self,stage):self.state['stage']=stage;self.publish();print('STAGE',stage,flush=True)

    def result(self):
        deadline=time.monotonic()+900
        while time.monotonic()<deadline:
            try:r=self.queue.get(timeout=2)
            except queue.Empty:
                if any(p.exitcode is not None for p in self.processes):raise RuntimeError('Worker exited before response')
                continue
            if r['kind']=='fatal':raise RuntimeError(str(r))
            return r
        raise TimeoutError('Worker response deadline exceeded')

    def execute(self,phase,cases,mode):
        jobs=[]
        for worker,indices in enumerate(split_indices(range(len(cases)),mode)):
            if indices:jobs.append({'id':f'{phase}-{worker}','phase':phase,'worker':worker,'cases':[cases[i] for i in indices],'model_signature':self.signature})
        started=time.perf_counter();results=[]
        for job in jobs:self.commands[job['worker']].put(job)
        expected={j['id'] for j in jobs}
        while expected:
            r=self.result()
            if r.get('job') not in expected:raise ValueError('Unexpected/duplicate worker result')
            expected.remove(r['job']);results.append(r)
        rows=sorted([row for r in results for row in r['rows']],key=lambda r:(r['task'],r['initial_state_id']))
        wall=time.perf_counter()-started
        save(self.output/'phases'/f'{phase}.json',{'jobs':jobs,'results':results,'wall_seconds':wall})
        self.state['rollouts_completed']+=len(rows);self.publish()
        return rows,wall

    def run(self):
        pilot=configure(self.root)
        from pilot_core import file_hash,digest
        from runtime import checkpoint_identity,runtime_versions,check_repo
        self.output.mkdir(parents=True,exist_ok=False)
        for directory in ('logs','jobs','phases'):(self.output/directory).mkdir()
        self.publish();check_repo(self.root/'openvla-oft')
        lock=read(pilot/'source_lock.json');libero=self.root/'LIBERO'
        if subprocess.check_output(['git','-C',str(libero),'rev-parse','HEAD'],text=True).strip()!=lock['repositories']['libero']['commit']:
            raise ValueError('LIBERO commit mismatch')
        if subprocess.check_output(['git','-C',str(libero),'diff','--name-only'],text=True).strip():raise ValueError('LIBERO tracked source modified')
        self.identity=checkpoint_identity(self.checkpoint)
        if self.identity['sha256']!=self.design['parent_sha256']:raise ValueError('Parent model changed')
        self.signature=signatures(self.checkpoint)
        source_paths=[Path(__file__),Path(__file__).with_name('task_screen_contract.py'),Path(__file__).with_name('confirm_regression.py'),Path(__file__).with_name('confirmation_contract.py'),pilot/'pilot_core.py',pilot/'runtime.py',pilot/'pilot.json',self.design_path]
        self.source_hashes={str(p):file_hash(p) for p in source_paths}
        execution={'suite':'libero_goal','task_order_index':0,'config':read(pilot/'pilot.json')['official_smoke_eval'],
                   'parent_sha256':self.identity['sha256'],'sources':self.source_hashes,'packages':runtime_versions(),
                   'source_lock':{'oft':lock['repositories']['oft']['commit'],'libero':lock['repositories']['libero']['commit']},
                   'history_bank_sha256':file_hash(self.root/'runs/parent-history/bank.json'),'env_seed':0,
                   'algorithm':'Unchanged canonical scalar rollout; process-local RNG; passive query-frame diagnostic capture'}
        execution['sha256']=digest(execution);self.state['execution']=execution;self.state['identity']=self.identity
        self.change('load_parent_workers');ready=[];ctx=mp.get_context('spawn')
        for wid in range(4):
            commands=ctx.Queue();self.commands.append(commands)
            process=ctx.Process(target=parent_worker,args=(str(self.root),str(self.checkpoint),self.identity,execution,wid,commands,self.queue,str(self.output)))
            process.start();self.processes.append(process);r=self.result()
            if r['kind']!='ready' or r['worker']!=wid:raise ValueError('Unexpected readiness')
            ready.append(r);save(self.output/'worker-readiness.json',ready)
        import numpy as np
        for r in ready[1:]:
            for key in ('fixed_actions','fixed_commands'):
                x,y=np.asarray(ready[0][key]),np.asarray(r[key])
                if x.shape!=y.shape or not np.isfinite(x).all() or not np.isfinite(y).all() or np.max(np.abs(x-y))>self.design['numeric_atol']:
                    raise ValueError('Parent replicas differ on fixed input')
        self.monitor=subprocess.Popen(['nvidia-smi','--query-gpu=timestamp,utilization.gpu,memory.used','--format=csv,noheader','-lms','500'],stdout=(self.output/'gpu-telemetry.csv').open('x'),stderr=subprocess.DEVNULL)
        self.change('profile');cases=self.design['profile_cases']
        base,wall=self.execute('profile-serial',cases,1)
        repeated,_=self.execute('profile-serial-repeat',cases,1)
        native=trace_equivalence(base,repeated,self.design['numeric_atol'])
        profiles=[{'mode':1,'wall_seconds':wall,'equivalent':True,'native_repeat':native}]
        for mode in (2,4):
            rows,elapsed=self.execute(f'profile-{mode}',cases,mode)
            equivalent=trace_equivalence(base,rows,self.design['numeric_atol'])
            equivalent['equivalent']=equivalent['equivalent'] and native['equivalent']
            profiles.append({'mode':mode,'wall_seconds':elapsed,**equivalent})
        mode=choose_mode(profiles);self.state.update(selected_mode=mode,profiles=profiles);self.publish()
        self.change('screen')
        names=[t['task'] for t in self.design['tasks']]
        cases=[{'task':t,'initial_state_id':i} for t in names for i in range(*self.design['screen_indices'])]
        rows,wall=self.execute('screen',cases,mode)
        summary=summarise(rows,self.design,names,range(*self.design['screen_indices']),'screen')
        candidates=shortlist(self.design,summary);save(self.output/'screen-summary.json',{'tasks':summary,'shortlist':candidates,'wall_seconds':wall,'selection_uses_child':False})
        rounds=[]
        if candidates:
            self.change('characterise')
            cases=[{'task':t['task'],'initial_state_id':i} for t in candidates for i in range(*self.design['characterise_indices'])]
            for repeat in (1,2):
                rows,_=self.execute(f'characterise-{repeat}',cases,mode);rounds.append(rows)
        frozen=freeze_selection(self.design,candidates,rounds)
        frozen.update(design_sha256=file_hash(self.design_path),execution_sha256=execution['sha256'],parent_sha256=self.identity['sha256'],created_at_utc=now(),reserved_indices=self.design['reserved_indices'])
        self.change('final_integrity')
        if signatures(self.checkpoint)!=self.signature or checkpoint_identity(self.checkpoint)['sha256']!=self.identity['sha256']:
            raise ValueError('Parent checkpoint changed during screen')
        if any(file_hash(p)!=sha for p,sha in self.source_hashes.items()):raise ValueError('Frozen source changed during screen')
        if self.state['rollouts_completed']>self.design['maximum_rollouts']:raise ValueError('Budget exceeded')
        save(self.output/'selection.json',frozen)
        self.state.update(completed=True,stage='complete',selection_status=frozen['status'],selected_tasks=frozen['selected_tasks'],finished_at_utc=now())
        self.publish();print('SCREEN_COMPLETE',frozen['status'],flush=True)

    def stop(self):
        for q in self.commands:q.put(None)
        for p in self.processes:p.join(timeout=5)
        for p in self.processes:
            if p.is_alive():p.terminate();p.join(timeout=5)
        if self.monitor is not None:self.monitor.terminate();self.monitor.wait(timeout=5)


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',default='/root/autodl-tmp/graduation-research')
    p.add_argument('--design',required=True);p.add_argument('--output');p.add_argument('--dry-run',action='store_true')
    a=p.parse_args();d=validate_design(read(a.design))
    if a.dry_run:
        print(json.dumps({'screen_rollouts':80,'maximum_characterisation_rollouts':80,'calibration_rollouts':12,'maximum_rollouts':172,'parent_only':True,'child_evaluated':False,'reserved_pool_executions':0,'tasks':d['tasks']},indent=2));return
    if not a.output:p.error('--output required for GPU execution')
    session=ScreenSession(a)
    def interrupted(signum,frame):raise InterruptedError(f'Interrupted by {signum}')
    signal.signal(signal.SIGINT,interrupted);signal.signal(signal.SIGTERM,interrupted)
    with (session.root/'cache/parent-gpu.lock').open('a+') as lock:
        fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        busy=subprocess.check_output(['nvidia-smi','--query-compute-apps=pid','--format=csv,noheader,nounits'],text=True)
        if any(line.strip().isdigit() for line in busy.splitlines()):raise RuntimeError('GPU already busy')
        try:session.run()
        except BaseException as exc:
            if session.output.exists():session.state.update(stage='failed',error=f'{type(exc).__name__}: {exc}',traceback=traceback.format_exc());session.publish()
            raise
        finally:session.stop()


if __name__=='__main__':main()
