"""Full raw manifest, frozen-policy, physical geometry and paired-response audit."""
import argparse,hashlib,json,math,sys
from collections import Counter,defaultdict
from pathlib import Path
import numpy as np
from shapely.geometry import MultiPoint


def read(p):return json.loads(p.read_text('utf8'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def lines(p):return [json.loads(v) for v in p.read_text('utf8').splitlines()]
def equal(a,b,tol=2e-5):
    if isinstance(a,dict):assert set(a)==set(b);[equal(a[k],b[k],tol) for k in a]
    elif isinstance(a,list):assert len(a)==len(b);[equal(x,y,tol) for x,y in zip(a,b)]
    elif isinstance(a,(int,float)) and not isinstance(a,bool):assert math.isfinite(a) and abs(a-b)<=tol,(a,b)
    else:assert a==b,(a,b)


def main():
    ap=argparse.ArgumentParser();ap.add_argument('--run',type=Path,required=True);ap.add_argument('--out',type=Path,required=True);args=ap.parse_args()
    run=args.run.resolve();b=run.parents[2];assert not args.out.exists()
    assert read(run/'status.json')['stage']=='passed';cfg=read(run/'config.json');p=cfg['baseline_protocol'];pilot=read(run/'pilot_summary.json')
    assert cfg['gpu_index']==4 and cfg['gpu_uuid']=='GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    manifest=b/'records/receipts'/run.name/'raw_manifest.json'
    for item in read(manifest):
        file=(run/item['path']).resolve();assert file.is_relative_to(run) and file.stat().st_size==item['bytes'] and sha(file)==item['sha256']
    source=read(run/'source_sha256.json')
    for name,digest in source.items():assert sha(run/'source'/name)==digest
    assert len(pilot['episodes'])==pilot['completed']==pilot['expected']==p['expected_episodes']
    sys.path.insert(0,str(run/'source'));from npc_policy import Policy;from speed_control import SpeedController;from measurements import route_projection
    groups=defaultdict(list);cases=[];frames=queries=0
    for episode in pilot['episodes']:
        name=episode['episode_id'];folder=run/name;initial=read(folder/'initial_state.json');rows=lines(folder/'steps.jsonl');summary=read(folder/'summary.json')
        equal(episode,summary);assert summary['resource_cleanup']['status']=='passed' and (folder/'top.mp4').stat().st_size>1000
        policy=Policy(run/'source'/p['policy_path'],episode['family'],episode['seed']);equal(policy.private,initial['policy_private_state'])
        assert policy.sha256==episode['policy_sha256'];dt=p['simulation_dt_s'];prefix=round(p['ego_prefix_duration_s']/dt);interval=round(p['NPC_decision_interval_s']/dt)
        ego_goal=npc_goal=None;minimum=math.inf;peak=0.;last_decision=None;tick=0;controller=SpeedController('pi_hold')
        mode_switches=0;last_action=None;limited=0.
        for index,row in enumerate(rows):
            assert row['step']==index and row['frame']==initial['first_frame']+index and row['camera_frame']==row['frame']
            equal(row['time_s'],index*dt);equal(row['camera_timestamp'],row['world_elapsed_seconds'],1e-6)
            assert set(row['actors'])=={'ego','other'} and all(x['status']=='live' for x in row['actor_availability'].values())
            own=route_projection(row['actors']['ego'],initial['origin'],initial['road_yaw_deg']);other=route_projection(row['actors']['other'],initial['origin'],initial['road_yaw_deg'])
            equal(own,row['ego_projection']);equal(other,row['NPC_projection'])
            polygons=[MultiPoint([(v[0],v[1]) for v in row['actors'][r]['bounding_box_world_vertices_m']]).convex_hull for r in ['ego','other']]
            distance=float(polygons[0].distance(polygons[1]));overlap=float(polygons[0].intersection(polygons[1]).area)
            equal(distance,row['clearance_m']);equal(overlap,row['overlap_m2']);minimum=min(minimum,distance);peak=max(peak,overlap)
            assert row['control_delivery']['status']=='passed' and row['control_delivery']['requested_world_tick'] is False
            assert row['action_applies_from_frame']==row['frame']+1
            if index:equal(row['previous_controls'],rows[index-1]['issued_controls'])
            for role,previous in row['previous_controls'].items():
                for key in ['speed'] if role=='other' and episode['family']=='pedestrian_cross' else ['throttle','brake','steer']:
                    equal(row['applied_controls'][role][key],previous[key])
            if own['s_m']>=p['ego_goal_s_m'] and ego_goal is None:ego_goal=row['time_s']
            if other['lateral_m']<=p['other_goal_lateral_m'] and npc_goal is None:npc_goal=row['time_s']
            equal(row['ego_goal_time_s'],ego_goal);equal(row['NPC_goal_time_s'],npc_goal)
            expected_target=p['ego_prefix_target_mps'] if index<prefix else (0. if episode['method']=='yield' and (index-prefix)*dt<p['ego_yield_duration_s'] else p['ego_hold_target_mps'])
            if own['s_m']>=65:expected_target=0.
            equal(expected_target,row['ego_target_mps']);command,state=controller.advance(own['speed_mps'],expected_target,dt)
            equal(state,row['controller_state']['ego'])
            for key in ['throttle','brake']:equal(command[key],row['issued_controls']['ego'][key])
            if index>=prefix:
                if (index-prefix)%interval==0:
                    last_decision=policy.decide(tick,(index-prefix)*dt,initial['conflict_s_m']-own['s_m'],own['speed_mps'],other['lateral_m'],row['NPC_signed_speed_mps']);tick+=1;queries+=1
                    if last_action is not None:mode_switches+=int(last_action!=last_decision['executed_action'])
                    last_action=last_decision['executed_action']
                equal(last_decision,row['NPC_decision'])
                equal(0. if npc_goal is not None else last_decision['target_speed_mps'],row['NPC_target_mps'])
            else:assert row['NPC_decision'] is None and row['NPC_target_mps']==0.
            if episode['family']=='pedestrian_cross':
                rate=p.get('NPC_motor_limits',{}).get('pedestrian_target_rate_mps2',2.5)
                limited+=max(-rate*dt,min(rate*dt,row['NPC_target_mps']-limited))
                equal(limited,row['controller_state']['other']['limited_signed_target_mps'])
                equal(abs(limited),row['issued_controls']['other']['speed'])
            elif 'NPC_motor_limits' in p:
                rate=p['NPC_motor_limits']['bicycle_target_rate_mps2'];limited+=max(-rate*dt,min(rate*dt,max(0.,row['NPC_target_mps'])-limited))
                equal(limited,row['controller_state']['other']['limited_target_mps'])
            frames+=1
        contact=any(rows[-1]['contact_events'].values());both=None if ego_goal is None or npc_goal is None else max(ego_goal,npc_goal)
        if contact:status='collision'
        elif peak>1e-5:status='overlap'
        elif abs(rows[-1]['ego_projection']['lateral_m'])>2.5 or abs(rows[-1]['NPC_projection']['s_m']-initial['conflict_s_m'])>3:status='offroute'
        elif both is not None and rows[-1]['time_s']-both>=p['safety_tail_s']-1e-8:status='completed'
        else:assert len(rows)==round(p['timeout_sim_s']/dt);status='timeout'
        assert status==summary['status'];equal(minimum,summary['minimum_clearance_m']);equal(peak,summary['peak_overlap_m2'])
        equal(ego_goal,summary['ego_goal_time_s']);equal(npc_goal,summary['other_goal_time_s']);equal(both,summary['both_goals_time_s'])
        value={'episode_id':name,'family':episode['family'],'variant':episode['initial_variant'],'seed':episode['seed'],'method':episode['method'],
               'status':status,'ego_goal_s':ego_goal,'NPC_goal_s':npc_goal,'both_goal_s':both,'minimum_clearance_m':minimum,'peak_overlap_m2':peak,
               'NPC_decisions':tick,'executed_mode_switches':mode_switches,'NPC_final_lateral_m':rows[-1]['NPC_projection']['lateral_m'],
               'first_NPC_motion_s':None,
               'steps_sha256':sha(folder/'steps.jsonl')}
        # First route-lateral advancement by at least 0.15 m and measured motion.
        start_y=rows[0]['NPC_projection']['lateral_m']
        value['first_NPC_motion_s']=next((x['time_s'] for x in rows if x['NPC_projection']['lateral_m']<start_y-.15 and abs(x['NPC_signed_speed_mps'])>.2),None)
        cases.append(value);groups[episode['family'],episode['initial_variant'],episode['seed']].append((value,rows))
    pairs=[]
    for key,group in groups.items():
        assert len(group)==2;left,right=sorted(group,key=lambda x:x[0]['method']);a,brows=left[1],right[1]
        prefix=round(p['ego_prefix_duration_s']/p['simulation_dt_s']);common=list(zip(a,brows));prefixes=common[:prefix+1]
        max_pos=max(abs(x['actors'][role]['position_m'][axis]-y['actors'][role]['position_m'][axis]) for x,y in prefixes for role in ['ego','other'] for axis in range(3))
        max_vel=max(abs(x['actors'][role]['velocity_mps'][axis]-y['actors'][role]['velocity_mps'][axis]) for x,y in prefixes for role in ['ego','other'] for axis in range(3))
        assert max_pos<1e-4 and max_vel<1e-4,(key,max_pos,max_vel)
        sampled=[(x,y) for x,y in common if x['step']>=prefix and (x['step']-prefix)%interval==0]
        assert all(x['NPC_decision']['uniform']==y['NPC_decision']['uniform'] for x,y in sampled)
        valid=[]
        for x,y in common[prefix:]:
            if any(x['contact_events'].values()) or any(y['contact_events'].values()) or x['overlap_m2']>1e-5 or y['overlap_m2']>1e-5:break
            valid.append((x,y))
        pairs.append({'family':key[0],'variant':key[1],'seed':key[2],'statuses':[left[0]['status'],right[0]['status']],
                      'prefix_maximum_position_difference_m':max_pos,'prefix_maximum_velocity_difference_mps':max_vel,
                      'matched_sampling_ticks':len(sampled),'pre_risk_samples':len(valid),
                      'maximum_pre_risk_NPC_position_difference_m':max((math.dist(x['actors']['other']['position_m'],y['actors']['other']['position_m']) for x,y in valid),default=0.),
                      'first_pre_risk_NPC_difference_s':next((x['time_s'] for x,y in valid if math.dist(x['actors']['other']['position_m'],y['actors']['other']['position_m'])>.02),None),
                      'hold_NPC_goal_s':left[0]['NPC_goal_s'],'yield_NPC_goal_s':right[0]['NPC_goal_s']})
    result={'status':'passed','run_id':run.name,'episodes':len(cases),'frames':frames,'policy_queries_recomputed':queries,
            'raw_files_verified':len(read(manifest)),'raw_manifest_sha256':sha(manifest),'cases':cases,'pairs':pairs,
            'status_counts':dict(Counter(c['status'] for c in cases)),'policy_sha256':sha(run/'source'/p['policy_path']),
            'analysis_source_sha256':sha(Path(__file__)),'scope':'Physical stochastic-participant pilot; fixed ego interventions, synthetic-trained NPC'}
    args.out.mkdir(parents=True);(args.out/'VRU_audit.json').write_text(json.dumps(result,indent=2,allow_nan=False)+'\n','utf8')
    (args.out/'analysis_source.py').write_bytes(Path(__file__).read_bytes());print(json.dumps({k:result[k] for k in ['status','episodes','frames','policy_queries_recomputed','status_counts']}))


if __name__=='__main__':main()
