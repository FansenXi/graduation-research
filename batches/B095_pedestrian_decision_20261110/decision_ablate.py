"""Pairwise memory and visual-content interventions on frozen decisions."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import time

from decision_policy import ACTIONS
from decision_vlm import balanced_orders, build_prompt, digest, finite_allowed


def main():
    import numpy as np
    from PIL import Image
    import torch
    from transformers import AutoModel,AutoTokenizer
    from trajectory_game.role_model_adapter import _choice_logits_processor
    parser=argparse.ArgumentParser()
    parser.add_argument('--manifest',type=Path,required=True)
    parser.add_argument('--prior',type=Path,required=True)
    parser.add_argument('--resources',type=Path,required=True)
    parser.add_argument('--model',choices=('internvl2_1b','internvl2_2b'),default='internvl2_1b')
    parser.add_argument('--role-models-root',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();manifest=json.loads(args.manifest.read_bytes());prior=json.loads(args.prior.read_bytes())
    assert prior['input_manifest_sha256']==digest(args.manifest) and not prior['training_performed']
    recorded={row['clip_id']:row['memory'] for row in prior['predictions']
              if row['profile']=='normal' and row['mode']=='rgb_tracks' and row['order_index']==0}
    assert len(recorded)==len(manifest['clips'])
    args.out.mkdir(parents=True,exist_ok=False)
    if args.model=='internvl2_1b':
        revision='0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
        snapshot=args.resources/'assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots'/revision
    else:
        revision='e4f6747bd20f139e637642c6a058c6bd00b36919'
        snapshot=args.role_models_root/'internvl2_2b'/revision
        assert digest(snapshot/'model.safetensors')=='c57c830f03c9141b77b70f84735a0473458a0ebf99250515b0962f20cd9fa3dc'
    model=AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                   use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
    tokenizer=AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
    assert not model.training and torch.cuda.device_count()==1 and torch.cuda.current_device()==0
    mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
    std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
    orders=balanced_orders()[:5]
    texts=[json.dumps({'action':a},separators=(',',':')) for a in ACTIONS]
    rows=[]
    try:
        for number,clip in enumerate(manifest['clips']):
            indices=[0,5,10];frames=clip['frames'];images=[]
            for i in indices:
                p=Path(frames[i]['path']);assert digest(p)==frames[i]['sha256']
                img=Image.open(p).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)
                images.append(np.asarray(img).copy())
            memories={'recorded':recorded[clip['clip_id']],'empty':[],
                      'synthetic_proceed':[{'action':'PROCEED','seconds_ago':s} for s in (1.5,1.0,0.5)],
                      'synthetic_stop':[{'action':'STOP','seconds_ago':s} for s in (1.5,1.0,0.5)]}
            for content in ('real','gray'):
                arrays=images if content=='real' else [np.full_like(image,127) for image in images]
                pixels=torch.stack([(torch.from_numpy(array).permute(2,0,1).cuda().to(torch.bfloat16)/255.-mean)/std for array in arrays])
                image_hashes=[frames[i]['sha256'] for i in indices] if content=='real' else [sha256(a.tobytes()).hexdigest() for a in arrays]
                for memory_kind,memory in memories.items():
                    for order_index,order in enumerate(orders):
                        prompt=build_prompt(order,'normal',memory,[],'raw_rgb',[2.0,1.0,0.0])
                        generation={'max_new_tokens':64,'do_sample':False}
                        generation['logits_processor']=[_choice_logits_processor(finite_allowed(tokenizer,texts,generation))]
                        torch.cuda.synchronize();start=time.perf_counter()
                        with torch.inference_mode():
                            raw=model.chat(tokenizer,pixels,prompt,generation,num_patches_list=[1]*3,history=None,return_history=False)
                        torch.cuda.synchronize();elapsed=(time.perf_counter()-start)*1000
                        action=json.loads(raw)['action'];assert action in ACTIONS
                        rows.append({'clip_id':clip['clip_id'],'sequence_id':clip['sequence_id'],'content':content,
                                     'memory_kind':memory_kind,'memory':memory,'order_index':order_index,'order':order,
                                     'image_hashes':image_hashes,'prompt':prompt,'prompt_sha256':sha256(prompt.encode()).hexdigest(),
                                     'raw_response':raw,'action':action,'inference_ms':elapsed})
            (args.out/'progress.json').write_text(json.dumps({'completed_clips':number+1,'total_clips':len(manifest['clips']),
                                                             'completed_predictions':len(rows)})+'\n')
    finally:
        del model;torch.cuda.empty_cache()
    output={'status':'passed','algorithm':'memory_image_intervention','model':args.model,'revision':revision,'weight_sha256':digest(snapshot/'model.safetensors'),
            'manifest_sha256':digest(args.manifest),'prior_sha256':digest(args.prior),'predictions':rows,'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(output,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    lookup={(r['clip_id'],r['content'],r['memory_kind'],r['order_index']):r for r in rows}
    comparisons={}
    for first,second in [('synthetic_proceed','synthetic_stop'),('recorded','empty')]:
        for content in ('real','gray'):
            pairs=[(r,lookup[(r['clip_id'],content,second,r['order_index'])]) for r in rows
                   if r['content']==content and r['memory_kind']==first]
            comparisons[f'{content}/{first}_vs_{second}']={'pairs':len(pairs),'different_actions':sum(a['action']!=b['action'] for a,b in pairs),
                  'first_actions':dict(Counter(a['action'] for a,b in pairs)),'second_actions':dict(Counter(b['action'] for a,b in pairs))}
    for memory_kind in memories:
        pairs=[(r,lookup[(r['clip_id'],'gray',memory_kind,r['order_index'])]) for r in rows
               if r['content']=='real' and r['memory_kind']==memory_kind]
        comparisons[f'real_vs_gray/{memory_kind}']={'pairs':len(pairs),'different_actions':sum(a['action']!=b['action'] for a,b in pairs)}
    summary={'status':'passed','model':args.model,'revision':revision,'clips':len(manifest['clips']),'predictions':len(rows),'comparisons':comparisons,
             'input_sha256':digest(args.manifest),'full_result_sha256':digest(args.out/'result.json'),'training_performed':False}
    (args.out/'summary.json').write_text(json.dumps(summary,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','clips':len(manifest['clips']),'predictions':len(rows)}))


if __name__=='__main__':main()
