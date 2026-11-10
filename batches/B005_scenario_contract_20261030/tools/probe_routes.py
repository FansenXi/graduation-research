"""Read static CARLA routes from the existing server without changing the world."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

batch=Path(__file__).resolve().parents[1];root=batch.parents[1];sys.path.insert(0,str(root/'tools'))
from collect_run import SSH_OPTIONS


def main():
    cfg=json.loads((root/'batches/B004_latency_20261030/configs/server169.json').read_text('utf-8'))
    source_root='/desay200T/ct/dev/uid06604/dev/grad/trajectory_game_research/batches/B003_mechanisms_20261030/runs/terminal_candidates12_v1/source'
    code=f'VENDOR={cfg["carla_python"]!r}\nSOURCE={source_root!r}\nPORT={cfg["rpc_port"]!r}\n'+'''
import datetime,hashlib,json,sys
sys.path[:0]=[VENDOR,SOURCE]
import carla
from trajectory_game.carla_support import select_route
client=carla.Client('127.0.0.1',PORT);client.set_timeout(30.)
world=client.get_world();road_map=world.get_map()
class StaticWorld:
 def get_map(self):return road_map
choices=[]
for length in [45.,60.,80.,100.,120.]:
 try:route=select_route(StaticWorld(),{'route_length_m':length,'route_index':0},carla)
 except RuntimeError as error:
  choices.append({'length_m':length,'status':'no_route','error':str(error)});continue
 choices.append({'length_m':length,'status':'found','waypoints':[{'position_m':[w.transform.location.x,w.transform.location.y,w.transform.location.z],
   'yaw_deg':w.transform.rotation.yaw,'road_id':w.road_id,'section_id':w.section_id,'lane_id':w.lane_id} for w in route]})
print(json.dumps({'status':'passed','checked_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),
 'map':road_map.name,'opendrive_sha256':hashlib.sha256(road_map.to_opendrive().encode()).hexdigest(),
 'client_version':client.get_client_version(),'server_version':client.get_server_version(),
 'world_tick_commands_issued':0,'choices':choices}))
'''
    command=['docker','exec','-e','CUDA_VISIBLE_DEVICES=','-e','PYTHONDONTWRITEBYTECODE=1',cfg['client_container'],
        cfg['resources_root']+'/env/bin/python','-B','-c',code]
    remote='import subprocess\nsubprocess.run('+repr(command)+',check=True,timeout=60)\n'
    observed=subprocess.run(['ssh',*SSH_OPTIONS,cfg['server'],'python3','-'],input=remote,text=True,
        encoding='utf-8',capture_output=True,check=True,timeout=90)
    result=json.loads(observed.stdout);result['probe_script_sha256']=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    result['source_root']=source_root;result['server']=cfg['server']
    (batch/'records/route_probe.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='choices'}|{'choices':[{'length_m':c['length_m'],'status':c['status'],
        'start':c['waypoints'][0] if c['status']=='found' else None} for c in result['choices']]},ensure_ascii=False))


if __name__=='__main__':main()
