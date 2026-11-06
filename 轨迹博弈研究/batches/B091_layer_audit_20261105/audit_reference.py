"""Audit official-version reference inputs and motion, independently of outcome."""
import argparse
import json
import math
from pathlib import Path
from audit import audit


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True)
    args=parser.parse_args();run=args.run
    load=lambda p:json.loads(p.read_bytes())
    baseline=audit(run);config=load(run/'config.json');expected=config['baseline_protocol']['map']
    assert config['quality']=='Epic' and config['carla_version']=='0.9.15'
    cases={}
    for name in baseline['cases']:
        folder=run/'cases'/name/name;world=load(folder/'carla_world.json')
        spec=load(folder/'resolved_run_spec.json');sensors=load(folder/'model_sensors.json')
        assert world['client_version']==world['server_version']=='0.9.15'
        assert spec['carla_quality']==config['quality'] and sensors['profile']=='bench2drive'
        origin_error=math.dist(world['origin_xyz_m'][:2],expected['expected_route_origin_xy_m'])
        yaw_error=abs((math.degrees(world['yaw_rad'])-expected['expected_route_yaw_deg']+180)%360-180)
        assert origin_error<=expected['route_origin_tolerance_m'] and yaw_error<=expected['route_yaw_tolerance_deg']
        for sensor in sensors['sensors']:
            for key,value in sensor['configured_attributes'].items():
                assert abs(float(sensor['actual_attributes'][key])-float(value))<1e-8
        navigation=load(folder/'model_navigation.json');assert max(c['error_m'] for c in navigation['validation'])<.02
        rows=[json.loads(s) for s in (folder/'steps.jsonl').read_bytes().splitlines()]
        errors=[]
        for i,row in enumerate(rows[:-1]):
            if row['world_frame']['contact_events'] or rows[i+1]['world_frame']['contact_events']:break
            plan=row['plans']['ped_01'];next_sample=next(s for s in plan['samples'] if s['frame']==i+1)
            actual=rows[i+1]['world_frame']['actors']['ped_01']
            errors.append(math.dist(next_sample['position_sl_m'],actual['position_sl_m']))
        maximum=max(errors,default=0.)
        cases[name]={'outcome':baseline['cases'][name]['outcome'],'origin_error_m':origin_error,
                     'yaw_error_deg':yaw_error,'maximum_walker_position_error_m':maximum,
                     'motion_alignment_passed':maximum<.02,
                     'contact_frames':baseline['cases'][name]['contact_frames']}
    result={'status':'passed' if all(c['motion_alignment_passed'] for c in cases.values()) else 'motion_recalibration_required',
            'version':'0.9.15','render_quality':'Epic','cases':cases,
            'training_performed':False,'training_allowed':False,
            'next_action':'Review the reference evidence and remaining failure attribution; no training is launched.'}
    (run/'reference_audit.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8',newline='\n')
    (run/'audit.json').write_text(json.dumps(baseline,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps(result))


if __name__=='__main__':main()
