"""Reject degraded VLA baselines and verify the authoritative launch quality."""
import copy
import json
from pathlib import Path
import sys

BATCH=Path(__file__).resolve().parent
sys.path.insert(0,str(BATCH.parents[1]/'src'))
from trajectory_game.configuration import load_run_spec
from client import make_case


def main():
    launch=json.loads((BATCH/'configs/server169_sensors.json').read_bytes())
    protocol=json.loads((BATCH/'configs/protocol_epic.json').read_bytes())
    launch['quality']='Epic'
    config=make_case(protocol['scenarios'][0],launch)
    assert config['carla_quality']=='Epic'
    temporary=BATCH/'work/visual_quality_check.json';temporary.parent.mkdir(exist_ok=True)
    def load(value):
        temporary.write_text(json.dumps(value),encoding='utf-8',newline='\n')
        return load_run_spec(temporary)
    assert load(config).carla_quality=='Epic'
    low=copy.deepcopy(config);low['carla_quality']='Low'
    try:load(low)
    except ValueError as e:assert 'Epic rendering' in str(e)
    else:raise AssertionError('Degraded baseline accepted')
    low['resources']['degraded_visual_audit']=True
    assert load(low).carla_quality=='Low'
    wrong=copy.deepcopy(config);wrong['resources']['model_sensor_profile']='unknown'
    try:load(wrong)
    except ValueError as e:assert 'sensor profile' in str(e)
    else:raise AssertionError('Unknown sensor profile accepted')
    result={'status':'passed','checks':['launch_quality_recorded','epic_baseline_accepted','low_baseline_rejected',
                                       'explicit_low_audit_accepted','unknown_sensor_profile_rejected']}
    (BATCH/'records/visual_quality_cpu.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
