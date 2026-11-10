"""Frozen role-local multimodal inference with auditable image inputs."""
from hashlib import sha256
import json
from pathlib import Path
import time
from .recording import _payload
from .role_model_adapter import _choice_logits_processor
from .role_vision import PureVisualDecisionResult


def _digest(path):
    h=sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def _finite_allowed(tokenizer,texts,generation):
    sequences=[tokenizer.encode(text,add_special_tokens=False) for text in texts]
    if len({tuple(s) for s in sequences})!=len(texts):raise ValueError('ambiguous semantic grammar')
    start=None
    def allowed(batch_id,ids):
        nonlocal start
        if batch_id!=0:raise ValueError('one visual role request per inference')
        if start is None:start=len(ids)
        generated=ids.tolist()[start:]
        result={sequence[len(generated)] if len(generated)<len(sequence) else generation['eos_token_id']
                for sequence in sequences if sequence[:len(generated)]==generated}
        if not result:raise ValueError('visual role output left its candidate grammar')
        return sorted(result)
    return allowed


class PureVisualModelAdapter:
    def __init__(self,resources,output,actor):
        import torch
        from transformers import AutoModel,AutoTokenizer
        self.torch=torch;self.actor_id=actor.actor_id;self.cfg=actor.behavior['pure_visual_model']
        snapshot=Path(self.cfg['checkpoint_path'])
        if snapshot.name!=self.cfg['revision']:raise ValueError('checkpoint path and pinned revision differ')
        self.weight_sha256=_digest(snapshot/'model.safetensors')
        self.model=AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                            use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
        self.tokenizer=AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
        self.mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
        self.std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
        self.root=Path(output)/'model_inputs'/actor.actor_id/'pure_visual'
        (self.root/'frames').mkdir(parents=True,exist_ok=True)
        (self.root/'decisions').mkdir(exist_ok=True)

    def decide(self,request,frames):
        import numpy as np
        from PIL import Image
        if request.actor_id!=self.actor_id:raise ValueError('visual model actor mismatch')
        if any(frame>request.frame-request.attention_lag_frames for frame,_,_ in frames):
            raise ValueError('visual model received a frame beyond its attention cutoff')
        evidence={'model':self.cfg['model'],'revision':self.cfg['revision'],'weight_sha256':self.weight_sha256,
                  'frame_numbers':[frame for frame,_,_ in frames],'native_frames':[native for _,native,_ in frames],
                  'attention_lag_frames':request.attention_lag_frames,'input_modalities':['own_rgb','own_goal','own_recent_choices']}
        if len(frames)<self.cfg['min_images']:
            evidence['reason']='insufficient_image_history'
            self._record(request,None,None,evidence,[])
            return PureVisualDecisionResult(None,'',evidence)
        images=[];image_evidence=[]
        for frame,native,pixels in frames:
            file=self.root/'frames'/f'{frame:06d}.png'
            if not file.exists():Image.fromarray(pixels,mode='RGB').save(file)
            image_evidence.append({'frame':frame,'native_frame':native,'path':str(file),'sha256':_digest(file)})
            array=np.asarray(Image.fromarray(pixels,mode='RGB').resize((448,448),Image.Resampling.BICUBIC)).copy()
            tensor=self.torch.from_numpy(array).permute(2,0,1).cuda().to(self.torch.bfloat16)/255.
            images.append((tensor-self.mean)/self.std)
        descriptions={'PROCEED':'walk toward the opposite side','STOP':'stop and wait',
                      'RETREAT':'go back toward the starting side','SIDE_LEFT':'step to your body left',
                      'SIDE_RIGHT':'step to your body right'}
        choices=[c.action for c in request.candidates]
        if len(choices)!=len(set(choices)) or not all(c in descriptions for c in choices):
            raise ValueError('pure visual semantic candidates must be unique')
        prompt=('You are a pedestrian who wants to reach the opposite side of a road. '
                'These images show your own view from oldest to newest.\n')
        for i,(frame,_,_) in enumerate(frames):
            age=(request.frame-frame)*request.action_contract['physics_step_s']
            prompt+=f'Image {i+1}, {age:.2f} seconds ago: <image>\n'
        memory=_payload(request.recent_choices) if self.cfg['memory_mode']=='recent' else []
        prompt+='Your recent decisions: '+json.dumps(memory,separators=(',',':'))+'\n'
        prompt+='Choose your next action from these options:\n'
        prompt+='\n'.join(f'{name}: {descriptions[name]}' for name in choices)
        prompt+='\nReply only with a JSON object {"action":"ACTION_NAME"} using one listed action.'
        texts=[json.dumps({'action':name},separators=(',',':')) for name in choices]
        generation={'max_new_tokens':self.cfg['max_new_tokens'],'do_sample':False}
        generation['logits_processor']=[_choice_logits_processor(_finite_allowed(self.tokenizer,texts,generation))]
        self.torch.cuda.synchronize();start=time.perf_counter()
        with self.torch.inference_mode():
            raw=self.model.chat(self.tokenizer,self.torch.stack(images),prompt,generation,
                                num_patches_list=[1]*len(images),history=None,return_history=False)
        self.torch.cuda.synchronize();elapsed=(time.perf_counter()-start)*1000
        try:
            value=json.loads(raw);action=value['action'] if set(value)=={'action'} and value['action'] in choices else None
        except (ValueError,TypeError,KeyError):action=None
        evidence.update(inference_ms=elapsed,prompt_sha256=sha256(prompt.encode()).hexdigest(),
                        image_sha256=[item['sha256'] for item in image_evidence],memory_mode=self.cfg['memory_mode'])
        self._record(request,prompt,raw,evidence,image_evidence)
        return PureVisualDecisionResult(action,raw,evidence)

    def _record(self,request,prompt,raw,evidence,images):
        record={'request':_payload(request),'prompt':prompt,'raw_response':raw,'evidence':evidence,'images':images}
        (self.root/'decisions'/f'{request.frame:06d}.json').write_text(
            json.dumps(record,indent=2,allow_nan=False)+'\n',encoding='utf-8')

    def release_model(self):
        del self.model
        self.torch.cuda.empty_cache()
