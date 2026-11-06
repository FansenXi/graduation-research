"""Compare blueprint attributes with the independently pinned official wrapper."""
import ast
from hashlib import sha256
import json
from pathlib import Path
from types import SimpleNamespace
import sys

BATCH=Path(__file__).resolve().parent
sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.model_sensors import sensor_attributes


def main():
    relative='Bench2Drive/leaderboard/leaderboard/autoagents/agent_wrapper.py'
    source=(BATCH/'records/upstream'/relative).read_bytes()
    manifest=json.loads((BATCH/'records/upstream_manifest.json').read_bytes())
    assert sha256(source).hexdigest()==manifest[relative]['sha256']
    tree=ast.parse(source.decode())
    cls=next(n for n in tree.body if isinstance(n,ast.ClassDef) and n.name=='AgentWrapper')
    func=next(n for n in cls.body if isinstance(n,ast.FunctionDef) and n.name=='_preprocess_sensor_spec')
    namespace={'carla':SimpleNamespace(Location=lambda **kw:kw,Rotation=lambda **kw:kw,Transform=lambda location,rotation:(location,rotation))}
    exec(compile(ast.Module(body=[func],type_ignores=[]),'<pinned official sensor wrapper>','exec'),namespace)
    results=[]
    for kind in ('sensor.camera.rgb','sensor.other.gnss','sensor.other.imu'):
        spec=dict(type=kind,id=kind,width=1024,height=512,fov=110,x=-1.5,y=0.,z=2.,pitch=0.,roll=0.,yaw=0.)
        type_,id_,transform,official=namespace['_preprocess_sensor_spec'](None,spec)
        assert type_==kind and id_==kind
        assert sensor_attributes(spec,'bench2drive')==official
        results.append({'type':kind,'matched_attributes':official})
    try:sensor_attributes({'type':'sensor.other.imu'},'invalid')
    except ValueError:pass
    else:raise AssertionError('Unknown profile accepted')
    result={'status':'passed','upstream_sha256':sha256(source).hexdigest(),'profiles':results,'training_performed':False}
    (BATCH/'records/sensor_profile_cpu.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
