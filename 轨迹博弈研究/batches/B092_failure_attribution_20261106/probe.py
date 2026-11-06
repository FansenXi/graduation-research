"""Frozen-input causal probes; all variants retain the recorded physical observation."""
import argparse
from collections import Counter
from dataclasses import fields, is_dataclass, replace
from hashlib import sha256
from itertools import permutations
import json
import math
import os
from pathlib import Path
import sys


def read(path):
    return json.loads(Path(path).read_bytes())


def write(path, data):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(data,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')


def device_copy(value, torch):
    if isinstance(value,torch.Tensor):return value.to('cuda').clone()
    if isinstance(value,tuple) and hasattr(value,'_fields'):return type(value)(*(device_copy(v,torch) for v in value))
    if is_dataclass(value):return type(value)(**{f.name:device_copy(getattr(value,f.name),torch) for f in fields(value)})
    if isinstance(value,tuple):return tuple(device_copy(v,torch) for v in value)
    if isinstance(value,list):return [device_copy(v,torch) for v in value]
    if isinstance(value,dict):return {k:device_copy(v,torch) for k,v in value.items()}
    return value


def load_driving_model(episode):
    resources=Path(read(episode/'resolved_run_spec.json')['resources']['resources_root']);repo=resources/'upstream/simlingo'
    sys.path[:0]=[read(episode/'resolved_run_spec.json')['resources']['carla_python'],str(repo),str(repo/'team_code'),str(repo/'Bench2Drive/leaderboard'),str(repo/'Bench2Drive/scenario_runner')]
    os.environ.update(HF_HUB_CACHE=str(resources/'assets/hf-cache'),HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',TOKENIZERS_PARALLELISM='false')
    import hydra
    from omegaconf import OmegaConf
    import torch
    from transformers import AutoProcessor
    torch.backends.cuda.matmul.allow_tf32=True;torch.backends.cudnn.benchmark=True
    torch.backends.cudnn.deterministic=False;torch.backends.cudnn.allow_tf32=True
    weight=resources/'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt'
    cfg=OmegaConf.load(weight.parent.parent.parent/'.hydra/config.yaml')
    cfg.model.vision_model.use_global_img=cfg.data_module.use_global_img
    processor=AutoProcessor.from_pretrained(cfg.model.vision_model.variant,trust_remote_code=True)
    tokenizer=processor.tokenizer if hasattr(processor,'tokenizer') else processor
    tokenizer.add_special_tokens({'additional_special_tokens':['<WAYPOINTS>','<WAYPOINTS_DIFF>','<ORG_WAYPOINTS_DIFF>','<ORG_WAYPOINTS>','<WAYPOINT_LAST>','<ROUTE>','<ROUTE_DIFF>','<TARGET_POINT>']})
    tokenizer.padding_side='left';original_dtype=torch.get_default_dtype();torch.set_default_dtype(torch.bfloat16)
    try:model=hydra.utils.instantiate(cfg.model,cfg_data_module=cfg.data_module,processor=processor,cache_dir=str(repo/'pretrained/InternVL2-1B'),_recursive_=False).cuda()
    finally:torch.set_default_dtype(original_dtype)
    model.load_state_dict(torch.load(weight,map_location='cpu',weights_only=False));model.eval()
    return model,tokenizer,torch


def geometry_summary(episode, frame):
    rows=[json.loads(line) for line in (episode/'steps.jsonl').read_bytes().splitlines()]
    states=rows[frame]['world_frame']['actors'];ego=states['ego'];ped=states['ped_01']
    def bounds(s):
        return [[min(p[k] for p in s['box_vertices_sl_m']),max(p[k] for p in s['box_vertices_sl_m'])] for k in range(2)]
    eb,pb=bounds(ego),bounds(ped)
    recent=rows[max(0,frame-20):frame+1]
    return {'information_mode':'simulator_geometry_diagnostic','observed_frame':frame,
        'ego_occupied_s_l_bounds_m':eb,'pedestrian_occupied_s_l_bounds_m':pb,
        'pedestrian_velocity_s_l_mps':ped['velocity_sl_m'],
        'pedestrian_displacement_last_second_s_l_m':[ped['position_sl_m'][k]-recent[0]['world_frame']['actors']['ped_01']['position_sl_m'][k] for k in range(2)],
        'ego_speed_mps':math.hypot(*ego['velocity_sl_m']),
        'pedestrian_ahead_distance_to_body_m':pb[0][0]-eb[0][1]}


def driving_probes(config, out):
    import numpy as np
    from trajectory_game.model_trace import describe
    model,tokenizer,torch=load_driving_model(Path(config['driving'][0]['episode']))
    results=[]
    try:
        for item in config['driving']:
            episode=Path(item['episode']);frame=item['frame'];file=episode/'model_input_audit'/f'{frame:06d}.pt'
            saved=torch.load(file,map_location='cpu',weights_only=False);recorded=read(file.with_suffix('.json'))
            assert sha256(file.read_bytes()).hexdigest()==recorded['network_calls'][0]['snapshot']['sha256']
            geometry=geometry_summary(episode,frame)
            variants=[('baseline',''),('repeat',''),('safety','<SAFETY>'),('instruction','<INSTRUCTION_FOLLOWING>'),
                ('geometry',json.dumps(geometry,separators=(',',':'))),
                ('progress','Follow the route and make progress. When a pedestrian remains outside your swept path, assess its motion and resume when safe. Use braking when the path is threatened.')]
            probes=[]
            for condition,extra in variants:
                parameters=device_copy(saved['args'],torch);kwargs=device_copy(saved['kwargs'],torch);data=parameters[0]
                if extra:
                    labels=[]
                    for label in (data.prompt,data.prompt_inference):
                        texts=[text.replace('Current speed:',extra+' Current speed:',1) for text in label.language_string]
                        encoded=tokenizer(texts,padding=True,return_tensors='pt',add_special_tokens=False)
                        ids=encoded['input_ids'].cuda();valid=ids!=tokenizer.pad_token_id
                        labels.append(label._replace(phrase_ids=ids,phrase_valid=valid,phrase_mask=valid,language_string=texts))
                    data=data._replace(prompt=labels[0],prompt_inference=labels[1]);parameters=(data,)+parameters[1:]
                before=sha256(json.dumps(describe(parameters),sort_keys=True).encode()).hexdigest()
                with torch.inference_mode():wps,route,language=model(*parameters,**kwargs)
                after=sha256(json.dumps(describe(parameters),sort_keys=True).encode()).hexdigest();assert before==after
                points=wps.detach().float().cpu().numpy();prediction=route.detach().float().cpu().numpy()
                probes.append({'condition':condition,'speed_proposal_mps':float(np.linalg.norm(points[0,0]-points[0,2])*2),
                    'speed_wps':points.tolist(),'route':prediction.tolist(),'language':language,'training':model.training,
                    'input_sha256':before,'camera_tensor':describe(data.camera_images),
                    'prompt':list(data.prompt.language_string),'target':describe(data.target_point),'speed':describe(data.vehicle_speed)})
            errors={'recorded_speed_wp_max_error_m':float(np.abs(np.asarray(probes[0]['speed_wps'])-recorded['prediction']['model']['speed_wps']).max()),
                    'recorded_route_max_error_m':float(np.abs(np.asarray(probes[0]['route'])-recorded['prediction']['model']['route']).max()),
                    'repeat_speed_wp_max_error_m':float(np.abs(np.asarray(probes[0]['speed_wps'])-probes[1]['speed_wps']).max())}
            assert max(errors.values())==0.,errors
            assert len({p['camera_tensor']['sha256'] for p in probes})==1
            result={'case':item['case'],'frame':frame,'snapshot_sha256':sha256(file.read_bytes()).hexdigest(),'source_episode':str(episode),
                    'geometry':geometry,'reproduction':errors,'probes':probes}
            results.append(result);write(out/'driving.json',results)
    finally:del model;torch.cuda.empty_cache()
    return results


def restore_request(raw):
    from trajectory_game.contracts import ActorState,ObservedActor,ObservationSample,GoalSpec,ActionCandidate
    from trajectory_game.role_decision import RoleDecisionRequest
    raw=dict(raw);raw['own_state']=ActorState(**raw['own_state']);raw['final_goal']=GoalSpec(**raw['final_goal'])
    raw['history']=tuple(ObservationSample(**dict(s,own_state=ActorState(**s['own_state']),observed_actors=tuple(ObservedActor(**a) for a in s['observed_actors']))) for s in raw['history'])
    raw['candidates']=tuple(ActionCandidate(**dict(c,goal=GoalSpec(**c['goal']))) for c in raw['candidates'])
    return RoleDecisionRequest(**raw)


def role_probes(config,out):
    import numpy as np
    from PIL import Image
    import torch
    from trajectory_game.configuration import load_run_spec
    from trajectory_game.role_model_adapter import VisualRoleAdapter
    results=[]
    for item in config['role']:
        episode=Path(item['episode']);frame=item['frame'];spec=load_run_spec(episode/'resolved_run_spec.json')
        actor=next(a for a in spec.scene.actors if a.kind=='pedestrian');file=episode/'model_inputs'/actor.actor_id/f'{frame:06d}.json'
        record=read(file);request=restore_request(record['request']);image_path=episode/record['input_image']
        assert sha256(image_path.read_bytes()).hexdigest()==record['input_image_sha256']
        rgb=np.asarray(Image.open(image_path).convert('RGB')).copy();caseout=out/f"role_{item['case']}_{frame}"
        model=VisualRoleAdapter(spec.resources,caseout/'loaded',actor);probes=[]
        geometry=geometry_summary(episode,request.observed_frame)
        def run(condition,order,extra=''):
            model.cfg=dict(actor.behavior['visual_model'],instruction=actor.behavior['visual_model']['instruction']+extra)
            model.output=caseout/condition/'model_inputs'/actor.actor_id;model.output.mkdir(parents=True)
            changed=replace(request,candidates=tuple(request.candidates[i] for i in order))
            if condition=='baseline':assert model._prompt(changed)==record['prompt'],'Baseline prompt differs'
            with torch.random.fork_rng(devices=[0]):
                torch.manual_seed(spec.episodes[0]['seed']);response=model.decide(changed,rgb,record['sensor_native_frame'])
            actual=read(model.output/f'{frame:06d}.json');choice=next(c for c in request.candidates if c.candidate_id==response.candidate_id)
            result={'condition':condition,'order':list(order),'candidate_id':choice.candidate_id,'action':choice.action,
                'behavior':'HOLD' if choice.action in ('WAIT','STOP') else choice.action,'speed_mps':choice.desired_speed_mps,
                'raw_response':response.raw_response,'prompt_sha256':sha256(actual['prompt'].encode()).hexdigest(),
                'image_sha256':actual['input_image_sha256']}
            probes.append(result);return result
        try:
            order=tuple(range(len(request.candidates)));base=run('baseline',order);repeat=run('repeat',order)
            assert base['candidate_id']==repeat['candidate_id']==record['selected_candidate_id'],'Role baseline reproduction failed'
            for i,order in enumerate(permutations(range(len(request.candidates)))):
                run(f'permutation_{i:03d}',order)
                if i%20==0:write(caseout/'progress.json',{'completed_permutations':i+1,'total':math.factorial(len(request.candidates))})
            order=tuple(range(len(request.candidates)))
            run('geometry',order,'\nComputed summary of the same current and past observations: '+json.dumps(geometry,separators=(',',':'))+'. The vehicle may change its motion; reassess next query.')
            run('progress',order,'\nYour objective includes timely arrival. Continued waiting has a cost. Reassess the observed gap at every query and choose progress when you judge it feasible; monitor the vehicle and revise the action if needed.')
            assert len({p['image_sha256'] for p in probes})==1
            result={'case':item['case'],'frame':frame,'source_episode':str(episode),'record_sha256':sha256(file.read_bytes()).hexdigest(),
                'source_image_sha256':record['input_image_sha256'],'recorded_candidate':record['selected_candidate_id'],
                'permutation_behavior_counts':dict(Counter(p['behavior'] for p in probes if p['condition'].startswith('permutation_'))),'probes':probes}
            results.append(result);write(out/'role.json',results)
        finally:model.release_model()
    return results


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();config=read(args.config);args.out.mkdir(parents=True,exist_ok=False)
    driving=driving_probes(config,args.out);role=role_probes(config,args.out)
    import torch,subprocess
    runtime={'cuda_device_count':torch.cuda.device_count(),'cuda_device_index':torch.cuda.current_device(),
        'gpu_inventory':subprocess.check_output(['nvidia-smi','--query-gpu=index,uuid,name','--format=csv,noheader'],text=True),
        'compute_apps':subprocess.check_output(['nvidia-smi','--query-compute-apps=pid,gpu_uuid,used_gpu_memory','--format=csv,noheader'],text=True)}
    assert runtime['cuda_device_count']==1 and runtime['cuda_device_index']==0
    write(args.out/'result.json',{'status':'passed','driving':driving,'role':role,'gpu_runtime':runtime,'training_performed':False})
    print(json.dumps({'status':'passed','driving_cases':len(driving),'role_cases':len(role),'training_performed':False}))


if __name__=='__main__':main()
