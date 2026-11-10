"""Prepare matched vehicle branches with an unchanged visual pedestrian."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path

BATCH=Path(__file__).resolve().parent
ROOT=BATCH.parents[1]


def write(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8',newline='\n')


def main():
    previous=ROOT/'batches/B091_layer_audit_20261105'
    base=json.loads((previous/'configs/scenes/crossing_action_contract.json').read_bytes())
    config=json.loads((previous/'configs/server169_reference.json').read_bytes())
    config['remote_root']=config['remote_root'].replace(previous.name,BATCH.name)
    config['model_usage']='Frozen visual pedestrian with scheduled vehicle diagnostic branches; no training'
    config['source_files']=['client.py','audit.py','configs/server169.json','configs/protocol.json']
    protocol=json.loads((previous/'configs/protocol_reference.json').read_bytes());protocol['protocol_id']='b092_vehicle_branch_feasibility';protocol['scenarios']=[]
    for name,speed in [('continue_3',3.0),('stop_resume',0.0),('creep_resume',1.0)]:
        scene=deepcopy(base);scene['carla_quality']='Epic';scene['scene']['timeout_frames']=600
        ego=scene['scene']['actors'][0];ego['behavior']={'kind':'fixed'}
        ego['ego_segments']=[{'from_frame':0,'until_frame':34,'target_speed_mps':3.0},
            {'from_frame':34,'until_frame':200,'target_speed_mps':speed},
            {'from_frame':200,'until_frame':620,'target_speed_mps':3.0}]
        scene['episodes'][0]['episode_id']=name
        scene['source_manifest']={'protocol':protocol['protocol_id'],'source_scene':str(previous.relative_to(ROOT)/'configs/scenes/crossing_action_contract.json'),
            'intervention':'ego scheduled speed after control frame 34','analysis_role':'physical_feasibility','baseline_horizon_note':'All branches 30 seconds; official VLA reference 18 seconds.'}
        path=BATCH/'configs/scenes'/f'{name}.json';write(path,scene)
        config['source_files'].append(path.relative_to(BATCH).as_posix())
        protocol['scenarios'].append({'name':name,'family':'pedestrian_cross','template_sha256':sha256(path.read_bytes()).hexdigest()})
    write(BATCH/'configs/server169.json',config);write(BATCH/'configs/protocol.json',protocol)
    reference=previous/'records/dispatch_official_reference_v2.json'
    receipt=json.loads(reference.read_bytes());run=receipt['remote_root']+'/runs/official_reference_v2'
    def probe(case,frame):return {'case':case,'frame':frame,'episode':f'{run}/cases/{case}/{case}'}
    write(BATCH/'configs/probes.json',{'driving':[probe('clear_route_fixed',75),probe('roadside_ped_fixed',250),probe('crossing_action_contract',250)],
        'role':[probe('crossing_action_contract',355)]})
    for name in ('client.py','dispatch.py','audit.py','collect.py'):
        (BATCH/name).write_bytes((previous/name).read_bytes())
    for name in ('records','results','work'):(BATCH/name).mkdir(exist_ok=True)
    print(json.dumps({'scenes':len(protocol['scenarios']),'reference_run':run}))


if __name__=='__main__':main()
