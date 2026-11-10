"""Audit actual pure-visual role input, intent scheduling and physical feedback."""
import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
from statistics import median


def read(path):return json.loads(path.read_bytes())
def speed(state):return math.hypot(*state['velocity_sl_m'])


def audit_case(run,name):
    folder=run/'cases'/name/name
    summary=read(folder/'episode_summary.json');world=read(folder/'carla_world.json')
    data=(folder/'steps.jsonl').read_bytes();assert sha256(data).hexdigest()==summary['artifact_manifest']['steps_sha256']
    rows=[json.loads(line) for line in data.splitlines()];assert len(rows)==summary['frame_count'] and not summary['fault']
    actor='ped_01';offset=world['first_native_frame'];queries=[];actions=[];readbacks=0;prior={};contacts=[];side_motions=[]
    for frame,row in enumerate(rows):
        measured=row['world_frame'];assert measured['frame']==frame and measured['native_frame']==offset+frame
        assert row['per_actor_observations'][actor] is None and row['features'][actor] is None and row['beliefs'][actor] is None
        for key,command in prior.items():
            assert measured['feedback'][key]['applied_command_id']==command['command_id'];readbacks+=1
        prior={c['actor_id']:c for c in row['issued_commands']}
        if measured['contact_events']:contacts.append({'frame':frame,'events':measured['contact_events']})
        decision=row['decisions'].get(actor)
        if not decision:continue
        intent=decision['proposed_intent'];ev=decision['policy_evidence']
        actions.append({'frame':frame,'action':intent['action'],'intent_id':intent['intent_id'],'queried':ev.get('queried',False)})
        if ev.get('queried'):
            record=read(folder/'model_inputs'/actor/'pure_visual/decisions'/f'{frame:06d}.json');request=record['request']
            assert set(request)=={'actor_id','frame','own_state','final_goal','candidates','recent_choices','history_frames','stride_frames','attention_lag_frames','action_contract'}
            assert request['actor_id']==actor and request['frame']==frame and request['own_state']['actor_id']==actor
            assert all(c['goal']['owner_actor_id']==actor for c in request['candidates'])
            for item in record['images']:
                assert item['frame']<=frame-request['attention_lag_frames'] and item['native_frame']==offset+item['frame']
                assert sha256(Path(item['path']).read_bytes()).hexdigest()==item['sha256']
            queries.append({'frame':frame,'action':intent['action'],'raw_response':record['raw_response'],
                            'image_frames':[item['frame'] for item in record['images']],
                            'image_hashes':[item['sha256'] for item in record['images']],
                            'inference_ms':record['evidence'].get('inference_ms'),'reason':record['evidence'].get('reason')})
    assert queries and readbacks
    active_ids={}
    for frame,row in enumerate(rows):
        active=row['active_intents'].get(actor)
        if not active:continue
        intent=active['intent']
        if intent['action'] not in ('SIDE_LEFT','SIDE_RIGHT'):continue
        goal=intent.get('goal_snapshot');assert goal and goal['owner_actor_id']==actor and goal['goal_ref']==intent['goal_ref']
        active_ids.setdefault(intent['intent_id'],[]).append(frame)
    for intent_id,frames in active_ids.items():
        start,end=frames[0],frames[-1]
        initial=rows[start]['world_frame']['actors'][actor]['position_sl_m'];final=rows[end]['world_frame']['actors'][actor]['position_sl_m']
        side_motions.append({'intent_id':intent_id,'start_frame':start,'end_frame':end,
                             'actual_displacement_m':math.dist(initial,final),'start_sl_m':initial,'end_sl_m':final})
    ped_positions=[row['world_frame']['actors'][actor]['position_sl_m'] for row in rows]
    ego_speeds=[speed(row['world_frame']['actors']['ego']) for row in rows]
    latency=[query['inference_ms'] for query in queries if query['inference_ms'] is not None]
    return {'outcome':summary['task_outcome'],'frames':len(rows),'contact_events':contacts,
            'steps_sha256':sha256(data).hexdigest(),'readbacks':readbacks,'queries':queries,
            'queried_actions':dict(Counter(q['action'] for q in queries)),
            'pedestrian_displacement_m':math.dist(ped_positions[0],ped_positions[-1]),
            'ego_max_speed_mps':max(ego_speeds),'side_motions':side_motions,
            'median_inference_ms':median(latency) if latency else None,'role_images_and_truth_separated':True},rows


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--run',type=Path,required=True);parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args();pilot=read(args.run/'pilot_summary.json');assert pilot['status']=='passed',pilot
    cases={};rows={}
    for name in ('memory_none','memory_recent'):
        cases[name],rows[name]=audit_case(args.run,name)
    first_difference=None
    for i,(a,b) in enumerate(zip(rows['memory_none'],rows['memory_recent'])):
        left=a['world_frame']['actors'];right=b['world_frame']['actors']
        delta=max(math.dist(left[actor]['position_sl_m'],right[actor]['position_sl_m']) for actor in ('ego','ped_01'))
        if delta>0.02:first_difference={'frame':i,'max_position_difference_m':delta};break
    result={'status':'passed','cases':cases,'first_position_difference_over_2cm':first_difference,'training_performed':False}
    args.out.write_text(json.dumps(result,indent=2,allow_nan=False)+'\n',encoding='utf-8')
    print(json.dumps({'status':'passed','case_frames':{k:v['frames'] for k,v in cases.items()}}))


if __name__=='__main__':main()
