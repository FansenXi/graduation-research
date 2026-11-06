"""Verify model inputs, actual commands and targeted motion coverage."""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
from statistics import median
from trajectory_game.scenario import clearance_m


def read(path):
    return json.loads(path.read_bytes())


def speed(state):
    return math.hypot(*state['velocity_sl_m'])


def bouts(rows, actor, state):
    """Use the B089 hysteresis, duration and displacement thresholds."""
    mode, start, runs = 'stopped',0,[]
    for i,row in enumerate(rows):
        value = speed(row['world_frame']['actors'][actor])
        next_mode = 'moving' if value>=.2 else 'stopped' if value<=.1 else mode
        if next_mode != mode:
            runs.append((mode,start,i-1))
            mode,start=next_mode,i
    runs.append((mode,start,len(rows)-1))
    result=[]
    for mode,start,end in runs:
        positions=[row['world_frame']['actors'][actor]['position_sl_m'] for row in rows[start:end+1]]
        length=sum(math.dist(a,b) for a,b in zip(positions,positions[1:]))
        if mode==state and (end-start+1)*.05>=.3 and (mode=='stopped' or length >= (.2 if actor=='ego' else .1)):
            result.append({'start_frame':start,'end_frame':end,'path_length_m':length})
    return result


def audit(run):
    summary=read(run/'pilot_summary.json')
    assert summary['status']=='passed',summary
    counts={key:0 for key in ('normal_pass','path_entry','risk_recedes','multi_round')}
    results={}
    for case in summary['cases']:
        name=case['name'];folder=run/'cases'/name/name
        config=read(folder/'resolved_run_spec.json')
        result=read(folder/'episode_summary.json')
        data=(folder/'steps.jsonl').read_bytes()
        assert sha256(data).hexdigest()==result['artifact_manifest']['steps_sha256']
        rows=[json.loads(line) for line in data.splitlines()]
        assert len(rows)==result['frame_count'] and not result['fault']
        world=read(folder/'carla_world.json')
        offset=world['first_native_frame']
        queries=[];ego_latencies=[];ego_images=0;readbacks=0;decisions=[]
        previous={}
        contact_frames=[];clearances=[];entered=[]
        for frame,row in enumerate(rows):
            measured=row['world_frame']
            assert measured['frame']==frame and measured['native_frame']==offset+frame
            for key,command in previous.items():
                feedback=measured['feedback'][key]
                assert feedback['applied_command_id']==command['command_id']
                for field,value in command['control_values'].items():
                    if field=='gear' and not command['control_values'].get('manual_gear_shift',False):continue
                    actual=feedback['control_readback'][field]
                    if isinstance(value,(list,tuple)):
                        assert max(abs(a-b) for a,b in zip(actual,value))<1e-5
                    else:assert abs(actual-value)<1e-5
                readbacks+=1
            previous={c['actor_id']:c for c in row['issued_commands']}
            if measured['contact_events']:contact_frames.append(frame)
            actors=measured['actors'];ego,ped=actors['ego'],actors['ped_01']
            clearances.append(clearance_m(tuple(map(tuple,ego['box_vertices_sl_m'])),tuple(map(tuple,ped['box_vertices_sl_m']))))
            band=(min(p[1] for p in ego['box_vertices_sl_m']),max(p[1] for p in ego['box_vertices_sl_m']))
            in_path=max(p[1] for p in ped['box_vertices_sl_m'])>=band[0] and min(p[1] for p in ped['box_vertices_sl_m'])<=band[1]
            if in_path:entered.append(frame)
            evidence=row['ego_evidence'].get('ego',{})
            if 'inference_ms' in evidence:
                ego_latencies.append(evidence['inference_ms'])
                assert evidence['sensor_native_frame']==offset+frame
                assert sha256((folder/evidence['input_image']).read_bytes()).hexdigest()==evidence['input_image_sha256']
                source=folder/evidence['model_input_audit']['file']
                assert sha256(source.read_bytes()).hexdigest()==evidence['model_input_audit']['sha256']
                payload=read(source)
                assert payload['native_frame']==offset+frame
                for call in payload['network_calls']:assert not call['training']
                ego_images+=1
            if evidence.get('reason')=='original_control':
                assert previous['ego']['control_values']==evidence['original_control']
            decision=row['decisions'].get('ped_01')
            if decision:
                decisions.append({'frame':frame,'action':decision['proposed_intent']['action'],
                                  'reason':decision['policy_evidence'].get('reason'),
                                  'queried':decision['policy_evidence'].get('queried',False)})
                ev=decision['policy_evidence']
                if ev.get('queried'):
                    record=read(folder/'model_inputs/ped_01'/f'{frame:06d}.json')
                    request=record['request']
                    assert request['actor_id']=='ped_01' and request['frame']==frame
                    assert request['observed_frame']==record['image_observed_frame']
                    assert record['sensor_native_frame']==offset+request['observed_frame']
                    assert request['observed_frame']<=request['available_frame']<=frame
                    assert sha256((folder/record['input_image']).read_bytes()).hexdigest()==record['input_image_sha256']
                    assert all(c['goal']['owner_actor_id']=='ped_01' for c in request['candidates'])
                    queries.append({'frame':frame,'inference_ms':record['inference_ms'],
                                    'parse_status':record['parse_status'],
                                    'raw_response':record['raw_response'],'selected':record['selected_candidate_id']})
        native = config['scene']['actors'][0]['behavior']['kind'].startswith('simlingo')
        assert readbacks
        if native:assert ego_images
        visual = config['scene']['actors'][1]['behavior']['kind']=='visual_role'
        if visual:assert queries
        valid=sum(q['parse_status']=='valid' for q in queries)
        if visual:assert valid>0,'No model action passed parsing'
        if name.startswith('external_obstacle'):
            assert result['task_outcome']=='contact'
            assert any(e['evidence'].get('scope')=='environment' for row in rows for e in row['world_frame']['contact_events'])
        moves=bouts(rows,'ped_01','moving');ego_stops=bouts(rows,'ego','stopped')
        later_stops=[b for b in ego_stops if b['start_frame']>34]
        actual_retreat=[]
        for i,row in enumerate(rows):
            active=row['active_intents'].get('ped_01')
            if active and active['intent']['action']=='RETREAT':actual_retreat.append(i)
        retreat_distance=0.
        if actual_retreat:
            start=rows[actual_retreat[0]]['world_frame']['actors']['ped_01']['position_sl_m'][1]
            retreat_distance=max(rows[i]['world_frame']['actors']['ped_01']['position_sl_m'][1]-start for i in actual_retreat)
        recovery=None
        if entered:
            last=entered[-1]
            # Risk-recedes label requires an observed retreat, then clearing, then moving again.
            recovery=next((i for i in range(last+1,len(rows)) if speed(rows[i]['world_frame']['actors']['ego'])>1.0),None)
        labels={'normal_pass':name.startswith('normal_pass') and not entered and not contact_frames and result['task_outcome']=='complete',
                'path_entry':bool(entered) and not contact_frames,
                'risk_recedes':bool(entered) and retreat_distance>=.35 and recovery is not None and not contact_frames,
                'multi_round':len(moves)>=3 and len(later_stops)>=2 and not contact_frames}
        for key,value in labels.items():counts[key]+=int(value)
        results[name]={'outcome':result['task_outcome'],'frames':len(rows),'contact_frames':contact_frames,
                       'minimum_clearance_m':min(clearances),'model_queries':queries,'valid_model_outputs':valid,
                       'pedestrian_median_inference_ms':(median(q['inference_ms'] for q in queries) if queries else None),
                       'ego_median_inference_ms':(median(ego_latencies) if ego_latencies else None),'ego_input_images':ego_images,
                       'control_readbacks':readbacks,'pedestrian_move_bouts':moves,'ego_stop_bouts':ego_stops,
                       'retreat_displacement_m':retreat_distance,'decisions':decisions,'target_labels':labels,
                       'steps_sha256':sha256(data).hexdigest()}
    return {'status':'passed','model_interface_verified':True,'cases':results,'target_counts':counts,
            'unfilled_targets':[k for k,v in counts.items() if v<1]}


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();data=audit(args.run)
    args.out.write_text(json.dumps(data,indent=2,allow_nan=False)+'\n',encoding='utf-8',newline='\n')
    print(json.dumps({'status':data['status'],'targets':data['target_counts']}))
