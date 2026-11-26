"""Export same-initial-state action-conditioned response samples from CARLA traces."""

import argparse
from collections import Counter
from copy import deepcopy
from hashlib import sha256
from itertools import combinations
import json
from math import dist, hypot, isfinite, remainder, tau
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'src'))
from trajectory_game.scenario import clearance_m


def checked_path(relative):
    path = (ROOT/relative).resolve()
    if not path.is_relative_to(ROOT):
        raise ValueError(f'Source path escapes the repository: {relative}')
    return path


def read_episode(folder):
    summary_path = folder/'episode_summary.json'
    config_path = folder/'resolved_run_spec.json'
    trace_path = folder/'steps.jsonl'
    summary_bytes, config_bytes = summary_path.read_bytes(), config_path.read_bytes()
    summary, config = json.loads(summary_bytes), json.loads(config_bytes)
    manifest = summary['artifact_manifest']
    if (summary['fault'] is not None or manifest['backend'] != 'carla'
            or config['resources']['backend'] != 'carla'):
        raise ValueError(f'Need an intact physical episode: {folder.name}')
    ego, npc = config['scene']['actors']
    if ego['actor_id'] != 'ego' or npc['kind'] not in ('pedestrian','bicycle'):
        raise ValueError(f'Unsupported participants: {folder.name}')
    frames, digest, previous = [], sha256(), None
    dt_ns = config['clock']['physics_step_ns']
    lag = config['clock']['control_application_lag_frames']
    if lag != 1:
        raise ValueError('Expected one-frame control application')
    with trace_path.open('rb') as stream:
        for index, line in enumerate(stream):
            digest.update(line)
            row = json.loads(line)
            world = row['world_frame']
            actors = [world['actors'][key] for key in ('ego',npc['actor_id'])]
            feedback = world['feedback']['ego']
            if (world['frame'] != index or world['time_ns'] != index*dt_ns or feedback['frame'] != index
                    or feedback['applied_command_id'] != previous):
                raise ValueError(f'Frame or control timing mismatch: {folder.name}/{index}')
            command = next((item for item in row['issued_commands'] if item['actor_id']=='ego'), None)
            if command and (command['issued_frame'] != index or command['apply_frame'] != index+lag):
                raise ValueError(f'Invalid ego command timing: {folder.name}/{index}')
            previous = command['command_id'] if command else None
            states = [[*actor['position_sl_m'],*actor['velocity_sl_m'],actor['body_heading_rad']] for actor in actors]
            if not all(isfinite(value) for state in states for value in state):
                raise ValueError(f'Non-finite state: {folder.name}/{index}')
            frames.append({'states':states,'boxes':[a['box_vertices_sl_m'] for a in actors],
                           'readback':feedback['control_readback'],
                           'events':sorted({e['event_kind'] for e in world['contact_events']})})
    if digest.hexdigest()!=manifest['steps_sha256'] or len(frames)!=manifest['steps_rows'] or len(frames)!=summary['frame_count']:
        raise ValueError(f'Trace does not match recorded receipt: {folder.name}')
    return {'frames':frames,'summary':summary,'config':config,
            'source':{'path':folder.relative_to(ROOT).as_posix(),'episode':summary['episode_id'],
                      'trace_sha256':digest.hexdigest(),'config_sha256':sha256(config_bytes).hexdigest(),
                      'summary_sha256':sha256(summary_bytes).hexdigest()}}


def fixed_config(episode):
    cfg = episode['config']
    scene = deepcopy(cfg['scene'])
    scene['actors'][0].pop('ego_segments')
    return {'scene':scene,'clock':cfg['clock'],'evaluation':cfg['evaluation'],
            'seed':cfg['episodes'][0]['seed']}


def shared_prefix(ref, other, branch, opts):
    if fixed_config(ref)!=fixed_config(other):
        raise ValueError('Pair scene, policy, seed or clock differs')
    if min(len(ref['frames']),len(other['frames']))<=branch:
        raise ValueError('Pair ends before the registered branch')
    for a,b in zip(ref['frames'][:branch+1],other['frames'][:branch+1]):
        for left,right in zip(a['states'],b['states']):
            if (dist(left[:2],right[:2])>opts['state_tolerance_m']
                    or dist(left[2:4],right[2:4])>opts['speed_tolerance_mps']
                    or abs(remainder(left[4]-right[4],tau))>opts['heading_tolerance_rad']):
                raise ValueError('Pair diverges in the shared motion history')
        if different_controls(a,b,opts):
            raise ValueError('Pair control diverges before the branch is applied')


def different_controls(a,b,opts):
    left,right = a['readback'],b['readback']
    return left.keys()!=right.keys() or any(abs(left[k]-right[k])>opts['control_tolerance'] for k in left)


