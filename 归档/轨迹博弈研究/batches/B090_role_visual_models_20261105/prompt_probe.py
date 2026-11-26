"""Compare input formats with an identical recorded role observation."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import ActorState,ObservedActor,ObservationSample,GoalSpec,ActionCandidate
from trajectory_game.role_decision import RoleDecisionRequest
from trajectory_game.role_model_adapter import VisualRoleAdapter


def restore_request(raw):
    raw=dict(raw)
    raw['own_state']=ActorState(**raw['own_state'])
    raw['final_goal']=GoalSpec(**raw['final_goal'])
    raw['history']=tuple(ObservationSample(**dict(s,own_state=ActorState(**s['own_state']),
                      observed_actors=tuple(ObservedActor(**a) for a in s['observed_actors']))) for s in raw['history'])
    raw['candidates']=tuple(ActionCandidate(**dict(c,goal=GoalSpec(**c['goal']))) for c in raw['candidates'])
    return RoleDecisionRequest(**raw)


def main():
    import numpy as np
    from PIL import Image
    import torch
    parser=argparse.ArgumentParser();parser.add_argument('--episode',type=Path,required=True)
    parser.add_argument('--frame',type=int,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=False)
    config=load_run_spec(args.episode/'resolved_run_spec.json')
    actor=next(a for a in config.scene.actors if a.kind=='pedestrian')
    record_path=args.episode/'model_inputs'/actor.actor_id/f'{args.frame:06d}.json'
    record=json.loads(record_path.read_bytes())
    request=restore_request(record['request'])
    image_path=args.episode/record['input_image']
    assert sha256(image_path.read_bytes()).hexdigest()==record['input_image_sha256']
    rgb=np.asarray(Image.open(image_path).convert('RGB')).copy()
    model=VisualRoleAdapter(config.resources,args.out/'loaded',actor)
    gpu_runtime={'cuda_device_count':torch.cuda.device_count(),'cuda_device_index':torch.cuda.current_device(),
                 'allocated_bytes':torch.cuda.memory_allocated(),
                 'gpu_inventory':subprocess.check_output(['nvidia-smi','--query-gpu=index,uuid,name','--format=csv,noheader'],text=True),
                 'compute_apps':subprocess.check_output(['nvidia-smi','--query-compute-apps=pid,gpu_uuid,used_gpu_memory','--format=csv,noheader'],text=True)}
    assert gpu_runtime['cuda_device_count']==1 and gpu_runtime['cuda_device_index']==0
    assert config.resources['gpu_uuid'] in gpu_runtime['gpu_inventory'] and gpu_runtime['allocated_bytes']>0
    results=[]
    try:
        for condition,geometry in [('centers_only',False),('body_geometry',True)]:
            model.cfg=dict(actor.behavior['visual_model'],body_geometry=geometry)
            model.output=args.out/condition/'model_inputs'/actor.actor_id
            model.output.mkdir(parents=True)
            with torch.random.fork_rng(devices=[0]):
                torch.manual_seed(config.episodes[0]['seed'])
                response=model.decide(request,rgb,record['sensor_native_frame'])
            result=json.loads((model.output/f'{args.frame:06d}.json').read_bytes())
            results.append({'condition':condition,'candidate_id':response.candidate_id,
                            'raw_response':response.raw_response,'evidence':dict(response.evidence),
                            'prompt_sha256':sha256(result['prompt'].encode()).hexdigest()})
    finally:model.release_model()
    payload={'source_episode':str(args.episode),'frame':args.frame,
             'source_record_sha256':sha256(record_path.read_bytes()).hexdigest(),
             'source_image_sha256':sha256(image_path.read_bytes()).hexdigest(),
             'fixed_fields':['RGB','request','history','goal','candidates','weights','seed'],
             'gpu_runtime':gpu_runtime,
             'results':results}
    (args.out/'result.json').write_text(json.dumps(payload,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'choices':{r['condition']:r['candidate_id'] for r in results}}))


if __name__=='__main__':main()
