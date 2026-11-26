"""Replay every NPC decision and audit measured controls, geometry and pair responses."""
import argparse,hashlib,json,math,sys
from collections import Counter,defaultdict
from pathlib import Path
import numpy as np
from shapely.geometry import MultiPoint

def read(p):return json.loads(Path(p).read_text('utf-8'))
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def equal(a,b,tol=3e-5):
 if isinstance(a,dict):
  assert set(a)==set(b),(set(a)-set(b),set(b)-set(a))
  for k in a:equal(a[k],b[k],tol)
 elif isinstance(a,list):
  assert len(a)==len(b)
  for x,y in zip(a,b):equal(x,y,tol)
 elif isinstance(a,(int,float)) and not isinstance(a,bool):assert math.isfinite(a) and abs(a-b)<=tol,(a,b)
 else:assert a==b,(a,b)
def longest_low(rows,prefix):
 spans=[];start=None
 for r in rows:
  low=r['time_s']>=prefix and r['NPC_projection']['speed_mps']<.2 and r['NPC_goal_time_s'] is None
  if low and start is None:start=r['time_s']
  if not low and start is not None:spans.append(r['time_s']-start);start=None
 if start is not None:spans.append(rows[-1]['time_s']-start+.05)
 return max(spans,default=0.)

def main():
 ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
 run=args.run.resolve();batch=run.parents[2];args.out.mkdir(parents=True,exist_ok=False)
 assert read(run/'status.json')['stage']=='passed'
 cfg=read(run/'config.json');p=cfg['baseline_protocol'];pilot=read(run/'pilot_summary.json')
 assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
 attribution=read(run/'renderer_gpu_attribution.json');assert attribution and all(x['gpu_uuid']==cfg['gpu_uuid'] for x in attribution)
 manifest=read(batch/'records/receipts'/run.name/'raw_manifest.json')
 for e in manifest:
  f=(run/e['path']).resolve();assert f.is_relative_to(run) and f.stat().st_size==e['bytes'] and sha(f)==e['sha256']
 frozen=read(run/'source_sha256.json')
 for rel,digest in frozen.items():assert sha(run/'source'/rel)==digest
 assert pilot['completed']==pilot['expected']==p['expected_episodes']==len(pilot['episodes'])
 sys.path.insert(0,str(run/'source'))
 from npc_policy import Policy
 from speed_control import SpeedController
 from measurements import route_projection
 cases=[];groups=defaultdict(list);frames=queries=0
 for ep in pilot['episodes']:
  name=ep['episode_id'];folder=run/name;summary=read(folder/'summary.json');equal(summary,ep)
  initial=read(folder/'initial_state.json');rows=[json.loads(x) for x in (folder/'steps.jsonl').read_text().splitlines()]
  assert summary['resource_cleanup']['status']=='passed' and (folder/'top.mp4').stat().st_size>1000
  conflict=initial['conflict_s_m'];goal=np.array([conflict,-5.6]);policy=Policy(run/'source',ep['family'],ep['seed'],ep['NPC_version'],[conflict,p['initial_other_lateral_m']],goal)
  equal(policy.private,initial['policy_private_state']);assert policy.sha256==summary['policy_sha256']
  prefix=round(p['ego_prefix_duration_s']/.05);interval=round(p['NPC_decision_interval_s']/.05)
  last=None;tick=0;limited=0.;heading=-math.pi/2;eg=None;ng=None;minimum=math.inf;peak=0.;path=0.;previous_xy=None
  controllers={k:SpeedController('pi_hold') for k in ['ego','other']}
  for i,r in enumerate(rows):
   assert r['step']==i and r['frame']==initial['first_frame']+i==r['camera_frame']
   equal(r['time_s'],i*.05);equal(r['camera_timestamp'],r['world_elapsed_seconds'],1e-6)
   assert all(x['status']=='live' for x in r['actor_availability'].values())
   own=route_projection(r['actors']['ego'],initial['origin'],initial['road_yaw_deg']);other=route_projection(r['actors']['other'],initial['origin'],initial['road_yaw_deg'])
   equal(own,r['ego_projection']);equal(other,r['NPC_projection'])
   xy=np.array([other['s_m'],other['lateral_m']]);goal_d=float(np.linalg.norm(xy-goal));equal(goal_d,r['NPC_goal_distance_m'])
   if previous_xy is not None:path+=float(np.linalg.norm(xy-previous_xy))
   previous_xy=xy
   polygons=[MultiPoint(np.asarray(r['actors'][role]['bounding_box_world_vertices_m'])[:,:2]).convex_hull for role in ['ego','other']]
   clear=polygons[0].distance(polygons[1]);overlap=polygons[0].intersection(polygons[1]).area
   equal(clear,r['clearance_m']);equal(overlap,r['overlap_m2']);minimum=min(minimum,clear);peak=max(peak,overlap)
   if own['s_m']>=p['ego_goal_s_m'] and eg is None:eg=r['time_s']
   if goal_d<=p['goal_radius_m'] and ng is None:ng=r['time_s']
   equal(eg,r['ego_goal_time_s']);equal(ng,r['NPC_goal_time_s'])
   target=p['ego_prefix_target_mps'] if i<prefix else 0. if ep['method']=='yield' and (i-prefix)*.05<p['ego_yield_duration_s'] else p['ego_hold_target_mps']
   if own['s_m']>=65:target=0.
   equal(target,r['ego_target_mps'])
   command,state=controllers['ego'].advance(own['speed_mps'],target,.05);equal(state,r['controller_state']['ego'])
   for k in ['throttle','brake']:equal(command[k],r['issued_controls']['ego'][k])
   if i>=prefix:
    if (i-prefix)%interval==0:
     last=policy.decide(tick,(i-prefix)*.05,conflict-own['s_m'],own['speed_mps'],xy,other['speed_mps'],heading);tick+=1;queries+=1
    equal(last,r['NPC_decision'])
   else:assert r['NPC_decision'] is None
   desired=0. if last is None or ng is not None else last['target_speed_mps'];equal(desired,r['NPC_target_mps'])
   rate=p['NPC_motor_limits']['pedestrian_target_rate_mps2' if ep['family']=='pedestrian_cross' else 'bicycle_target_rate_mps2']
   limited=float(limited+np.clip(desired-limited,-rate*.05,rate*.05))
   if last is not None:
    turn=(last['target_heading_rad']-heading+math.pi)%(2*math.pi)-math.pi;limit=math.radians(p['NPC_heading_rate_deg_s'][ep['family']])*.05;heading=float(heading+np.clip(turn,-limit,limit))
   state=r['controller_state']['other'];equal(limited,state['limited_target_mps']);equal(heading,state['limited_heading_rad'])
   if ep['family']=='pedestrian_cross':
    equal(limited,r['issued_controls']['other']['speed']);yaw=math.radians(initial['road_yaw_deg']);v=[math.cos(heading+yaw),math.sin(heading+yaw),0.];equal(v,r['issued_controls']['other']['direction'])
   else:
    cmd,control_state=controllers['other'].advance(other['speed_mps'],limited,.05)
    for k in ['throttle','brake']:equal(cmd[k],r['issued_controls']['other'][k])
   assert r['action_applies_from_frame']==r['frame']+1 and r['control_delivery']['status']=='passed'
   if i:equal(r['previous_controls'],rows[i-1]['issued_controls'])
   for role,old in r['previous_controls'].items():
    fields=['speed','direction'] if role=='other' and ep['family']=='pedestrian_cross' else ['throttle','brake','steer']
    for k in fields:equal(old[k],r['applied_controls'][role][k])
   frames+=1
  both=None if eg is None or ng is None else max(eg,ng)
  equal(both,summary['both_goals_time_s']);equal(eg,summary['ego_goal_time_s']);equal(ng,summary['other_goal_time_s'])
  equal(minimum,summary['minimum_clearance_m']);equal(peak,summary['peak_overlap_m2'])
  status='collision' if any(rows[-1]['contact_events'].values()) else 'overlap' if peak>1e-5 else 'offroute' if abs(rows[-1]['NPC_projection']['s_m']-conflict)>p['max_other_longitudinal_deviation_m'] or abs(rows[-1]['ego_projection']['lateral_m'])>2.5 else 'completed' if both is not None and rows[-1]['time_s']-both>=p['safety_tail_s']-1e-8 else 'timeout'
  assert status==summary['status']
  c={'episode_id':name,'family':ep['family'],'version':ep['NPC_version'],'method':ep['method'],'seed':ep['seed'],
   'status':status,'ego_goal_s':eg,'NPC_goal_s':ng,'both_goal_s':both,'minimum_clearance_m':minimum,'peak_overlap_m2':peak,
   'path_length_m':path,'maximum_actual_speed_mps':max(r['NPC_projection']['speed_mps'] for r in rows),
   'longest_pre_goal_low_speed_s':longest_low(rows,p['ego_prefix_duration_s']),
   'max_longitudinal_excursion_m':max(abs(r['NPC_projection']['s_m']-conflict) for r in rows),
   'steps_sha256':sha(folder/'steps.jsonl')}
  cases.append(c);groups[ep['family'],ep['NPC_version'],ep['seed']].append((c,rows))
 pairs=[]
 for key,group in groups.items():
  assert len(group)==2;left,right=sorted(group,key=lambda x:x[0]['method']);x,y=left[1],right[1]
  common=list(zip(x,y));before=common[:prefix+1]
  initial_error=max(abs(a['actors'][r]['position_m'][k]-b['actors'][r]['position_m'][k]) for a,b in before for r in ['ego','other'] for k in range(3));assert initial_error<1e-4
  for a,b in common:
   if a['NPC_decision'] is not None:equal(a['NPC_decision']['uniform'],b['NPC_decision']['uniform'])
  risk=min(next((r['time_s'] for r in rr if r['ego_projection']['s_m']>=conflict-5),rr[-1]['time_s']) for rr in [x,y])
  diffs=[float(np.linalg.norm(np.asarray(a['actors']['other']['position_m'])-np.asarray(b['actors']['other']['position_m']))) for a,b in common if a['time_s']<risk]
  pairs.append({'family':key[0],'version':key[1],'seed':key[2],'prefix_max_position_error_m':initial_error,'pre_risk_end_s':risk,
   'pre_risk_max_NPC_position_difference_m':max(diffs,default=0.),'full_common_max_NPC_position_difference_m':max(float(np.linalg.norm(np.asarray(a['actors']['other']['position_m'])-np.asarray(b['actors']['other']['position_m']))) for a,b in common)})
 out={'passed':True,'run_id':run.name,'episodes':len(cases),'frames':frames,'NPC_queries_replayed':queries,'raw_files_verified':len(manifest),
  'outcomes':dict(Counter(c['status'] for c in cases)),'by_version':{v:dict(Counter(c['status'] for c in cases if c['version']==v)) for v in p['versions']},
  'cases':cases,'paired_responses':pairs,'pre_risk_responsive_pairs':sum(x['pre_risk_max_NPC_position_difference_m']>.02 for x in pairs),
  'source_states_reused':False,'physical_gpu_index':4}
 (args.out/'audit.json').write_text(json.dumps(out,indent=2)+'\n');print(json.dumps({k:v for k,v in out.items() if k not in ['cases','paired_responses']}))
if __name__=='__main__':main()
