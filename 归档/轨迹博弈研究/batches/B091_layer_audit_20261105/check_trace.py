"""Verify audit hooks preserve model arguments, output and random state on CPU."""
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import random
from typing import NamedTuple
import sys
import numpy as np

BATCH=Path(__file__).resolve().parent;sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.model_trace import ModelInputTrace,describe,frozen_cpu


@dataclass
class Input:
    pixels:object
    speed:object
    prompt:str


class OfficialStyleInput(NamedTuple):
    pixels:object
    speed:object
    prompt:object


class Model:
    training=False
    hook=None
    def register_forward_pre_hook(self,callback,with_kwargs):
        assert with_kwargs;self.hook=callback
        class Handle:
            def remove(handle):self.hook=None
        return Handle()
    def __call__(self,data):
        if self.hook is not None:assert self.hook(self,(data,),{}) is None
        return data.pixels.sum()+data.speed[0]


def main():
    import tempfile
    (BATCH/'work').mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BATCH/'work') as temp:
        model=Model();data=Input(np.arange(12,dtype=np.uint8).reshape(2,2,3),np.array([3.2]),'follow the road')
        before=data.pixels.copy();expected=model(data);rng=random.getstate();numpy_rng=np.random.get_state()
        trace=ModelInputTrace(temp,{'snapshot_episode_frames':[]},model)
        trace.before(101,{'episode_frame':1,'sensors':{'rgb':(101,data.pixels),'speed':(101,{'speed':3.2})}})
        result=model(data);receipt=trace.after({'result':float(result)},{'brake':0.})
        assert np.array_equal(before,data.pixels) and result==expected and random.getstate()==rng
        now=np.random.get_state();assert now[0]==numpy_rng[0] and np.array_equal(now[1],numpy_rng[1]) and now[2:]==numpy_rng[2:]
        file=Path(temp)/receipt['file'];record=json.loads(file.read_bytes())
        assert sha256(file.read_bytes()).hexdigest()==receipt['sha256'] and record['network_calls'][0]['training'] is False
        assert record['network_calls'][0]['args'][0]['fields']['prompt']=='follow the road'
        clone=frozen_cpu(data);clone.pixels[0,0,0]=99;assert data.pixels[0,0,0]==0
        named=OfficialStyleInput(data.pixels,data.speed,'go')
        assert describe(named)['fields']['prompt']=='go'
        assert isinstance(frozen_cpu(named),OfficialStyleInput)
        trace.close();assert model.hook is None
        manifest=json.loads((Path(temp)/'model_input_audit/manifest.json').read_bytes());assert manifest['frames']==1 and manifest['unfinished_frame'] is None
    result={'status':'passed','checks':['argument_identity','unchanged_input_values','unchanged_model_output',
        'unchanged_python_rng','unchanged_numpy_rng','actual_forward_capture','input_dataclass_fields',
        'independent_snapshot_copy','hook_cleanup','manifest_and_digest','namedtuple_field_identity']}
    (BATCH/'records/trace_cpu.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
