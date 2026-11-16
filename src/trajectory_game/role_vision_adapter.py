"""Frozen role-local multimodal inference with auditable image inputs."""
from collections.abc import Mapping
from contextlib import contextmanager
from hashlib import sha256
import importlib.metadata
import inspect
import io
import json
from pathlib import Path
import sys
import time
from .recording import _payload
from .role_model_adapter import _choice_logits_processor
from .role_vision import PureVisualDecisionResult, _validate_m05_history, _validate_m05_request


def _digest(path):
    h=sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(1<<20),b''):h.update(block)
    return h.hexdigest()


def _loaded_code(instance):
    """Describe loaded same-package files; paths outside the class directory stay unresolved."""
    name=type(instance).__module__;unresolved=[];paths={};hashes={}
    try:
        source=inspect.getsourcefile(type(instance)) or inspect.getfile(type(instance))
        source=Path(source).resolve();base=source.parent
        if not source.is_file():raise ValueError('class source unavailable')
    except Exception:
        return None,{}, {},(name,)
    prefix=name.rsplit('.',1)[0]+'.' if '.' in name else name+'.'
    modules={key:value for key,value in tuple(sys.modules.items()) if key==name or key.startswith(prefix)}
    modules.setdefault(name,sys.modules.get(name))
    for module_name,module in sorted(modules.items()):
        try:
            location=getattr(module,'__file__',None)
            if not location:raise ValueError('module source unavailable')
            path=Path(location).resolve();relative=path.relative_to(base).as_posix()
            if not path.is_file():raise ValueError('module source unavailable')
            paths[relative]=str(path)
            try:hashes[relative]=_digest(path)
            except Exception:hashes[relative]=None;unresolved.append(module_name)
        except Exception:unresolved.append(module_name)
    relative=source.relative_to(base).as_posix()
    if relative not in paths:
        paths[relative]=str(source)
        try:hashes[relative]=_digest(source)
        except Exception:hashes[relative]=None;unresolved.append(name)
    return str(base),paths,hashes,tuple(sorted(set(unresolved)))


def _resource_snapshot(adapter):
    versions={}
    for package in ('torch','transformers','Pillow','numpy'):
        try:versions[package]=importlib.metadata.version(package)
        except Exception:versions[package]=None
    versions.update(python=sys.version,torch_cuda=getattr(getattr(adapter.torch,'version',None),'cuda',None))
    pre=adapter.weight_sha256;post=adapter.weight_sha256_post
    weight_status=('unavailable' if pre is None or post is None else
                   'pre_post_file_match' if pre==post else 'changed')
    tokenizer_files={}
    try:
        for path in sorted(adapter.checkpoint_path.rglob('*')):
            if path.is_file() and (path.name.startswith('tokenizer') or
                                   path.name in ('vocab.json','merges.txt','special_tokens_map.json','added_tokens.json')):
                relative=path.relative_to(adapter.checkpoint_path).as_posix()
                try:tokenizer_files[relative]=_digest(path)
                except Exception:tokenizer_files[relative]=None
    except Exception:tokenizer_files=None
    mb,mp,mh,mu=_loaded_code(adapter.model);tb,tp,th,tu=_loaded_code(adapter.tokenizer)
    code_status='unavailable' if mb is None or tb is None else 'unresolved' if mu or tu else 'post_load_file_only'
    return {'model_id':adapter.cfg['model'],'revision':adapter.cfg['revision'],'weight_sha256':pre,
            'weight_sha256_pre':pre,'weight_sha256_post':post,'weight_evidence_status':weight_status,
            'tokenizer_files_sha256':tokenizer_files,'model_code_base':mb,'tokenizer_code_base':tb,
            'model_code_sha256':mh,'tokenizer_code_sha256':th,
            'loaded_code_paths':{'model':mp,'tokenizer':tp},
            'unresolved_code_modules':{'model':mu,'tokenizer':tu},'code_evidence_status':code_status,
            'versions':versions}


def _token_batch(value,mask=False):
    values=value.detach().cpu().tolist()
    if not isinstance(values,list) or len(values)!=1 or not isinstance(values[0],list) or not values[0]:
        raise ValueError('unsupported token batch')
    if any(type(token) is not int or token<0 or (mask and token not in (0,1)) for token in values[0]):
        raise ValueError('invalid token batch')
    return (tuple(values[0]),)


