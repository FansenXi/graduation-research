"""Read-only evidence of raw sensors and the actual model forward input."""
from collections.abc import Mapping
from dataclasses import fields, is_dataclass
from hashlib import sha256
import json
import math
from pathlib import Path


def describe(value):
    if isinstance(value,tuple) and hasattr(value,'_fields'):
        return {'type':type(value).__module__+'.'+type(value).__name__,
                'fields':{name:describe(getattr(value,name)) for name in value._fields}}
    if is_dataclass(value):
        return {'type':type(value).__module__+'.'+type(value).__name__,
                'fields':{f.name:describe(getattr(value,f.name)) for f in fields(value)}}
    if isinstance(value,Mapping):return {str(k):describe(v) for k,v in value.items()}
    if isinstance(value,(tuple,list)):return [describe(v) for v in value]
    if type(value).__module__.startswith('torch') and hasattr(value,'detach'):
        tensor=value.detach().contiguous().cpu()
        raw=tensor.reshape(-1).view(__import__('torch').uint8).numpy().tobytes()
        numeric=tensor.float()
        result={'kind':'tensor','shape':list(tensor.shape),'dtype':str(tensor.dtype),'sha256':sha256(raw).hexdigest(),
                'finite':bool(numeric.isfinite().all()),'minimum':float(numeric.min()) if tensor.numel() else None,
                'maximum':float(numeric.max()) if tensor.numel() else None}
        if tensor.numel()<=64:result['values']=numeric.tolist()
        return result
    if type(value).__module__.startswith('numpy') and hasattr(value,'shape'):
        import numpy as np
        array=np.ascontiguousarray(value)
        result={'kind':'array','shape':list(array.shape),'dtype':str(array.dtype),'sha256':sha256(array.tobytes()).hexdigest()}
        if array.size<=64:result['values']=array.tolist()
        return result
    if value is None or isinstance(value,(str,int,bool)):return value
    if isinstance(value,float):
        if not math.isfinite(value):raise ValueError('Non-finite model audit metadata')
        return value
    raise TypeError('Unsupported model input audit value '+str(type(value)))


def frozen_cpu(value):
    if isinstance(value,tuple) and hasattr(value,'_fields'):return type(value)(*(frozen_cpu(v) for v in value))
    if is_dataclass(value):return type(value)(**{f.name:frozen_cpu(getattr(value,f.name)) for f in fields(value)})
    if isinstance(value,Mapping):return {k:frozen_cpu(v) for k,v in value.items()}
    if isinstance(value,tuple):return tuple(frozen_cpu(v) for v in value)
    if isinstance(value,list):return [frozen_cpu(v) for v in value]
    if type(value).__module__.startswith('torch') and hasattr(value,'detach'):return value.detach().cpu().clone()
    if type(value).__module__.startswith('numpy') and hasattr(value,'copy'):return value.copy()
    return value


class ModelInputTrace:
    def __init__(self,output,config,model):
        self.output=Path(output)/'model_input_audit';self.output.mkdir(parents=True,exist_ok=False)
        self.config=config;self.snapshots=set(config.get('snapshot_episode_frames',()))
        self.limit=config.get('max_snapshot_bytes',256*1024*1024)
        self.bytes=0;self.count=0;self.pending=None;self.raw=None;self.current_file=None
        self.handle=model.register_forward_pre_hook(self.capture_forward,with_kwargs=True)

    def before(self,frame,sensor_payload):
        if self.pending is not None:raise RuntimeError('Previous model audit frame was not finished')
        self.pending={'native_frame':frame,'raw':describe(sensor_payload),'network_calls':[]}
        self.raw=sensor_payload
        self.episode_frame=sensor_payload['episode_frame']
        self.current_file=self.output/f'{self.episode_frame:06d}.json'

    def capture_forward(self,module,args,kwargs):
        if self.pending is None:raise RuntimeError('Model called outside its sensor audit frame')
        call={'args':describe(args),'kwargs':describe(kwargs),'training':bool(module.training)}
        if self.episode_frame in self.snapshots:
            import torch
            file=self.output/f'{self.episode_frame:06d}.pt'
            payload={'raw':frozen_cpu(self.raw),'args':frozen_cpu(args),'kwargs':frozen_cpu(kwargs)}
            torch.save(payload,file)
            size=file.stat().st_size
            if self.bytes+size>self.limit:
                file.unlink()
                raise RuntimeError('Model audit snapshot budget exceeded')
            self.bytes+=size
            call['snapshot']={'file':file.name,'bytes':size,'sha256':sha256(file.read_bytes()).hexdigest()}
        self.pending['network_calls'].append(call)
        # Returning None preserves the exact original arguments.

    def after(self,prediction,control):
        self.pending.update(prediction=describe(prediction),control=describe(control))
        raw=json.dumps(self.pending,indent=2,allow_nan=False).encode()
        self.current_file.write_bytes(raw+b'\n');self.count+=1
        receipt={'file':str(self.current_file.relative_to(self.output.parent)),
                 'sha256':sha256(self.current_file.read_bytes()).hexdigest(),
                 'network_calls':len(self.pending['network_calls'])}
        self.pending=None;self.raw=None
        return receipt

    def close(self):
        self.handle.remove()
        (self.output/'manifest.json').write_text(json.dumps({'frames':self.count,'snapshot_bytes':self.bytes,
            'snapshot_episode_frames':sorted(self.snapshots),'unfinished_frame':None if self.pending is None else self.episode_frame},indent=2)+'\n',encoding='utf-8')
