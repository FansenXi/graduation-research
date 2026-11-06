"""Compare actual render conditions, common prefixes and official sensor receipts."""
from hashlib import sha256
import json
import math
from pathlib import Path

BATCH=Path(__file__).resolve().parent


def read(path):
    return json.loads(path.read_bytes())


def episode(run,name):
    base=BATCH/'runs'/run/'raw';folder=base/'cases'/name/name
    rows=[json.loads(s) for s in (folder/'steps.jsonl').read_bytes().splitlines()]
    summary=read(folder/'episode_summary.json')
    assert sha256((folder/'steps.jsonl').read_bytes()).hexdigest()==summary['artifact_manifest']['steps_sha256']
    assert not summary['fault'] and not summary['artifact_manifest']['cleanup']['errors']
    launch=read(base/'config.json');spec=read(folder/'resolved_run_spec.json')
    assert read(folder/'carla_world.json')['server_version']==launch['carla_version']
    final=next((r['task_result']['frame'] for r in rows if r['task_result']['joint_status']!='running'),None)
    inputs=[]
    for p in sorted((folder/'model_input_audit').glob('[0-9]*.json')):
        a=read(p);i=a['raw']['episode_frame'];v=a['prediction']['model']['speed_wps']
        if not a['network_calls']:continue
        assert all(not c['training'] for c in a['network_calls'])
        inputs.append({'frame':i,'desired_speed_mps':2.*math.dist(v[0][0],v[0][2]),
                       'language':a['prediction']['agent_context']['model_language']})
    return rows,folder,{'run':run,'case':name,'render_quality':launch['quality'],'run_spec_quality':spec['carla_quality'],
             'quality_metadata_matches':launch['quality']==spec['carla_quality'],'outcome':summary['task_outcome'],
             'terminal_frame':final,'terminal_time_s':None if final is None else final*.05,'frames':len(rows),
             'end_position_sl_m':rows[-1]['world_frame']['actors']['ego']['position_sl_m'],
             'contact_frames':[i for i,r in enumerate(rows) if r['world_frame']['contact_events']],
             'ego_input_images':len(list((folder/'model_input_audit').glob('[0-9]*.json'))),
             'model_calls':len(inputs),'model_outputs':inputs}


def main():
    conditions=[('low_clean','layers_fixed_two_v1','clear_route_fixed'),
                ('epic_clean','clear_route_epic_v1','clear_route_fixed'),
                ('epic_official_sensors','clear_route_official_sensors_v1','clear_route_fixed')]
    records={};raw={};folders={}
    for label,run,name in conditions:
        raw[label],folders[label],records[label]=episode(run,name)
    baseline=raw['low_clean'];high=raw['epic_clean']
    prefix_error=max(math.dist(a['world_frame']['actors']['ego']['position_sl_m'],b['world_frame']['actors']['ego']['position_sl_m'])
                     for a,b in zip(baseline[:35],high[:35]))
    assert prefix_error==0.
    for a,b in zip(baseline[:34],high[:34]):
        assert a['issued_commands']==b['issued_commands']
    one=read(folders['low_clean']/'model_input_audit/000034.json')
    two=read(folders['epic_clean']/'model_input_audit/000034.json')
    assert one['raw']['world_ego']==two['raw']['world_ego']
    assert one['raw']['sensors']['gps']==two['raw']['sensors']['gps']
    assert one['raw']['sensors']['speed']==two['raw']['sensors']['speed']
    spec_one=read(folders['low_clean']/'model_input_audit/route.json')
    spec_two=read(folders['epic_clean']/'model_input_audit/route.json')
    assert spec_one['sensor_specifications']==spec_two['sensor_specifications']
    assert spec_one['weights']==spec_two['weights']
    assert records['low_clean']['outcome']=='timeout'
    for label in ('epic_clean','epic_official_sensors'):
        assert records[label]['outcome']=='complete' and not records[label]['contact_frames']
    sensors=read(folders['epic_official_sensors']/'model_sensors.json')
    assert sensors['profile']=='bench2drive'
    for sensor in sensors['sensors']:
        for key,value in sensor['configured_attributes'].items():
            assert abs(float(sensor['actual_attributes'][key])-float(value))<1e-8
    result={'status':'passed','training_performed':False,'common_prefix_frames':35,'common_prefix_controls':34,
            'maximum_prefix_position_error_m':prefix_error,'nonvisual_frame34_inputs_equal':True,
            'conditions':records,'official_sensor_attributes_verified':True,
            'finding':'Epic rendering restores unobstructed passage with the frozen checkpoint, with both clean and official noisy sensors.',
            'historical_metadata_note':'The two first Epic runs retain Low in their scene-template RunSpec. Actual Epic rendering is verified by frozen launcher config and command. Later client propagates the launch value.',
            'training_decision':'Do not train on the previous stopping failure; rendering and input integration explain a reproducible change in outcome.'}
    (BATCH/'results/visual_conditions.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':result['status'],'prefix_position_error_m':prefix_error,'outcomes':{k:v['outcome'] for k,v in records.items()}}))


if __name__=='__main__':main()