@contextmanager
def _observe_generate(model,state):
    """Observe supported generate calls without changing the real call or its result."""
    try:
        original=model.generate;owned='generate' in model.__dict__;previous=model.__dict__.get('generate')
    except Exception:
        yield
        return
    def wrapped(*args,**kwargs):
        state['calls']+=1;started=time.perf_counter();observed=None
        try:
            if args or 'input_ids' not in kwargs or 'attention_mask' not in kwargs:
                raise ValueError('unsupported generate signature')
            ids=_token_batch(kwargs['input_ids']);mask=_token_batch(kwargs['attention_mask'],mask=True)
            if len(ids[0])!=len(mask[0]):raise ValueError('token mask mismatch')
            observed={'input_ids':ids,'attention_mask':mask}
        except Exception:pass
        state['elapsed_ms']+=(time.perf_counter()-started)*1000
        result=original(*args,**kwargs)
        started=time.perf_counter()
        try:
            if observed is not None:
                observed['generated_token_ids']=_token_batch(result)
                if state['calls']==1:state['tokens']=observed
        except Exception:state['tokens']=None
        state['elapsed_ms']+=(time.perf_counter()-started)*1000
        if state['calls']!=1:state['tokens']=None
        return result
    def restore():
        if owned:
            try:model.generate=previous
            except Exception:pass
        else:
            try:delattr(model,'generate')
            except Exception:pass
            try:
                if model.generate is wrapped:model.generate=original
            except Exception:pass
    try:model.generate=wrapped;state['installed']=True
    except Exception:
        restore()
        yield
        return
    try:yield
    finally:restore()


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


def _build_prompt(request, frames, memory_mode):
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
    if memory_mode == 'executed':
        if request.own_action_state is None:
            raise ValueError('executed mode requires the current own action state')
        prompt+='Your current action and execution state: '+json.dumps(_payload(request.own_action_state),separators=(',',':'))+'\n'
        prompt+='Your recently active actions: '+json.dumps(_payload(request.executed_action_history),separators=(',',':'))+'\n'
        prompt+=('Repeating the same side step maintains its target, including after arrival. '
                 'You may choose a different action using the new images.\n')
    elif memory_mode in ('none','recent'):
        memory=_payload(request.recent_choices) if memory_mode=='recent' else []
        prompt+='Your recent decisions: '+json.dumps(memory,separators=(',',':'))+'\n'
    elif memory_mode=='m05':
        arm=getattr(request,'m05_arm',None)
        _validate_m05_history(arm,request.frame,request.own_action_state,request.m05_history,
                              request.m05_initialization_status)
        if arm!='A':
            prompt+='Your current action and execution state: '+json.dumps(
                _payload(request.own_action_state),separators=(',',':'),allow_nan=False)+'\n'
        prompt+='Your previous action records: '+json.dumps(
            _payload(request.m05_history),separators=(',',':'),allow_nan=False)+'\n'
        prompt+=('Repeating the same side step maintains its target, including after arrival. '
                 'You may choose a different action using the new images.\n')
    else:
        raise ValueError('unknown pure visual memory mode')
    prompt+='Choose your next action from these options:\n'
    prompt+='\n'.join(f'{name}: {descriptions[name]}' for name in choices)
    prompt+='\nReply only with a JSON object {"action":"ACTION_NAME"} using one listed action.'
    return prompt,choices


