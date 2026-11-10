"""Annotate observed motion sequences in complete two-participant CARLA encounters."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from math import dist, hypot
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from produce_response_data import read_episode


def motion_bouts(frames, actor, dt, cfg):
    mode = 'stopped'
    start = 0
    runs = []
    for i,frame in enumerate(frames):
        speed = hypot(*frame['states'][actor][2:4])
        current = mode
        if speed>=cfg['moving_speed_mps']:
            current = 'moving'
        elif speed<=cfg['stopped_speed_mps']:
            current = 'stopped'
        if current!=mode:
            runs.append((mode,start,i-1))
            mode,start = current,i
    runs.append((mode,start,len(frames)-1))
    minimum = cfg['minimum_move_m']['ego' if actor==0 else 'npc']
    result = []
    for mode,start,end in runs:
        positions = [frame['states'][actor][:2] for frame in frames[start:end+1]]
        length = sum(dist(a,b) for a,b in zip(positions,positions[1:]))
        duration = (end-start+1)*dt
        threshold = cfg['minimum_bout_s'] if mode=='moving' else cfg['minimum_stop_s']
        if duration<threshold or mode=='moving' and length<minimum:
            continue
        result.append({'state':mode,'start_frame':start,'end_frame':end,
                       'start_s':round(start*dt,3),'end_s':round(end*dt,3),
                       'duration_s':round(duration,3),'path_length_m':round(length,4),
                       'start_position_sl_m':positions[0],'end_position_sl_m':positions[-1]})
    return result


def annotate(folder, cfg):
    episode = read_episode(folder)
    frames, spec = episode['frames'],episode['config']
    dt = spec['clock']['physics_step_ns']/1e9
    ego,npc = spec['scene']['actors']
    key = npc['actor_id']
    npc_bouts = motion_bouts(frames,1,dt,cfg)
    ego_bouts = motion_bouts(frames,0,dt,cfg)
    moves = [b for b in npc_bouts if b['state']=='moving']
    ego_moves = [b for b in ego_bouts if b['state']=='moving']
    conflict = spec['scene']['public_geometry']['conflict_s_m']
    yield_stops = [b for b in ego_bouts if b['state']=='stopped'
                   and max(p[0] for p in frames[b['start_frame']]['boxes'][0])<conflict
                   and any(move['end_frame']<b['start_frame'] for move in ego_moves)]
    transitions, retreat, blocked = [], [], []
    previous = None
    retreat_start = None
    sign = 1. if npc['initial_state']['position_sl_m'][1]>=0 else -1.
    with (folder/'steps.jsonl').open(encoding='utf-8') as stream:
        for i,line in enumerate(stream):
            row = json.loads(line)
            active = row['active_intents'].get(key)
            action = active['intent']['action'] if active else None
            if action!=previous:
                observation = row['per_actor_observations'].get(key)
                visible = None if observation is None else {
                    'observed_frame':observation['observed_frame'],
                    'available_frame':observation['available_frame'],
                    'other_states':[{field:peer[field] for field in
                                     ('actor_id','position_sl_m','velocity_sl_m','observed_frame','available_frame')}
                                    for peer in observation['observed_actors']]}
                transitions.append({'frame':i,'time_s':round(i*dt,3),'intent':action,'observation':visible})
                if previous=='RETREAT' and retreat_start is not None:
                    positions=[frame['states'][1][1]*sign for frame in frames[retreat_start:i]]
                    retreat.append({'start_s':round(retreat_start*dt,3),'end_s':round(i*dt,3),
                                    'outward_displacement_m':round(max(positions)-positions[0],4)})
                    retreat_start = None
                if action=='RETREAT':
                    retreat_start = i
                previous = action
            plan = row['plans'].get(key)
            if plan and plan['phase']=='BLOCKED' and (not blocked or i!=blocked[-1]['last_frame']+1):
                blocked.append({'first_frame':i,'last_frame':i})
            elif plan and plan['phase']=='BLOCKED':
                blocked[-1]['last_frame']=i
    if retreat_start is not None:
        positions=[frame['states'][1][1]*sign for frame in frames[retreat_start:]]
        retreat.append({'start_s':round(retreat_start*dt,3),'end_s':round((len(frames)-1)*dt,3),
                        'outward_displacement_m':round(max(positions)-positions[0],4)})
    actual_retreat = any(row['outward_displacement_m']>=cfg['minimum_actual_retreat_m'] for row in retreat)
    yield_after_probe = (len(moves)>=2 and any(b['start_s']<moves[-1]['start_s']<b['end_s'] for b in yield_stops)
                         and episode['summary']['task_outcome']=='complete')
    multi_round = len(moves)>=3 and len(yield_stops)>=2
    deadlocks = []
    if episode['summary']['task_outcome']=='timeout':
        for a in ego_bouts:
            for b in npc_bouts:
                start,end = max(a['start_s'],b['start_s']),min(a['end_s'],b['end_s'])
                if a['state']==b['state']=='stopped' and end-start>=cfg['deadlock_s']:
                    deadlocks.append({'start_s':start,'end_s':end})
    return {'episode_id':episode['summary']['episode_id'],'source':episode['source'],
            'policies':{'ego':ego.get('behavior',{}).get('kind','fixed'),'npc':npc['behavior']['kind']},
            'task_outcome':episode['summary']['task_outcome'],'ego_motion_bouts':ego_bouts,
            'npc_motion_bouts':npc_bouts,'npc_intent_transitions':transitions,'retreat_attempts':retreat,
            'blocked_intervals':blocked,'mutual_stop_intervals':deadlocks,
            'labels':{'yield_after_probe':yield_after_probe,'multi_round':multi_round,'actual_retreat':actual_retreat,
                      'sustained_mutual_stop':bool(deadlocks)},
            'valid_npc_motion_bouts':len(moves),'ego_yield_stops':len(yield_stops)}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args=parser.parse_args()
    if args.out.exists():
        parser.error('Use a new annotation output directory')
    protocol_bytes=args.config.read_bytes()
    cfg=json.loads(protocol_bytes)
    source=(ROOT/cfg['source']).resolve()
    if not source.is_relative_to(ROOT):
        parser.error('Source must stay in the project')
    results=[]
    for path in sorted(source.rglob('steps.jsonl')):
        spec=json.loads(path.with_name('resolved_run_spec.json').read_bytes())
        if spec['scene']['actors'][0].get('behavior',{}).get('kind')=='reactive_yield':
            results.append(annotate(path.parent,cfg))
    data=''.join(json.dumps(row,ensure_ascii=False,separators=(',',':'),allow_nan=False)+'\n'
                 for row in results).encode()
    args.out.mkdir(parents=True)
    (args.out/'negotiation_events.jsonl').write_bytes(data)
    manifest={'episodes':len(results),'sha256':sha256(data).hexdigest(),
              'protocol_sha256':sha256(protocol_bytes).hexdigest(),
              'labels':dict(Counter(key for row in results for key,value in row['labels'].items() if value))}
    (args.out/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n','utf8',newline='\n')
    print(json.dumps(manifest))


if __name__=='__main__':
    main()
