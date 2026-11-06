"""Separate grammar availability, numeric position preference and semantic selection."""
import argparse
from collections import Counter
from hashlib import sha256
from itertools import permutations
import json
from pathlib import Path
from probe import read,write,restore_request


def finite_allowed(tokenizer,texts,generation):
    sequences=[tokenizer.encode(t,add_special_tokens=False) for t in texts];start=None
    def allowed(batch_id,ids):
        nonlocal start
        assert batch_id==0
        if start is None:start=len(ids)
        generated=ids.tolist()[start:];options=set()
        for seq in sequences:
            if seq[:len(generated)]==generated:
                options.add(seq[len(generated)] if len(generated)<len(seq) else generation['eos_token_id'])
        assert options,'Empty finite output grammar'
        return sorted(options)
    return allowed


def main():
    import numpy as np
    from PIL import Image
    import torch,subprocess
    from trajectory_game.configuration import load_run_spec
    from trajectory_game.role_model_adapter import VisualRoleAdapter,_choice_constraint,_choice_logits_processor
    from dataclasses import replace
    parser=argparse.ArgumentParser();parser.add_argument('--config',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();config=read(args.config);args.out.mkdir(parents=True,exist_ok=False)
    episode=Path(config['role'][0]['episode']);spec=load_run_spec(episode/'resolved_run_spec.json')
    actor=next(a for a in spec.scene.actors if a.kind=='pedestrian');model=VisualRoleAdapter(spec.resources,args.out/'loaded',actor)
    results=[]
    try:
        for frame in [35,355]:
            record=read(episode/'model_inputs'/actor.actor_id/f'{frame:06d}.json');request=restore_request(record['request'])
            file=episode/record['input_image'];assert sha256(file.read_bytes()).hexdigest()==record['input_image_sha256']
            rgb=np.asarray(Image.open(file).convert('RGB'));array=np.asarray(Image.fromarray(rgb).resize((448,448),Image.Resampling.BICUBIC)).copy()
            pixels=torch.from_numpy(array).permute(2,0,1).cuda().to(torch.bfloat16)/255.;pixels=((pixels-model.mean)/model.std).unsqueeze(0)
            labels=[c.action if c.action!='PROCEED' else ('PROCEED_SLOW' if c.desired_speed_mps==1.0 else 'PROCEED_FAST') for c in request.candidates]
            assert len(set(labels))==len(labels)
            def generate(prompt,mode,allowed_texts=None):
                generation={'max_new_tokens':64,'do_sample':False}
                if mode=='numeric':generation['logits_processor']=[_choice_logits_processor(_choice_constraint(model.tokenizer,len(request.candidates),generation))]
                if mode=='semantic':generation['logits_processor']=[_choice_logits_processor(finite_allowed(model.tokenizer,allowed_texts,generation))]
                with torch.inference_mode():raw=model.model.chat(model.tokenizer,pixels,prompt,generation,history=None,return_history=False)
                return raw
            baseline=model._prompt(request);assert baseline==record['prompt']
            probes=[]
            for mode in ['numeric','free']:
                raw=generate(baseline,mode)
                if mode=='numeric':assert json.loads(raw)['choice']==json.loads(record['raw_response'])['choice']
                probes.append({'condition':mode,'raw_response':raw,'prompt_sha256':sha256(baseline.encode()).hexdigest()})
            sanity=[]
            for index in range(len(labels)):
                prompt=baseline+f'\nThis is an output-format test. Return exactly {{"choice":{index}}}.'
                raw=generate(prompt,'numeric');sanity.append({'requested':index,'raw_response':raw,'matched':json.loads(raw)['choice']==index})
            semantic=[]
            for i,order in enumerate(permutations(range(len(labels)))):
                changed=replace(request,candidates=tuple(request.candidates[k] for k in order));prompt=model._prompt(changed)
                prefix,data=prompt.rsplit('\n',1);data=json.loads(data)
                for option,k in zip(data['options'],order):option['choice']=labels[k]
                prefix=prefix.replace('Output only a JSON object {"choice": integer}.','Output only a JSON object {"choice": action_name_string}.')
                prompt=prefix+'\n'+json.dumps(data,separators=(',',':'),allow_nan=False)
                outputs=[json.dumps({'choice':labels[k]},separators=(',',':')) for k in order]
                raw=generate(prompt,'semantic',outputs);selected=json.loads(raw)['choice'];k=labels.index(selected);c=request.candidates[k]
                semantic.append({'order':list(order),'selected_label':selected,'candidate_id':c.candidate_id,
                    'selected_position':order.index(k),'behavior':'HOLD' if c.action in ('STOP','WAIT') else c.action,
                    'raw_response':raw,'prompt_sha256':sha256(prompt.encode()).hexdigest()})
                if i%20==0:write(args.out/'progress.json',{'frame':frame,'semantic_permutations':i+1})
            result={'frame':frame,'recorded_candidate':record['selected_candidate_id'],'source_image_sha256':record['input_image_sha256'],
                'source_record_sha256':sha256((episode/'model_inputs'/actor.actor_id/f'{frame:06d}.json').read_bytes()).hexdigest(),
                'probes':probes,'numeric_output_tests':sanity,'semantic_label_counts':dict(Counter(p['selected_label'] for p in semantic)),
                'semantic_position_counts':dict(Counter(p['selected_position'] for p in semantic)),'semantic_permutations':semantic}
            results.append(result);write(args.out/'formats.json',results)
        runtime={'cuda_device_count':torch.cuda.device_count(),'cuda_device_index':torch.cuda.current_device(),
            'gpu_inventory':subprocess.check_output(['nvidia-smi','--query-gpu=index,uuid,name','--format=csv,noheader'],text=True),
            'compute_apps':subprocess.check_output(['nvidia-smi','--query-compute-apps=pid,gpu_uuid,used_gpu_memory','--format=csv,noheader'],text=True)}
        write(args.out/'result.json',{'status':'passed','driving':[],'role':results,'gpu_runtime':runtime,'training_performed':False})
    finally:model.release_model()
    print(json.dumps({'status':'passed','frames':[r['frame'] for r in results]}))


if __name__=='__main__':main()
