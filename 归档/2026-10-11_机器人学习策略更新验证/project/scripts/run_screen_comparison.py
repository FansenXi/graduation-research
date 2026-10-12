"""Compare a parent-only frozen harder task with an already selected child."""
import argparse
import fcntl
import json
import multiprocessing as mp
from pathlib import Path
import signal
import subprocess
from confirm_regression import Session,configure,read,save,now,signatures
from confirmation_contract import choose_mode,paired_counts,stable_against_reference
from policy_task_worker import policy_worker
from report_task_screen import inspect


def validate_comparison(d):
    if d['task']!='open_the_top_drawer_and_put_the_bowl_inside' or d['child_branch']!='dev-r0p5-lr5e-05-s1702' or d['child_step']!=500:
        raise ValueError('Frozen task/candidate changed')
    if d['repeat_indices']!=[10,30] or d['confirmation_indices']!=[30,50] or d['profile_indices']!=[10,11,12]:
        raise ValueError('Frozen development/holdout split changed')
    if d['repeat_rounds']!=2 or d['confirmation_rounds']!=1 or d['optimizer_updates']!=0 or d['retain_local_weights']:
        raise ValueError('Unexpected training, local weights or repeats')
    if d['profile_modes']!=[1,2,4] or d['profile_rollouts_maximum']!=24 or d['planned_formal_rollouts']!=120 or d['numeric_action_atol']!=1e-6:
        raise ValueError('Budget/tolerance changed')
    return d


class ComparisonSession(Session):
    def __init__(self,args):
        self.args=args;self.root=Path(args.root);self.output=Path(args.output);self.design_path=Path(args.design)
        self.design=validate_comparison(read(args.design));self.pilot=configure(self.root)
        self.processes=[];self.commands=[];self.results=mp.get_context('spawn').Queue();self.results_log=[];self.monitor=None;self.workers_count=4
        self.state={'design_id':self.design['design_id'],'started_at_utc':now(),'stage':'preflight','completed':False,
                    'formal_rollouts':0,'confirmation_accessed':False,'shutdown_performed':False,'training_performed':False}
        self.checkpoints={'parent':self.root/'models/parent-runtime','child':self.root/f"runs/{self.design['child_branch']}/checkpoints/{self.design['child_branch']}--500_chkpt"}
        from pilot_core import file_hash
        screen=self.root/'runs'/self.design['parent_screen_run'];self.selection_path=screen/'selection.json'
        previous=read(screen/'session.json');selection=read(self.selection_path)
        inspect(screen,read(screen/'design.json'))
        if not previous['completed'] or previous['stage']!='complete' or previous['confirmation_accessed'] or previous['child_evaluated']:
            raise ValueError('Parent-only selection must finish before child access')
        if (file_hash(self.selection_path)!=self.design['parent_screen_selection_sha256'] or
            selection['status']!='PARENT_TASKS_FROZEN' or
            [t['task'] for t in selection['selected_tasks']]!=[self.design['task']] or
            selection['parent_sha256']!=self.design['parent_sha256'] or
            previous['execution']['sha256']!=self.design['parent_screen_execution_sha256']):
            raise ValueError('Frozen parent screen identity mismatch')
        phase=read(screen/'phases/characterise-1.json')
        reference=[row for r in phase['results'] for row in r['rows'] if row['task']==self.design['task']]
        if len(reference)!=20 or sorted(r['initial_state_id'] for r in reference)!=list(range(10,30)):
            raise ValueError('Parent reference incomplete')
        self.historical={'parent':reference}

    def run(self):
            from pilot_core import file_hash,digest
            from runtime import checkpoint_identity,runtime_versions,check_repo
            self.output.mkdir(parents=True,exist_ok=False)
            for name in ('logs','jobs','phases'):(self.output/name).mkdir()
            self.publish()
            self.state['design_sha256']=file_hash(self.design_path)
            self.state['runner_sha256']=file_hash(__file__)
            dependencies=[Path(__file__).with_name('policy_task_worker.py'),Path(__file__).with_name('confirm_regression.py'),
                          Path(__file__).with_name('confirmation_contract.py'),self.pilot/'pilot_core.py',
                          self.pilot/'runtime.py',self.pilot/'pilot.json',self.root/'runs'/self.design['parent_screen_run']/'phases/characterise-1.json']
            self.dependency_hashes={str(p):file_hash(p) for p in dependencies}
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
                'worker_dependencies_sha256':self.dependency_hashes,
                'parent_screen_selection_sha256':self.design['parent_screen_selection_sha256'],
                'parent_screen_execution_sha256':self.design['parent_screen_execution_sha256'],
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
                p=ctx.Process(target=policy_worker,args=(str(self.root),str(self.checkpoints[policy]),self.identities[policy],execution,wid,commands,self.results,str(self.output)))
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
            mode=choose_mode(profiles);self.state['selected_mode']=mode;self.state['profiles']=profiles;self.state['profile_indices']=indices;self.publish()
            save(self.output/'performance.json',{'profiles':profiles,'selected_mode':mode,'scope':'Small warm-model calibration; startup and all profiling overhead retained in session costs. No new evaluation algorithm claimed.'})
            self.change('repeat_exploratory_pool')
            stability=[];repeat_results=[]
            for round_id in (1,2):
                rows,wall=self.execute(self.jobs(f'repeat-{round_id}',range(*self.design['repeat_indices']),mode,False,round_id),mode)
                self.state['formal_rollouts']+=40
                checks={'parent':stable_against_reference(rows['parent'],self.historical['parent'])}
                if round_id==1:
                    child_baseline=rows['child']
                    checks['child']={'stable':True,'changed_initial_states':[],'compared_cases':0,'baseline_established_this_round':True}
                else:
                    checks['child']=stable_against_reference(rows['child'],child_baseline)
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
            if (file_hash(self.design_path)!=self.state['design_sha256'] or file_hash(__file__)!=self.state['runner_sha256'] or
                any(file_hash(p)!=sha for p,sha in self.dependency_hashes.items()) or
                file_hash(self.selection_path)!=self.design['parent_screen_selection_sha256']):
                raise ValueError('Frozen protocol/runner changed during execution')
            self.state.update(completed=True,stage='complete',finished_at_utc=now(),decision='UNDECIDED',
                scope='Repeatability and disjoint official initial-state pool only; no independent update-lineage generalisation or statistical acceptance guarantee')
            self.publish();print('CONFIRMATION_COMPLETE',self.output,flush=True)


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',default='/root/autodl-tmp/graduation-research');p.add_argument('--design',required=True);p.add_argument('--output',required=True)
    a=p.parse_args();session=ComparisonSession(a)
    def interrupted(signum,frame):raise InterruptedError(f'Interrupted by {signum}')
    signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
    with (session.root/'cache/parent-gpu.lock').open('a+') as lock:
        fcntl.flock(lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
        busy=subprocess.check_output(['nvidia-smi','--query-compute-apps=pid','--format=csv,noheader,nounits'],text=True)
        if any(line.strip().isdigit() for line in busy.splitlines()):raise RuntimeError('GPU already busy')
        try:session.run()
        except BaseException as exc:
            if session.output.exists():session.state.update(stage='failed',error=f'{type(exc).__name__}: {exc}');session.publish()
            raise
        finally:session.stop()


if __name__=='__main__':main()
