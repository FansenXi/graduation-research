"""Infer relative motion from role-camera frames with frozen InternVL2-1B."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import time


def digest(path):
    h=sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def parse_motion(raw):
    text=raw.strip().lower()
    if any(v in text for v in ('uncertain','cannot tell',"can't tell",'not enough','cannot determine','not possible')):return 'uncertain'
    if re.search(r'\bnot\s+(?:clearly\s+)?(?:approaching|receding|closer|moving away)\b',text):return 'invalid'
    if 'not moving' in text or 'not changing' in text:return 'stable'
    matches=[]
    for label,pattern in [('approaching',r'\bapproach(?:ing|es)?\b|\bcloser\b|\bnearer\b'),
                          ('receding',r'\breced(?:ing|es)?\b|\baway\b|\bfarther\b|\bfurther\b'),
                          ('stable',r'\bstable\b|\bstationary\b|\bstopped\b|\bsame distance\b')]:
        if re.search(pattern,text):matches.append(label)
    return matches[0] if len(matches)==1 else 'invalid'


def main():
    import numpy as np
    from PIL import Image
    import torch
    from transformers import AutoModel,AutoTokenizer
    parser=argparse.ArgumentParser();parser.add_argument('--manifest',type=Path,required=True);parser.add_argument('--resources',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();args.out.mkdir(parents=True,exist_ok=False);manifest=json.loads(args.manifest.read_bytes())
    assert set(manifest)=={'schema','clips','sample_rate_hz','input_permission'} and manifest['schema']=='pedestrian_rgb_clips.v1'
    for clip in manifest['clips']:
        assert set(clip)=={'clip_id','frames','camera','recording'}
        for frame in clip['frames']:assert set(frame)=={'path','sha256','offset_seconds','source_frame'}
    revision='0d75ccd166b1d0b79446ae6c5d1a4a667f1e6187'
    snapshot=args.resources/'assets/hf-cache/models--OpenGVLab--InternVL2-1B/snapshots'/revision
    weights=snapshot/'model.safetensors';weight_hash=digest(weights)
    model=AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,use_flash_attn=False,
                                    trust_remote_code=True,local_files_only=True).eval().cuda()
    tokenizer=AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
    assert not model.training and torch.cuda.device_count()==1 and torch.cuda.current_device()==0
    mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
    std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
    output=[]
    try:
        for clip in manifest['clips']:
            selected=[clip['frames'][0],clip['frames'][len(clip['frames'])//2],clip['frames'][-1]]
            images=[]
            for item in selected:
                path=(args.manifest.parent/item['path']).resolve();assert path.is_relative_to(args.manifest.parent.resolve()) and digest(path)==item['sha256']
                image=Image.open(path).convert('RGB').resize((448,448),Image.Resampling.BICUBIC)
                array=np.asarray(image).copy();pixels=torch.from_numpy(array).permute(2,0,1).cuda().to(torch.bfloat16)/255.
                images.append((pixels-mean)/std)
            conditions=[('single_last',[2],False),('three_forward',[0,1,2],False),('three_reversed',[2,1,0],False),('three_order_swapped',[0,1,2],True)]
            for condition,indices,swap in conditions:
                prefix=('You see the view from a pedestrian camera. The pictures are ordered from first to last, '
                        'with one second between consecutive pictures.\n') if len(indices)>1 else 'You see one picture from a pedestrian camera.\n'
                prompt=prefix+''.join(f'Frame {j+1}: <image>\n' for j in range(len(indices)))
                order='UNCERTAIN, STABLE, RECEDING, APPROACHING' if swap else 'APPROACHING, RECEDING, STABLE, UNCERTAIN'
                prompt+=('Is the nearest visible car getting closer to the pedestrian, getting farther away, or staying at about the same distance? '
                         'If the motion cannot be inferred, say UNCERTAIN. Reply with one word only: '+order+'.')
                pixels=torch.stack([images[i] for i in indices]);torch.cuda.synchronize();start=time.perf_counter()
                with torch.inference_mode():
                    raw=model.chat(tokenizer,pixels,prompt,{'max_new_tokens':20,'do_sample':False},
                                   num_patches_list=[1]*len(indices),history=None,return_history=False)
                torch.cuda.synchronize();elapsed=(time.perf_counter()-start)*1000.
                output.append({'clip_id':clip['clip_id'],'condition':condition,'input_sha256':[selected[i]['sha256'] for i in indices],
                    'relative_offsets_s':[selected[i]['offset_seconds'] for i in indices],
                    'prompt':prompt,'prompt_sha256':sha256(prompt.encode()).hexdigest(),'raw_response':raw,
                    'prediction':parse_motion(raw),'inference_ms':elapsed})
            if len(output)%40==0:(args.out/'progress.json').write_text(json.dumps({'completed_clips':len(output)//4,'total_clips':len(manifest['clips'])}))
    finally:del model;torch.cuda.empty_cache()
    result={'status':'passed','algorithm':'internvl2_1b_direct_multiframe','revision':revision,'weight_sha256':weight_hash,
        'input_manifest_sha256':digest(args.manifest),'input_permission':'RGB frames and timing only',
        'conditions':['single_last','three_forward','three_reversed','three_order_swapped'],
        'clips':len(manifest['clips']),'predictions':output,'training_performed':False}
    (args.out/'result.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':'passed','clips':result['clips'],'predictions':len(output)}))


if __name__=='__main__':main()