def integral_frames(seconds, dt):
    frames = round(seconds/dt)
    if abs(frames*dt-seconds)>1e-8:
        raise ValueError('Sampling must align with the simulator clock')
    return frames


def state_at(frame, index, branch, conflict, dt):
    states = [[round(state[0]-conflict,4),*(round(value,4) for value in state[1:])]
              for state in frame['states']]
    return {'t_s':round((index-branch)*dt,6),'ego':states[0],'npc':states[1]}


def event_summary(frames, branch, geometry, dt, opts):
    conflict = geometry['conflict_s_m']
    lo,hi = geometry['ego_lane_lateral_bounds_m']
    origin = frames[branch]['states'][1][:2]
    event = dict.fromkeys(('ego_front','ego_center','npc_center','npc_lane_entry','npc_motion','npc_stop',
                           'contact','overlap'))
    for name in ('contact','overlap'):
        event[name] = next((i for i in range(branch,len(frames)) if name in frames[i]['events']),None)
    last = first_or((event['contact'],event['overlap']),len(frames)-1)
    hold = integral_frames(opts['stop_hold_s'],dt)
    stop_start, minimum = None, float('inf')
    for i in range(branch,last+1):
        frame = frames[i]
        ego,npc = frame['states']
        ego_box,npc_box = frame['boxes']
        lateral = [l for _,l in npc_box]
        minimum = min(minimum,clearance_m(ego_box,npc_box))
        tests = {'ego_front':max(s for s,_ in ego_box)>=conflict,
                 'ego_center':ego[0]>=conflict,'npc_center':npc[1]<=0,
                 'npc_lane_entry':min(lateral)<=hi and max(lateral)>=lo,
                 'npc_motion':dist(npc[:2],origin)>=opts['response_displacement_m']}
        for name, present in tests.items():
            if present and event[name] is None:
                event[name] = i
        slow = hypot(*npc[2:4])<=opts['stop_speed_mps']
        if event['npc_motion'] is not None and slow:
            if stop_start is None:
                stop_start = i
            if i-stop_start>=hold and event['npc_stop'] is None:
                event['npc_stop'] = stop_start
        else:
            stop_start = None
    a,b = event['ego_center'],event['npc_center']
    order = None if a is None or b is None else ('ego' if a<b else 'npc' if b<a else 'same_frame')
    return event, round(minimum,4), order, last


def first_or(values, fallback):
    return min((value for value in values if value is not None),default=fallback)


