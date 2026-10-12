"""Canonical multi-policy task worker; parent history is used only for fixed-input warmup."""
from copy import deepcopy
import fcntl
import json
import os
from pathlib import Path
import resource
import sys
import time
import traceback
from confirm_regression import configure,signatures,read


def policy_worker(root,checkpoint,identity,execution,wid,commands,results,output):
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
            if bank['policy_sha256']!=execution['history_policy_sha256'] or file_hash(history/'bank.json')!=execution['history_bank_sha256']:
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
                        for index in job['indices']:
                            case={'task':execution['task'],'initial_state_id':index}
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
                                 'phase':job['phase'],'repeat_id':job.get('repeat_id'),**outcome}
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