class PureVisualModelAdapter:
    def __init__(self,resources,output,actor):
        import torch
        from transformers import AutoModel,AutoTokenizer
        self.torch=torch;self.actor_id=actor.actor_id;self.cfg=actor.behavior['pure_visual_model']
        snapshot=Path(self.cfg['checkpoint_path']);self.checkpoint_path=snapshot
        if snapshot.name!=self.cfg['revision']:raise ValueError('checkpoint path and pinned revision differ')
        self.weight_sha256=_digest(snapshot/'model.safetensors')
        self.model=AutoModel.from_pretrained(str(snapshot),torch_dtype=torch.bfloat16,low_cpu_mem_usage=True,
                                            use_flash_attn=False,trust_remote_code=True,local_files_only=True).eval().cuda()
        try:self.weight_sha256_post=_digest(snapshot/'model.safetensors')
        except Exception:self.weight_sha256_post=None
        self.tokenizer=AutoTokenizer.from_pretrained(str(snapshot),trust_remote_code=True,use_fast=False,local_files_only=True)
        self.mean=torch.tensor((.485,.456,.406),device='cuda',dtype=torch.bfloat16)[:,None,None]
        self.std=torch.tensor((.229,.224,.225),device='cuda',dtype=torch.bfloat16)[:,None,None]
        self.root=Path(output)/'model_inputs'/actor.actor_id/'pure_visual'
        (self.root/'frames').mkdir(parents=True,exist_ok=True)
        (self.root/'decisions').mkdir(exist_ok=True)
        self._evidence_capture=None;self._evidence_episode_id=None;self._capture_resources=None

    def set_evidence_capture(self,capture,episode_id):
        if ((capture is None)!=(episode_id is None) or
            (capture is not None and (not isinstance(episode_id,str) or not episode_id or
                                      not callable(getattr(capture,'record_role_model_consumption',None))))):
            raise ValueError('capture and episode id must be bound together')
        self._evidence_capture=capture;self._evidence_episode_id=episode_id;self._capture_resources=None
        if capture is not None:
            try:self._capture_resources=_resource_snapshot(self)
            except Exception:pass

    def _capture_consumption(self,request,images,tensor,prompt,choices,raw,action,error,timing,tokens):
        """Submit only observed data; evidence failures cannot alter model behavior."""
        try:
            from .contracts import RoleModelConsumptionCapture,RoleModelImageCapture
            rescan_failure=None
            try:resources=_resource_snapshot(self)
            except Exception as exc:
                resources=self._capture_resources;rescan_failure='post_chat_enumeration_failed:'+type(exc).__name__
            if resources is None:
                resources={'model_id':self.cfg.get('model'),'revision':self.cfg.get('revision'),
                    'weight_sha256':self.weight_sha256,'weight_sha256_pre':self.weight_sha256,
                    'weight_sha256_post':getattr(self,'weight_sha256_post',None),'weight_evidence_status':'unavailable',
                    'tokenizer_files_sha256':None,'model_code_base':None,'tokenizer_code_base':None,
                    'model_code_sha256':None,'tokenizer_code_sha256':None,
                    'loaded_code_paths':{'model':{},'tokenizer':{}},
                    'unresolved_code_modules':{'model':(), 'tokenizer':()},'code_evidence_status':'unavailable',
                    'versions':{'python':None,'torch':None,'transformers':None,'Pillow':None,'numpy':None,'torch_cuda':None}}
            if rescan_failure is not None:
                resources=dict(resources);unresolved=resources.get('unresolved_code_modules',{})
                resources['unresolved_code_modules']={owner:tuple(unresolved.get(owner,()))+(rescan_failure,)
                                                       for owner in ('model','tokenizer')}
                if resources.get('code_evidence_status')!='unavailable':resources['code_evidence_status']='unresolved'
                resources['tokenizer_files_sha256']=None
            generation={'candidate_actions':tuple(choices),'memory_mode':self.cfg['memory_mode'],
                'max_new_tokens':self.cfg['max_new_tokens'],'do_sample':False,'grammar':'finite_json_actions.v1',
                'preprocessing':{'color_mode':'RGB','resize':(448,448),'resampling':'bicubic','layout':'CHW',
                    'dtype':'bfloat16','divisor':255.0,'mean':(.485,.456,.406),'std':(.229,.224,.225)},
                'capture_timing_ms':timing}
            schema='role_model_consumption_capture.v1'
            if self.cfg['memory_mode']=='m05':
                generation['m05_arm']=request.m05_arm;schema='role_model_consumption_capture.v2'
            image_records=tuple(RoleModelImageCapture(**image) for image in images) if images is not None else ()
            snapshot=RoleModelConsumptionCapture(schema,self._evidence_episode_id,
                self.actor_id,request.frame,'failed' if error is not None else 'completed',prompt,
                sha256(prompt.encode('utf-8')).hexdigest() if prompt is not None else None,
                request.frame-request.attention_lag_frames,image_records,tensor,resources,generation,
                'captured' if tokens is not None else 'unknown',tokens,raw,action,error)
            return self._evidence_capture.record_role_model_consumption(snapshot)
        except Exception:return None

    def decide(self,request,frames,*,availability_frames=None):
        import numpy as np
        from PIL import Image
        capture=self._evidence_capture is not None
        if request.actor_id!=self.actor_id:raise ValueError('visual model actor mismatch')
        if self.cfg['memory_mode']=='m05' and getattr(request,'m05_arm',None)!=self.cfg.get('m05_arm'):
            raise ValueError('M05 request and role configuration disagree')
        if self.cfg['memory_mode']=='m05':
            _validate_m05_request(request)
            enabled=self.cfg.get('enabled_actions')
            if not isinstance(enabled,(tuple,list)):raise ValueError('M05 enabled actions unavailable')
            actions=tuple(candidate.action for candidate in request.candidates)
            expected=tuple(action for action in ('PROCEED','STOP','RETREAT','SIDE_LEFT','SIDE_RIGHT')
                           if action in enabled and (action!='RETREAT' or 'RETREAT' in actions))
            if actions!=expected:raise ValueError('M05 request candidates differ from role configuration')
        if self.cfg['memory_mode']!='m05' and getattr(request,'m05_arm',None) is not None:
            raise ValueError('M05 request requires M05 role configuration')
        if any(frame>request.frame-request.attention_lag_frames for frame,_,_ in frames):
            raise ValueError('visual model received a frame beyond its attention cutoff')
        if availability_frames is not None:
            if not isinstance(availability_frames,Mapping):raise ValueError('visual frame availability must be a mapping')
            for frame,_,_ in frames:
                available=availability_frames.get(frame)
                if available is not None and (type(available) is not int or not frame<=available<=request.frame):
                    raise ValueError('visual frame availability is not causal')
        evidence={'model':self.cfg['model'],'revision':self.cfg['revision'],'weight_sha256':self.weight_sha256,
                  'frame_numbers':[frame for frame,_,_ in frames],'native_frames':[native for _,native,_ in frames],
                  'attention_lag_frames':request.attention_lag_frames,'input_modalities':['own_rgb','own_goal','own_recent_choices']}
        if len(frames)<self.cfg['min_images']:
            evidence['reason']='insufficient_image_history'
            if capture:evidence.update(model_query_status='not_queried',consumed_evidence_ref=None)
            self._record(request,None,None,evidence,[])
            return PureVisualDecisionResult(None,'',evidence)
        images=[];image_evidence=[];capture_images=[];image_encoding_ms=0.
        for frame,native,pixels in frames:
            file=self.root/'frames'/f'{frame:06d}.png'
            if not file.exists():Image.fromarray(pixels,mode='RGB').save(file)
            image_evidence.append({'frame':frame,'native_frame':native,'path':str(file),'sha256':_digest(file)})
            image=Image.fromarray(pixels,mode='RGB')
            if capture:
                started=time.perf_counter()
                try:
                    image=image.copy();rgb=image.tobytes();buffer=io.BytesIO();image.save(buffer,format='PNG')
                    png=buffer.getvalue();available=availability_frames.get(frame) if availability_frames is not None else None
                    if capture_images is not None:
                        capture_images.append({'sensor_id':'role_'+self.actor_id,'capture_frame':frame,'native_frame':native,
                            'available_frame':available,'width':image.width,'height':image.height,'rgb8':rgb,
                            'rgb_sha256':sha256(rgb).hexdigest(),'png_bytes':png,'png_sha256':sha256(png).hexdigest()})
                except Exception:capture_images=None
                image_encoding_ms+=(time.perf_counter()-started)*1000
            array=np.asarray(image.resize((448,448),Image.Resampling.BICUBIC)).copy()
            tensor=self.torch.from_numpy(array).permute(2,0,1).cuda().to(self.torch.bfloat16)/255.
            images.append((tensor-self.mean)/self.std)
        prompt,choices=_build_prompt(request,frames,self.cfg['memory_mode'])
        texts=[json.dumps({'action':name},separators=(',',':')) for name in choices]
        generation={'max_new_tokens':self.cfg['max_new_tokens'],'do_sample':False}
        generation['logits_processor']=[_choice_logits_processor(_finite_allowed(self.tokenizer,texts,generation))]
        tensor_capture=None;tensor_copy_ms=None
        token_state={'calls':0,'tokens':None,'installed':False,'elapsed_ms':0.}
        self.torch.cuda.synchronize();start=time.perf_counter()
        with self.torch.inference_mode():
            stacked=self.torch.stack(images)
            if capture:
                started=time.perf_counter()
                try:
                    if stacked.dtype!=self.torch.bfloat16:raise ValueError('model input must be bfloat16')
                    bits=stacked.detach().contiguous().view(self.torch.int16).cpu().numpy().tobytes()
                    tensor_capture={'sha256':sha256(bits).hexdigest(),'shape':tuple(stacked.shape),'dtype':'bfloat16',
                                    'byte_order':sys.byteorder,'nbytes':len(bits),'raw_bytes':bits}
                except Exception:pass
                tensor_copy_ms=(time.perf_counter()-started)*1000
            try:
                if capture:
                    with _observe_generate(self.model,token_state):
                        raw=self.model.chat(self.tokenizer,stacked,prompt,generation,
                                            num_patches_list=[1]*len(images),history=None,return_history=False)
                else:
                    raw=self.model.chat(self.tokenizer,stacked,prompt,generation,
                                        num_patches_list=[1]*len(images),history=None,return_history=False)
            except Exception as exc:
                if capture:
                    timing={'image_encoding':image_encoding_ms,'tensor_copy':tensor_copy_ms,
                            'token_observation':token_state['elapsed_ms'] if token_state['installed'] else None}
                    try:error=type(exc).__name__+': '+str(exc)
                    except Exception:error=type(exc).__name__
                    self._capture_consumption(request,capture_images,tensor_capture,prompt,choices,None,None,
                                              error,timing,None)
                raise
        try:self.torch.cuda.synchronize()
        except Exception:
            if capture:
                timing={'image_encoding':image_encoding_ms,'tensor_copy':tensor_copy_ms,
                        'token_observation':token_state['elapsed_ms'] if token_state['installed'] else None}
                try:
                    value=json.loads(raw);action=value['action'] if set(value)=={'action'} and value['action'] in choices else None
                except (ValueError,TypeError,KeyError):action=None
                self._capture_consumption(request,capture_images,tensor_capture,prompt,choices,raw,action,None,
                                          timing,token_state['tokens'] if token_state['calls']==1 else None)
            raise
        elapsed=(time.perf_counter()-start)*1000
        try:
            value=json.loads(raw);action=value['action'] if set(value)=={'action'} and value['action'] in choices else None
        except (ValueError,TypeError,KeyError):action=None
        evidence.update(inference_ms=elapsed,prompt_sha256=sha256(prompt.encode()).hexdigest(),
                        image_sha256=[item['sha256'] for item in image_evidence],memory_mode=self.cfg['memory_mode'])
        if capture:
            timing={'image_encoding':image_encoding_ms,'tensor_copy':tensor_copy_ms,
                    'token_observation':token_state['elapsed_ms'] if token_state['installed'] else None}
            ref=self._capture_consumption(request,capture_images,tensor_capture,prompt,choices,raw,action,None,
                                          timing,token_state['tokens'] if token_state['calls']==1 else None)
            try:
                valid_ref=(isinstance(ref,Mapping) and set(ref)=={'relative_path','sha256'}
                           and isinstance(ref['relative_path'],str) and bool(ref['relative_path'])
                           and isinstance(ref['sha256'],str) and len(ref['sha256'])==64
                           and all(char in '0123456789abcdef' for char in ref['sha256']))
            except Exception:valid_ref=False
            evidence.update(model_query_status='queried' if valid_ref else 'unknown',
                            consumed_evidence_ref=ref if valid_ref else None)
        if self.cfg['memory_mode']=='executed':
            evidence['input_modalities']=['own_rgb','own_goal','own_action_state','executed_action_history']
        elif self.cfg['memory_mode']=='m05':
            evidence['input_modalities']=['own_rgb','own_goal','m05_history']
            if request.m05_arm!='A':evidence['input_modalities'].append('own_action_state')
        self._record(request,prompt,raw,evidence,image_evidence)
        return PureVisualDecisionResult(action,raw,evidence)

    def _record(self,request,prompt,raw,evidence,images):
        payload=_payload(request)
        if self.cfg['memory_mode'] in ('none','recent'):
            payload.pop('own_action_state')
            payload.pop('executed_action_history')
        record={'request':payload,'prompt':prompt,'raw_response':raw,'evidence':evidence,'images':images}
        (self.root/'decisions'/f'{request.frame:06d}.json').write_text(
            json.dumps(record,indent=2,allow_nan=False)+'\n',encoding='utf-8')

    def release_model(self):
        del self.model
        self.torch.cuda.empty_cache()
