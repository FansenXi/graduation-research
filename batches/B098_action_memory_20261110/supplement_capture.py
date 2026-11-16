"""Read-only evidence hooks for a later frozen-model repeatability check."""
from contextlib import contextmanager
from hashlib import sha256
import math
import sys


def _tensor_values(value):
    return value.detach().cpu().tolist()


def pixel_tensor_digest(tensor):
    """Hash the exact bfloat16 bit pattern, not a float32 conversion."""
    import torch
    if tensor.dtype != torch.bfloat16:
        raise ValueError('expected normalized bfloat16 pixels')
    bits=tensor.detach().contiguous().view(torch.int16).cpu().numpy().tobytes()
    return {'sha256':sha256(bits).hexdigest(),'shape':list(tensor.shape),'dtype':'bfloat16',
            'byte_order':sys.byteorder,'bytes':len(bits)}


@contextmanager
def capture_generate(model, records):
    """Observe actual generate arguments/return, forwarding the original objects unchanged."""
    original=model.generate
    owned='generate' in model.__dict__
    previous=model.__dict__.get('generate')
    def wrapped(*args,**kwargs):
        if args or any(key not in kwargs for key in ('input_ids','attention_mask','pixel_values')):
            raise ValueError('unsupported generate call; do not infer token evidence')
        entry={'input_ids':_tensor_values(kwargs['input_ids']),
               'attention_mask':_tensor_values(kwargs['attention_mask']),
               'pixel_tensor':pixel_tensor_digest(kwargs['pixel_values']),
               'generation':{key:kwargs[key] for key in ('max_new_tokens','do_sample','eos_token_id',
                                                         'num_beams','num_return_sequences') if key in kwargs}}
        result=original(*args,**kwargs)
        if not hasattr(result,'detach'):
            raise ValueError('generate output tokens are unavailable')
        entry['generated_token_ids']=_tensor_values(result)
        records.append(entry)
        return result
    model.generate=wrapped
    try:
        yield
    finally:
        if owned:model.generate=previous
        else:delattr(model,'generate')


class CaptureLogits:
    """Delegate the same finite mask and save allowed-token scores before that mask."""
    def __init__(self,delegate,allowed,records):
        self.delegate=delegate;self.allowed=allowed;self.records=records

    def __call__(self,input_ids,scores):
        result=self.delegate(input_ids,scores)
        options=self.allowed(0,input_ids[0])
        values=scores[0,options].detach().float().cpu().tolist()
        safe=[value if math.isfinite(value) else ('-inf' if value<0 else 'inf' if value>0 else 'nan') for value in values]
        self.records.append({'input_ids':_tensor_values(input_ids[0]),'allowed_token_ids':options,
                             'pre_mask_logits':safe})
        return result
