"""Audit frozen model evidence and the physical comparison matrix."""
import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parent
sys.path.insert(0, str(BATCH.parents[1]/'src'))
from trajectory_game.scenario import clearance_m


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def vector_error(a, b):
    if isinstance(a, list):
        require(len(a) == len(b), 'control vector size mismatch')
        return max(vector_error(x, y) for x, y in zip(a, b))
    return abs(a-b)


def audit_case(case, directory, assets):
    name, kind = case['name'], case['policy']
    raw = directory/name
    summary = read(raw/'episode_summary.json')
    require(summary['fault'] is None, f'{name}: component fault')
    receipt = summary['artifact_manifest']['cleanup']
    require(not receipt['errors'] and receipt['world_ticks_requested'] == 0
            and set(receipt['owned_actor_ids']) == set(receipt['destroyed_actor_ids']), f'{name}: actor cleanup')
    source = read(directory/'pilot_summary.json')['source_manifest']
    require(sha(directory/'source/input_config.json') == source['config_sha256'], f'{name}: core input hash')
    for module, digest in source['runtime_source_sha256'].items():
        require(sha(directory/'source/trajectory_game'/module) == digest, f'{name}: module {module}')
    config = read(directory/'source/input_config.json')
    require(config['source_manifest']['case'] == case, f'{name}: frozen case mismatch')
    if kind in assets:
        model = config['scene']['actors'][1]['behavior']['policy_model']
        require(hashlib.sha256(model['asset_json'].encode()).hexdigest() == assets[kind]['sha256']
                == model['asset_sha256'], f'{name}: embedded model')
    motion = []
    decisions = Counter()
    events = Counter()
    prior_effect = 0
    rescored = 0
    modeled = 0
    forecast_error = 0.
    min_clearance = math.inf
    pending = []
    first_native = None
    first_enter = None
    lane_edge = config['scene']['public_geometry']['ego_lane_lateral_bounds_m'][1]
    with (raw/'steps.jsonl').open(encoding='utf-8') as stream:
        for frame, line in enumerate(stream):
            row = json.loads(line)
            world = row['world_frame']
            if first_native is None:
                first_native = world['native_frame']
            require(world['frame'] == frame and world['native_frame'] == first_native+frame
                    and world['time_ns'] == frame*config['clock']['physics_step_ns'], f'{name}: time sequence')
            for command in pending:
                key = command['actor_id']
                feedback = world['feedback'][key]
                require(feedback['applied_command_id'] == command['command_id'], f'{name}: command readback')
                values = feedback['control_readback']
                require(values.keys() == command['control_values'].keys()
                        and max(vector_error(value, values[field]) for field, value in command['control_values'].items()) <= 1e-5,
                        f'{name}: actual control')
                if key == 'ped_01':
                    forecast_error = max(forecast_error, abs(feedback['tracking_error']['speed_mps']))
            pending = row['issued_commands']
            require(not pending or len(pending) == 2, f'{name}: control batch')
            for command in pending:
                plan = row['plans'][command['actor_id']]
                require(command['issued_frame'] == frame and command['apply_frame'] == frame+1
                        and plan['plan_id'] == command['plan_id'] and plan['intent_id'] == command['intent_id'],
                        f'{name}: plan-to-control identity')
            for observation in row['per_actor_observations'].values():
                if observation is not None:
                    require(observation['observed_frame'] <= observation['available_frame'] <= frame
                            and all(s['observed_frame'] <= observation['observed_frame']
                                    and s['available_frame'] <= observation['available_frame']
                                    for s in observation['history']), f'{name}: causal observation')
            decision = row['decisions'].get('ped_01')
            if decision:
                decisions[decision['proposed_intent']['action']] += 1
                evidence = decision['policy_evidence']
                if evidence.get('asset_sha256'):
                    require(evidence['asset_sha256'] == assets[kind]['sha256'], f'{name}: model evidence hash')
                    modeled += 1
                if evidence.get('candidate_prior_cost'):
                    costs = evidence['candidate_prior_cost']
                    scores = decision['scores']
                    require(all(abs(s['prior_cost']-costs.get(s['candidate_id'], 0.)) < 1e-9 for s in scores)
                            and evidence['data_frame'] <= frame, f'{name}: prior cost evidence')
                    require(abs(sum(evidence['speed_probabilities'])-1.) <= 1e-6, f'{name}: prior distribution')
                    if 'candidate_fit_speed_mps' in evidence:
                        target = evidence['data_frame'] + 500_000_000 // config['clock']['physics_step_ns']
                        require(target == evidence['candidate_fit_end_frame'] > frame
                                and evidence['candidate_fit_speed_mps'].keys() == costs.keys(),
                                f'{name}: fitted target window')
                    if max(costs.values()) > 1e-12:
                        rescored += 1
                        neutral = min((s for s in scores if s['feasible']),
                                      key=lambda s: (s['total_cost']-s['prior_cost'], s['candidate_id']))
                        prior_effect += int(neutral['candidate_id'] != decision['selected_candidate_id'])
                if 'sampled_action' in evidence:
                    distribution = evidence['action_probabilities']
                    index = evidence['sampled_action']
                    require(len(evidence['features']) == 20 and abs(sum(distribution)-1) <= 1e-6
                            and all(mask or p == 0 for mask, p in zip(evidence['feasible_mask'], distribution))
                            and evidence['mapped_candidate_ids'][index] == decision['selected_candidate_id']
                            and sum(distribution[:index]) <= evidence['uniform'] < sum(distribution[:index+1]),
                            f'{name}: PPO action sample')
            actors = world['actors']
            motion.append({key: (actor['position_sl_m'], actor['velocity_sl_m']) for key, actor in actors.items()})
            if first_enter is None and motion[-1]['ped_01'][0][1] <= lane_edge:
                first_enter = frame
            min_clearance = min(min_clearance, clearance_m(*(actor['box_vertices_sl_m'] for actor in actors.values())))
            events.update(event['event_kind'] for event in world['contact_events'])
    require(not pending and len(motion) == summary['frame_count']
            and sha(raw/'steps.jsonl') == summary['artifact_manifest']['steps_sha256'], f'{name}: trace integrity')
    require(kind not in assets or modeled > 0, f'{name}: model never queried')
    return dict(case, outcome=summary['task_outcome'], frames=len(motion), contact_events=dict(events),
                min_clearance_m=min_clearance, first_lane_entry_frame=first_enter,
                goal_events={key: value['goal_events'] for key, value in summary['participants'].items()},
                decision_actions=dict(decisions), model_queries=modeled, prior_nonzero_decisions=rescored,
                prior_changes_local_argmin=prior_effect, max_walker_speed_error_mps=forecast_error,
                motion=motion)


