"""Create a new runner from the verified control/recording loop, keeping B039 frozen."""
from remote import ROOT,BATCH
old=ROOT/'batches/B039_stochastic_vru_20261102/run_vru.py'
s=old.read_text('utf-8')
def replace(a,b):
 global s
 assert s.count(a)==1,(a[:80],s.count(a));s=s.replace(a,b)
replace('def episode(cfg,p,family,seed,method,variant,out,client,world,carla,cv2):','def episode(cfg,p,family,seed,method,variant,version,out,client,world,carla,cv2):')
replace("policy=Policy(Path(__file__).parent/p['policy_path'],family,seed)","""initial_y=p['initial_other_lateral_m']
    goal=np.asarray([conflict,-5.6],float)
    policy=Policy(Path(__file__).parent,family,seed,version,[conflict,initial_y],goal)""")
replace("decision_tick=0\n",'decision_tick=0;pending_heading=-math.pi/2\n')
replace("'policy_sha256':policy.sha256,'private_state':policy.private,'model_inference':False,","'policy_sha256':policy.sha256,'private_state':policy.private,'model_inference':False,'NPC_version':version,")
replace("def vector(sign=-1.):return [sign*right.x,sign*right.y,0.]","""def vector(sign=-1.):return [sign*right.x,sign*right.y,0.]
    def heading_vector(angle):return [math.cos(angle)*forward.x+math.sin(angle)*right.x,math.cos(angle)*forward.y+math.sin(angle)*right.y,0.]""")
replace("lib.find('vehicle.diamondback.century')","lib.find(p['two_wheeler_blueprint'])")
replace('location(conflict,4.2),','location(conflict,initial_y),')
replace('location(conflict,4.2,1.),','location(conflict,initial_y,1.),')
replace("if npc_goal is None and otherstate['lateral_m']<=p['other_goal_lateral_m']:npc_goal=t", """npc_position=np.asarray([otherstate['s_m'],otherstate['lateral_m']])
            goal_distance=float(np.linalg.norm(npc_position-goal))
            if npc_goal is None and goal_distance<=p['goal_radius_m']:npc_goal=t""")
replace("pending=policy.decide(decision_tick,elapsed,conflict-own['s_m'],own['speed_mps'],otherstate['lateral_m'],signed);decision_tick+=1", "pending=policy.decide(decision_tick,elapsed,conflict-own['s_m'],own['speed_mps'],npc_position,otherstate['speed_mps'],pending_heading);decision_tick+=1")
replace("limit=p.get('NPC_motor_limits',{}).get('pedestrian_target_rate_mps2',2.5)*dt\n                pending_signed+=max(-limit,min(limit,npc_target-pending_signed))\n                npc_command={'speed':abs(pending_signed),'direction':vector(-1. if pending_signed>=0 else 1.)};npc_control_state={'limited_signed_target_mps':pending_signed}","""limit=p['NPC_motor_limits']['pedestrian_target_rate_mps2']*dt
                pending_signed+=max(-limit,min(limit,npc_target-pending_signed))
                desired_heading=pending_heading if decision is None else decision['target_heading_rad']
                turn=(desired_heading-pending_heading+math.pi)%(2*math.pi)-math.pi
                max_turn=math.radians(p['NPC_heading_rate_deg_s'][family])*dt
                pending_heading+=max(-max_turn,min(max_turn,turn))
                npc_command={'speed':abs(pending_signed),'direction':heading_vector(pending_heading)}
                npc_control_state={'limited_target_mps':pending_signed,'limited_heading_rad':pending_heading}""")
replace("desired_yaw=yaw-90+math.degrees(math.atan2(max(-2.,min(2.,conflict-otherstate['s_m'])),3.))", """desired_heading=pending_heading if decision is None else decision['target_heading_rad']
                turn=(desired_heading-pending_heading+math.pi)%(2*math.pi)-math.pi
                max_turn=math.radians(p['NPC_heading_rate_deg_s'][family])*dt
                pending_heading+=max(-max_turn,min(max_turn,turn))
                desired_yaw=yaw+math.degrees(pending_heading)
                npc_control_state['limited_heading_rad']=pending_heading""")
replace("commands={'ego':command,'other':npc_command};delivery=send(commands)","""if family=='pedestrian_cross' and np.linalg.norm(np.asarray(applied['other']['direction'])-np.asarray(previous['other']['direction']))>1e-5:
                raise RuntimeError('Previous walker direction was not applied')
            commands={'ego':command,'other':npc_command};delivery=send(commands)""")
replace("'ego_target_mps':target,'NPC_target_mps':npc_target,'issued_controls':commands,", "'NPC_version':version,'NPC_goal_distance_m':goal_distance,'NPC_final_goal':goal.tolist(),'ego_target_mps':target,'NPC_target_mps':npc_target,'issued_controls':commands,")
replace("if abs(own['lateral_m'])>2.5 or abs(otherstate['s_m']-conflict)>3.:status='offroute';break", "if abs(own['lateral_m'])>2.5 or abs(otherstate['s_m']-conflict)>p['max_other_longitudinal_deviation_m']:status='offroute';break")
replace("assert len(p['families'])*len(p['seeds'])*len(p['methods'])*len(p['initial_variants'])==p['expected_episodes']", "assert len(p['families'])*len(p['seeds'])*len(p['methods'])*len(p['initial_variants'])*len(p['versions'])==p['expected_episodes']")
replace("for family,variant,seed,method in itertools.product(p['families'],p['initial_variants'],p['seeds'],p['methods']):", "for family,variant,seed,method,version in itertools.product(p['families'],p['initial_variants'],p['seeds'],p['methods'],p['versions']):")
replace('name=f\'{family}_v{variant["id"]}_s{seed}_{method}\'','name=f\'{family}_v{variant["id"]}_s{seed}_{method}_{version}\'')
replace('episode(cfg,p,family,seed,method,variant,args.out/name,client,world,carla,cv2)','episode(cfg,p,family,seed,method,variant,version,args.out/name,client,world,carla,cv2)')
(BATCH/'run_vru.py').write_text(s,'utf-8')
print('Prepared 2D persistent NPC physical runner')
