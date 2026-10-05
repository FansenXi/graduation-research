"""Explicit task/initial-state evaluator with JSONL errors and optional fixed-input banks."""
import argparse
import json
from pathlib import Path
from time import perf_counter
import numpy as np
from pilot_core import rollout,array_hash,digest,file_hash
from runtime import ROOT,load_runtime,predictor,checkpoint_identity,runtime_versions

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--repo',required=True);p.add_argument('--checkpoint',required=True)
    p.add_argument('--output',required=True);p.add_argument('--partition',choices=['history','exploratory_evaluation','reserved_confirmation'],required=True)
    p.add_argument('--capture-inputs',action='store_true');a=p.parse_args()
    output=Path(a.output).resolve();checkpoint=Path(a.checkpoint).resolve();repo=Path(a.repo).resolve()
    output.mkdir(parents=True,exist_ok=False)
    run_start=perf_counter()
    pilot=json.loads((ROOT/'pilot.json').read_text());lock=json.loads((ROOT/'source_lock.json').read_text())
    identity=checkpoint_identity(checkpoint)
    start=perf_counter();u,cfg,components=load_runtime(repo,checkpoint);load_seconds=perf_counter()-start
    import torch
    from libero.libero import benchmark
    import subprocess
    libero_root=Path(benchmark.__file__).resolve().parents[3]
    libero_commit=subprocess.check_output(['git','-C',str(libero_root),'rev-parse','HEAD'],text=True).strip()
    if libero_commit!=lock['repositories']['libero']['commit']:raise ValueError('LIBERO commit mismatch')
    if subprocess.check_output(['git','-C',str(libero_root),'diff','--name-only'],text=True).strip():
        raise ValueError('Tracked LIBERO source differs from pinned commit')
    suite=benchmark.get_benchmark_dict()[pilot['suite']](task_order_index=pilot['task_order_index'])
    names={suite.get_task(i).name:i for i in range(suite.n_tasks)}
    selected=[pilot['target_task']]+pilot['old_tasks']
    indices=list(range(*pilot['initial_state_partition'][a.partition]))
    states={name:suite.get_task_init_states(names[name]) for name in selected}
    if any(len(v)<pilot['initial_state_partition']['minimum_pool_size'] for v in states.values()):
        raise ValueError('Too few initial states; revise protocol before using results')
    execution={'config':pilot['official_smoke_eval'],'partition':a.partition,'indices':indices,
       'oft_commit':lock['repositories']['oft']['commit'],'libero_commit':libero_commit,
       'evaluator_sha256':file_hash(__file__),'core_sha256':file_hash(ROOT/'pilot_core.py'),
       'runtime_sha256':file_hash(ROOT/'runtime.py'),'torch':torch.__version__,
       'cuda':torch.version.cuda,'gpu':torch.cuda.get_device_name(0),'env_seed':0,'packages':runtime_versions()}
    exec_hash=digest(execution)
    run_receipt={'checkpoint':str(checkpoint),'identity':identity,'execution':execution,
        'execution_sha256':exec_hash,'model_load_seconds':load_seconds,'completed':False}
    (output/'run.json').write_text(json.dumps(run_receipt,indent=2),encoding='utf-8')
    banks=[]
    with (output/'episodes.jsonl').open('x',encoding='utf-8') as stream:
        for name in selected:
            task=suite.get_task(names[name]);env=None
            for index in indices:
                state=np.asarray(states[name][index],dtype=np.float64)
                seed=int(digest([cfg.seed,name,index])[:8],16)%(2**31)
                u.set_seed_everywhere(seed)
                base={'task':name,'initial_state_id':index,'initial_state_sha256':array_hash(state),
                      'seed':seed,'policy_sha256':identity['sha256'],'execution_config_sha256':exec_hash}
                try:
                    if env is None:env,language=u.get_libero_env(task,cfg.model_family,cfg.env_img_res)
                    env.seed(0)
                    resize=u.get_image_resize_size(cfg)
                    result,trace=rollout(env,state,lambda obs:u.prepare_observation(obs,resize)[0],
                        predictor(u,cfg,components,language),lambda action:u.process_action(action,cfg.model_family),
                        u.get_libero_dummy_action(cfg.model_family),max_steps=u.TASK_MAX_STEPS[cfg.task_suite_name],
                        wait_steps=cfg.num_steps_wait,chunk_size=cfg.num_open_loop_steps,
                        sync=torch.cuda.synchronize,capture=a.capture_inputs)
                except Exception as exc:
                    result={'status':'error','success':None,'error':f'{type(exc).__name__}: {exc}'};trace={}
                row={**base,**result,'trace_write_seconds':0.}
                if a.capture_inputs and len(trace.get('query_step',[])):
                    t=perf_counter();filename=f'{name}__{index:03d}.npz'
                    np.savez_compressed(output/filename,**trace)
                    row['trace_write_seconds']=perf_counter()-t;row['trace']=filename
                    banks.append({'path':filename,'sha256':file_hash(output/filename),'task':name,
                                  'language':task.language,'source_status':row['status'],'initial_state_id':index})
                stream.write(json.dumps(row,ensure_ascii=False)+'\n');stream.flush()
                if row['status']=='error' and env is not None:
                    try:env.close()
                    finally:env=None
            if env is not None:env.close()
    if a.capture_inputs:
        (output/'bank.json').write_text(json.dumps({'partition':a.partition,'policy_sha256':identity['sha256'],
            'execution_sha256':exec_hash,'banks':banks},ensure_ascii=False,indent=2),encoding='utf-8')
    run_receipt.update(completed=True,wall_seconds=perf_counter()-run_start)
    (output/'run.json').write_text(json.dumps(run_receipt,indent=2),encoding='utf-8')
    print(output/'episodes.jsonl')

if __name__=='__main__':main()