def build_sample(source, name, episodes, opts):
    branch = source['branch_frame']
    reference = next(iter(episodes.values()))
    cfg = reference['config']
    geometry = cfg['scene']['public_geometry']
    dt = cfg['clock']['physics_step_ns']/1e9
    step = integral_frames(opts['sample_dt_s'],dt)
    horizon = integral_frames(opts['horizon_s'],dt)
    past = 0 if source['split']=='single_frame_validation' else integral_frames(opts['history_s'],dt)
    if branch<past or horizon % step or past % step:
        raise ValueError('Incomplete or unaligned common history')
    conflict = geometry['conflict_s_m']
    history = [state_at(reference['frames'][i],i,branch,conflict,dt)
               for i in range(branch-past,branch+1,step)]
    actions, raw_events, last_valid = {}, {}, {}
    for arm,episode in episodes.items():
        shared_prefix(reference,episode,branch,opts)
        frames = episode['frames']
        event,minimum,order,last = event_summary(frames,branch,geometry,dt,opts)
        last_valid[arm],raw_events[arm] = last,event
        future = [state_at(frames[i],i,branch,conflict,dt) if i<=last else None
                  for i in range(branch+step,branch+horizon+1,step)]
        schedule = episode['config']['scene']['actors'][0]['ego_segments']
        plan = [{'from_s':round((max(branch,part['from_frame'])-branch)*dt,6),
                 'until_s':round((min(branch+horizon,part['until_frame'])-branch)*dt,6),
                 'target_speed_mps':part['target_speed_mps']}
                for part in schedule if part['until_frame']>branch and part['from_frame']<branch+horizon]
        actions[arm] = {'condition':{'ego_target_speed_schedule':plan},
                        'labels':{'future':future,'valid_mask':[value is not None for value in future],
                                  'events_s':{k:round((v-branch)*dt,6) if v is not None else None
                                              for k,v in event.items()},
                                  'center_pass_order':order,'minimum_box_clearance_m':minimum,
                                  'rollout_outcome':episode['summary']['task_outcome']},
                        'source':episode['source']}
    pairs = []
    for a,b in combinations(episodes,2):
        fa,fb = (episodes[key]['frames'] for key in (a,b))
        common = min(len(fa),len(fb))
        actual = next((i for i in range(branch+1,common) if different_controls(fa[i],fb[i],opts)),None)
        if actual is None or actions[a]['condition']==actions[b]['condition']:
            raise ValueError('Action pair does not realize distinct planned and applied controls')
        shared_prefix(episodes[a],episodes[b],actual-1,opts)
        end = min(branch+horizon,last_valid[a],last_valid[b])
        response = next((i for i in range(actual,end+1)
                         if dist(fa[i]['states'][1][:2],fb[i]['states'][1][:2])>=opts['response_displacement_m']),None)
        risk = first_or((raw_events[k][event] for k in (a,b) for event in ('ego_front','contact','overlap')),None)
        if actual>end:
            category = 'insufficient_treated_horizon'
        elif response is None:
            category = 'no_response_in_valid_horizon'
        else:
            category = 'before_risk' if risk is None or response<risk else 'at_or_after_risk'
        orders = [actions[k]['labels']['center_pass_order'] for k in (a,b)]
        pairs.append({'actions':[a,b],'response_class':category,
                      'first_distinct_control_s':round((actual-branch)*dt,6),
                      'first_npc_displacement_s':round((response-branch)*dt,6) if response is not None else None,
                      'first_risk_s':round((risk-branch)*dt,6) if risk is not None else None,
                      'comparable_future_end_s':round((end-branch)*dt,6),
                      'order_changed':None not in orders and orders[0]!=orders[1]})
    return {'id':source['lineage']+'/'+name,'lineage':source['lineage'],'split':source['split'],
            'npc_kind':cfg['scene']['actors'][1]['kind'],'branch_frame':branch,
            'inputs':{'state_channel':'simulator_state','history':history,
                      'ego_lane_lateral_bounds_m':geometry['ego_lane_lateral_bounds_m']},
            'actions':actions,'comparisons':pairs}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    args = parser.parse_args()
    if args.out.exists():
        parser.error('Use a new dataset directory')
    cfg_bytes = args.config.read_bytes()
    cfg = json.loads(cfg_bytes)
    if cfg['schema_version']!='response_pairs.v1' or min(cfg['history_s'],cfg['horizon_s'],cfg['sample_dt_s'])<=0:
        parser.error('Need a supported schema with positive sampling intervals')
    samples, seen, splits = [], set(), {}
    for source in cfg['sources']:
        lineage = source['lineage']
        if splits.setdefault(lineage,source['split'])!=source['split']:
            raise ValueError('Source lineage crosses data splits')
        root = checked_path(source['root'])
        for group in source['groups']:
            episodes = {}
            for arm in source['arms']:
                name = f'{group}_{arm}'
                folder = root/name/name if source['layout']=='nested' else root/name
                if folder in seen:
                    raise ValueError(f'An episode was reused: {folder.name}')
                seen.add(folder)
                episodes[arm] = read_episode(folder)
            sample = build_sample(source,group,episodes,cfg)
            samples.append(sample)
    args.out.mkdir(parents=True)
    data = ''.join(json.dumps(sample,ensure_ascii=False,allow_nan=False,separators=(',',':'))+'\n'
                   for sample in samples).encode()
    (args.out/'response_pairs.jsonl').write_bytes(data)
    counts = {'samples':len(samples),'branches':sum(len(sample['actions']) for sample in samples),
              'splits':dict(Counter(sample['split'] for sample in samples)),
              'npc_kinds':dict(Counter(sample['npc_kind'] for sample in samples)),
              'rollout_outcomes':dict(Counter(arm['labels']['rollout_outcome'] for sample in samples for arm in sample['actions'].values())),
              'comparisons':dict(Counter(pair['response_class'] for sample in samples for pair in sample['comparisons'])),
              'branches_with_masked_points':sum(not all(arm['labels']['valid_mask'])
                                                for sample in samples for arm in sample['actions'].values())}
    manifest = {'schema_version':cfg['schema_version'],'input_config_sha256':sha256(cfg_bytes).hexdigest(),
                'producer_sha256':sha256(Path(__file__).read_bytes()).hexdigest(),
                'sha256':sha256(data).hexdigest(),'source_splits':splits,'counts':counts,
                'timing':{key:cfg[key] for key in ('history_s','horizon_s','sample_dt_s')},
                'axes':['s_from_conflict_m','l_m','vs_mps','vl_mps','heading_rad'],
                'event_scope':'post_branch_until_first_contact_or_overlap_except_collision_events',
                'comparison_scope':'valid_shared_prediction_horizon',
                'history_scope':'causal_simulator_state','source_grouping':'lineage'}
    (args.out/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',
                                         encoding='utf-8',newline='\n')
    print(json.dumps(counts,ensure_ascii=False))


if __name__=='__main__':
    main()
