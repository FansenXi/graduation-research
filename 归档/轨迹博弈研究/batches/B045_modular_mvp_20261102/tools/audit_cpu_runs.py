"""Audit actual frames, control readback and frozen sources from CPU episodes."""
from pathlib import Path
import hashlib,json,math

def audit_run(root):
    root=Path(root);pilot=json.loads((root/'pilot_summary.json').read_text('utf-8'));issues=[];episodes=[]
    def require(condition,message):
        if not condition:issues.append(message)
    require(pilot['fault'] is None,'pilot component fault')
    for name,digest in pilot['source_manifest']['runtime_source_sha256'].items():
        file=root/'source/trajectory_game'/name
        require(file.is_file() and hashlib.sha256(file.read_bytes()).hexdigest()==digest,'source hash: '+name)
    require((root/'source/run_core.py').is_file(),'frozen operational entry missing')
    require(hashlib.sha256((root/'source/input_config.json').read_bytes()).hexdigest()==pilot['source_manifest']['config_sha256'],'frozen input config hash')
    for item in pilot['episodes']:
        episode=root/item['episode_id'];summary=json.loads((episode/'episode_summary.json').read_text('utf-8'));rows=0;decisions=0;previous=None;phase_changes=[];intent_changes=[];latency_events=[];response_queries=0
        config=json.loads((episode/'resolved_run_spec.json').read_text('utf-8'));dt=config['clock']['physics_step_ns'];actors={a['actor_id']:a for a in config['scene']['actors']}
        positions=[]
        with (episode/'steps.jsonl').open(encoding='utf-8') as stream:
            for line in stream:
                d=json.loads(line);world=d['world_frame'];frame=world['frame'];require(frame==rows,'frame sequence');require(world['time_ns']==frame*dt,'world time')
                if previous:
                    for command in previous['issued_commands']:
                        feedback=world['feedback'][command['actor_id']]
                        require(feedback['applied_command_id']==command['command_id'],'readback ID')
                        require(feedback['control_readback']==command['control_values'],'control values readback')
                for key,obs in d['per_actor_observations'].items():
                    if obs is None:continue
                    require(obs['available_frame']<=frame and obs['observed_frame']<=obs['available_frame'],'observation time')
                    require(all(s['observed_frame']<=obs['observed_frame'] and s['available_frame']<=obs['available_frame'] for s in obs['history']),'causal history')
                for key,feature in d['features'].items():
                    if feature is not None:
                        require(feature['available_frame']<=frame,'feature availability')
                        require(all(feature['values'][name] is None or math.isfinite(feature['values'][name]) for name in feature['values']),'finite features')
                for key,active in d['active_intents'].items():
                    intent=active['intent'];require(intent['actor_id']==key,'intent owner')
                    if intent['sequence']>0:require(active['activated_frame']>=intent['proposed_frame']+1,'intent activation delay')
                    if key=='ped_01':
                        if not intent_changes or intent['intent_id']!=intent_changes[-1]['intent_id']:intent_changes.append({'frame':frame,'intent_id':intent['intent_id'],'action':intent['action'],'goal_ref':intent['goal_ref']})
                        phase=d['plans'][key]['phase']
                        if not phase_changes or phase!=phase_changes[-1]['phase']:phase_changes.append({'frame':frame,'phase':phase})
                        if intent['action']=='WAIT' and math.hypot(*world['actors'][key]['velocity_sl_m'])<=actors[key]['motion']['stop_speed_epsilon']:
                            require(d['plans'][key]['samples'][0]['speed_mps']==0.,'stationary WAIT reference')
                for command in d['issued_commands']:
                    key=command['actor_id'];plan=d['plans'][key]
                    require(command['issued_frame']==frame and command['apply_frame']==frame+1,'issued/apply time')
                    require(plan['plan_id']==command['plan_id'] and plan['intent_id']==command['intent_id'],'plan-command identity')
                    require(plan['valid_from_frame']<=frame+1<=plan['valid_until_frame'],'plan validity')
                decisions+=len(d['decisions'])
                for decision in d['decisions'].values():
                    require(decision['frame']==frame,'decision time')
                    response=decision['responses']
                    if response:
                        response_queries+=1;require(response['origin_frame']==frame,'response origin');groups={}
                        for branch in response['branches']:
                            group=(branch['candidate_id'],branch['other_actor_id']);groups[group]=groups.get(group,0.)+branch['probability']
                            require(branch['trajectory']['start_frame']==frame,'branch time')
                        require(all(abs(p-1.)<1e-9 for p in groups.values()),'branch probability normalization')
                positions.append({'frame':frame,'ego_s_m':world['actors']['ego']['position_sl_m'][0],'ped_sl_m':world['actors']['ped_01']['position_sl_m']})
                previous=d;rows+=1
        require(rows==summary['frame_count']==summary['artifact_manifest']['steps_rows'],'summary frame count')
        require(previous is not None and not previous['issued_commands'],'final frame issues no unobserved command')
        require(summary['artifact_manifest']['cleanup']['errors']==[] and summary['artifact_manifest']['cleanup']['world_ticks_requested']==0,'cleanup receipt')
        with (episode/'steps.jsonl').open('rb') as stream:digest=hashlib.file_digest(stream,'sha256').hexdigest()
        require(digest==summary['artifact_manifest']['steps_sha256'],'trace hash')
        episodes.append({'episode_id':summary['episode_id'],'task_outcome':summary['task_outcome'],'fault':summary['fault'],'frames':rows,'decisions':decisions,'response_queries':response_queries,'steps_sha256':digest,'goal_events':{k:v['goal_events'] for k,v in summary['participants'].items()},'phase_changes':phase_changes,'intent_changes':intent_changes,'positions':positions})
    return {'status':'passed' if not issues else 'failed','run':str(root),'issues':sorted(set(issues)),'episodes':episodes}