def audit_suite(suite, directory):
    protocol = read(BATCH/'configs'/f'{suite}.json')
    assets = read(BATCH/'configs/models.json')
    gpu_uuid = read(BATCH/'batch.json')['physical_gpu_uuid']
    proof = read(directory/'renderer_gpu_attribution.json')
    require(proof and all(x['gpu_uuid'] == gpu_uuid for x in proof), f'{suite}: GPU attribution')
    require(read(directory/'status.json')['stage'] == 'passed'
            and not read(directory/'cleanup.log')['remaining'], f'{suite}: launcher cleanup')
    for file, digest in read(directory/'source_sha256.json').items():
        require(sha(directory/'source'/file) == digest, f'{suite}: frozen {file}')
    actual = read(directory/'pilot_summary.json')['cases']
    require([item['name'] for item in actual] == [c['name'] for c in protocol['cases']], f'{suite}: case matrix')
    records = [audit_case(c, directory/'core'/c['name'], assets) for c in protocol['cases']]
    pairs = []
    split = 40 if suite == 'primary' else 65
    for hold, intervention in zip(records[::2], records[1::2]):
        frames = list(zip(hold['motion'], intervention['motion']))
        require(len(frames) > split, f'{suite}: paired prefix missing')
        prefix = max(math.dist(a[key][0], b[key][0]) for a, b in frames[:split+1] for key in a)
        require(prefix <= .01, f'{suite}: paired prefix differs for {hold["policy"]}')
        divergence = next((i for i, (a, b) in enumerate(frames)
                           if math.dist(a['ped_01'][0], b['ped_01'][0]) > .02), None)
        pairs.append({'policy': hold['policy'], 'prefix_max_m': prefix,
                      'first_pedestrian_divergence_over_2cm_frame': divergence})
    return {'cases': [{k: v for k, v in r.items() if k != 'motion'} for r in records],
            'paired_response': pairs, 'outcomes': dict(Counter(r['outcome'] for r in records))}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--primary', type=Path)
    parser.add_argument('--holdout', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--batch', type=Path, default=BATCH)
    args = parser.parse_args()
    BATCH = args.batch.resolve()
    if not (args.primary or args.holdout):
        parser.error('provide a completed run')
    results = {'status': 'passed'}
    for phase in ('primary', 'holdout'):
        directory = getattr(args, phase)
        if directory:
            results[phase] = audit_suite(phase, directory)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(results, indent=2)+'\n', encoding='utf-8')
    print(json.dumps({phase: result['outcomes'] for phase, result in results.items() if phase != 'status'}))
