"""Replay one frozen real network input and compare supported task conditions."""
import argparse
from dataclasses import fields,is_dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import sys


def device_copy(value,torch):
    if isinstance(value,torch.Tensor):return value.to('cuda').clone()
    if isinstance(value,tuple) and hasattr(value,'_fields'):return type(value)(*(device_copy(v,torch) for v in value))
    if is_dataclass(value):return type(value)(**{f.name:device_copy(getattr(value,f.name),torch) for f in fields(value)})
    if isinstance(value,tuple):return tuple(device_copy(v,torch) for v in value)
    if isinstance(value,list):return [device_copy(v,torch) for v in value]
    if isinstance(value,dict):return {k:device_copy(v,torch) for k,v in value.items()}
    return value


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--episode',type=Path,required=True)
    parser.add_argument('--frame',type=int,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=False)
    spec=json.loads((args.episode/'resolved_run_spec.json').read_bytes());resources=Path(spec['resources']['resources_root'])
    repo=resources/'upstream/simlingo'
    sys.path[:0]=[spec['resources']['carla_python'],str(repo),str(repo/'team_code'),str(repo/'Bench2Drive/leaderboard'),str(repo/'Bench2Drive/scenario_runner')]
    os.environ.update(HF_HUB_CACHE=str(resources/'assets/hf-cache'),HF_HUB_OFFLINE='1',TRANSFORMERS_OFFLINE='1',TOKENIZERS_PARALLELISM='false')
    import hydra
    import numpy as np
    from omegaconf import OmegaConf
    import torch
    from transformers import AutoModel,AutoTokenizer,AutoProcessor
    from trajectory_game.model_trace import describe
    torch.backends.cuda.matmul.allow_tf32=True;torch.backends.cudnn.benchmark=True
    torch.backends.cudnn.deterministic=False;torch.backends.cudnn.allow_tf32=True
    weight=resources/'assets/simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt'
    cfg=OmegaConf.load(weight.parent.parent.parent/'.hydra/config.yaml')
    cfg.model.vision_model.use_global_img=cfg.data_module.use_global_img
    processor=AutoProcessor.from_pretrained(cfg.model.vision_model.variant,trust_remote_code=True)
    tokenizer=processor.tokenizer if hasattr(processor,'tokenizer') else processor
    tokenizer.add_special_tokens({'additional_special_tokens':['<WAYPOINTS>','<WAYPOINTS_DIFF>','<ORG_WAYPOINTS_DIFF>','<ORG_WAYPOINTS>','<WAYPOINT_LAST>','<ROUTE>','<ROUTE_DIFF>','<TARGET_POINT>']})
    tokenizer.padding_side='left'
    original_dtype=torch.get_default_dtype();torch.set_default_dtype(torch.bfloat16)
    try:model=hydra.utils.instantiate(cfg.model,cfg_data_module=cfg.data_module,processor=processor,
          cache_dir=str(repo/'pretrained/InternVL2-1B'),_recursive_=False).to('cuda')
    finally:torch.set_default_dtype(original_dtype)
    model.load_state_dict(torch.load(weight,map_location='cpu',weights_only=False));model.eval()
    file=args.episode/'model_input_audit'/f'{args.frame:06d}.pt'
    saved=torch.load(file,map_location='cpu',weights_only=False)
    recorded=json.loads(file.with_suffix('.json').read_bytes())
    import cv2
    from PIL import Image
    from simlingo_training.utils.internvl2_utils import build_transform,dynamic_preprocess
    import team_code.transfuser_utils as t_u
    preprocessed=[]
    for snapshot in sorted((args.episode/'model_input_audit').glob('*.pt')):
        payload=torch.load(snapshot,map_location='cpu',weights_only=False)
        raw=payload['raw'];network=payload['args'][0]
        key=next(k for k in raw['sensors'] if k.startswith('rgb'))
        bgr=raw['sensors'][key][1][:,:,:3]
        _,encoded=cv2.imencode('.jpg',bgr);bgr=cv2.imdecode(encoded,cv2.IMREAD_UNCHANGED)
        rgb=cv2.cvtColor(bgr,cv2.COLOR_BGR2RGB)
        rgb=rgb[:int(rgb.shape[0]-(rgb.shape[0]*4.8)//16)]
        tiles=dynamic_preprocess(Image.fromarray(rgb),image_size=448,use_thumbnail=cfg.data_module.use_global_img,max_num=2)
        expected=torch.stack([build_transform(input_size=448)(tile) for tile in tiles]).view_as(network.camera_images).bfloat16()
        error=float((expected.float()-network.camera_images.float()).abs().max())
        assert error==0.,'Official image preprocessing mismatch'
        speed_error=abs(float(network.vehicle_speed[0,0])-round(raw['sensors']['speed'][1]['speed'],1))
        assert speed_error<1e-5,'Network speed encoding differs'
        info=json.loads(snapshot.with_suffix('.json').read_bytes())
        context=info['prediction']['agent_context'];ukf=context['ukf_state']['values']
        target=np.array(context['near_route'][1 if len(context['near_route'])>1 else 0]['xyz']['values'][:2])
        compass=t_u.preprocess_compass(raw['sensors']['imu'][1][-1])
        expected_target=t_u.inverse_conversion_2d(target,np.array(ukf[:2]),compass)
        target_error=float(np.abs(expected_target-network.target_point[0].numpy()).max())
        assert target_error<1e-4,'Network navigation target differs'
        preprocessed.append({'frame':raw['episode_frame'],'pixel_max_error':error,'speed_error_mps':speed_error,
                             'target_error_m':target_error,'camera_shape':list(network.camera_images.shape)})
    generations=[];original_generate=model.language_model.greedy_sample
    def generation(*a,**kw):
        result=original_generate(*a,**kw)
        generations.append({'eos_token_id':kw.get('eos_token_id'),'token_ids':result[0].detach().cpu().tolist()})
        return result
    model.language_model.greedy_sample=generation
    def run(condition,command=False,safety=False):
        parameters=device_copy(saved['args'],torch);kwargs=device_copy(saved['kwargs'],torch)
        data=parameters[0]
        if command or safety:
            labels=[]
            for label in (data.prompt,data.prompt_inference):
                texts=list(label.language_string)
                if command:texts=[text.replace('Target waypoint:','Command: follow the road. Target waypoint:',1) for text in texts]
                if safety:texts=[text.replace('Current speed:','<SAFETY> Current speed:',1) for text in texts]
                encoded=tokenizer(texts,padding=True,return_tensors='pt',add_special_tokens=False)
                ids=encoded['input_ids'].to('cuda');valid=ids!=tokenizer.pad_token_id
                labels.append(label._replace(phrase_ids=ids,phrase_valid=valid,phrase_mask=valid,language_string=texts))
            data=data._replace(prompt=labels[0],prompt_inference=labels[1]);parameters=(data,)+parameters[1:]
        before=sha256(json.dumps(describe(parameters),sort_keys=True).encode()).hexdigest()
        with torch.inference_mode():speed_wps,route,language=model(*parameters,**kwargs)
        after=sha256(json.dumps(describe(parameters),sort_keys=True).encode()).hexdigest()
        assert before==after,'Model mutated the frozen input'
        speed_wps=speed_wps.detach().float().cpu().numpy();route=route.detach().float().cpu().numpy()
        # Same official 0.5-to-1.0 second speed calculation.
        desired=float(np.linalg.norm(speed_wps[0][0]-speed_wps[0][2])*2.)
        return {'condition':condition,'speed_proposal_mps':desired,'speed_wps':speed_wps.tolist(),'route':route.tolist(),
                'language':language,'input_sha256':before,'generation':generations[-1],
                'training':model.training,'input_unchanged':before==after}
    results=[run('official_default'),run('repeat_default')]
    snapshot=resources/'assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots/0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
    other=AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                  use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
    other_tokenizer=AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
    with torch.inference_mode():other_text=other.chat(other_tokenizer,torch.zeros((1,3,448,448),device='cuda',dtype=torch.bfloat16),
                                                     '<image>\nDescribe this image briefly.',{'max_new_tokens':8,'do_sample':False})
    results.append(run('after_independent_visual_model'))
    del other;torch.cuda.empty_cache()
    results.extend([run('navigation_command',command=True),run('safety_flag',safety=True),run('command_and_safety',command=True,safety=True)])
    recorded_speed=recorded['prediction']['model']['speed_wps'];recorded_route=recorded['prediction']['model']['route']
    compare={'replay_vs_recorded_max_speed_wp_error_m':float(np.max(np.abs(np.asarray(results[0]['speed_wps'])-recorded_speed))),
             'replay_vs_recorded_max_route_error_m':float(np.max(np.abs(np.asarray(results[0]['route'])-recorded_route))),
             'repeat_max_error_m':float(np.max(np.abs(np.asarray(results[0]['speed_wps'])-results[1]['speed_wps']))),
             'after_other_model_max_error_m':float(np.max(np.abs(np.asarray(results[0]['speed_wps'])-results[2]['speed_wps'])))}
    gpu_runtime={'cuda_device_count':torch.cuda.device_count(),'cuda_device_index':torch.cuda.current_device(),
                 'allocated_bytes':torch.cuda.memory_allocated(),
                 'gpu_inventory':__import__('subprocess').check_output(['nvidia-smi','--query-gpu=index,uuid,name','--format=csv,noheader'],text=True),
                 'compute_apps':__import__('subprocess').check_output(['nvidia-smi','--query-compute-apps=pid,gpu_uuid,used_gpu_memory','--format=csv,noheader'],text=True)}
    task_config={}
    def select_config(value,path=''):
        if isinstance(value,dict):
            for key,item in value.items():
                name=path+'.'+key if path else key
                if key in ('route_as','use_safety_flag','predict_language','use_cot'):task_config[name]=item
                select_config(item,name)
    select_config(OmegaConf.to_container(cfg))
    payload={'source_episode':str(args.episode),'frame':args.frame,'snapshot_sha256':sha256(file.read_bytes()).hexdigest(),
             'results':results,'comparison':compare,'other_model_text':other_text,'gpu_runtime':gpu_runtime,
             'preprocessing_checks':preprocessed,'task_configuration':task_config,
             'model_eos_token_id':tokenizer.eos_token_id,'checkpoint_qa_config':OmegaConf.to_container(cfg.data_module.qa_config) if 'qa_config' in cfg.data_module else None}
    (args.out/'result.json').write_text(json.dumps(payload,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')
    del model;torch.cuda.empty_cache()
    print(json.dumps({'comparison':compare,'conditions':{r['condition']:r['speed_proposal_mps'] for r in results}}))


if __name__=='__main__':main()
