"""Replay the frozen B034 policy and exercise the proposed activation boundary."""
import argparse
from collections import Counter
from copy import deepcopy
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
LEGACY = ROOT / 'batches' / 'B034_independent_response_20261031'
RAW = LEGACY / 'records' / 'raw' / 'independent_NPC_response6_v2'
sys.path[:0] = [str(ROOT / 'src'), str(LEGACY)]

from npc_policies.idm import IDMParameters, SpeedReference, acceleration, ballistic
from npc_policies.mobil import MOBILPolicy, Vehicle, assess
from trajectory_game.contracts import BehaviorIntent, ClockSpec, DelaySpec
from trajectory_game.randomness import KeyedRandom
from trajectory_game.scheduler import IntentScheduler


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def sha256(path):
    with path.open('rb') as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
        return digest.hexdigest()


def compare(actual, expected, context):
    if isinstance(actual, dict):
        assert actual.keys() == expected.keys(), context
        return max((compare(value, expected[key], (*context, key)) for key, value in actual.items()), default=0.)
    if isinstance(actual, list):
        assert len(actual) == len(expected), context
        return max((compare(a, b, context) for a, b in zip(actual, expected)), default=0.)
    if type(actual) is float and type(expected) in (float, int):
        assert math.isclose(actual, expected, rel_tol=1e-12, abs_tol=1e-12), (context, actual, expected)
        return abs(actual-expected)
    assert actual == expected, (context, actual, expected)
    return 0.


def replay_cases(protocol, raw):
    results = []
    for case in sorted(raw.glob('vehicle_merge_*')):
        variant = next(v for v in protocol['initial_variants'] if f"_v{v['id']}_" in case.name)
        config = deepcopy(protocol['npc_policy'])
        style = protocol['npc_styles'][0]
        config['idm'].update(style['idm'])
        config['politeness'] = style['politeness']
        config['decision_start_s'] = variant['npc_parameter_overrides']['decision_start_s']
        config['goal_s_m'] = protocol['other_goal_s_m']
        policy = MOBILPolicy(config, dt_s=.05)
        trace = case / 'steps.jsonl'
        count = 0
        modes = Counter()
        committed_step = None
        max_delta = 0.
        with trace.open(encoding='utf-8') as stream:
            for line in stream:
                row = json.loads(line)
                expected = row.get('npc_decision') or {}
                if expected.get('policy_family') != 'independent_IDM_MOBIL':
                    continue
                obs = expected['observation']
                own = Vehicle(**obs['own'])
                neighbors = [Vehicle(**other) for other in obs['neighbors']]
                step = row['step']
                assert obs['time_s'] == step * .05, (case.name, step, 'clock')
                max_delta = max(max_delta, compare(assess(own, neighbors, config), expected['assessment'],
                                                   (case.name, step, 'assessment')))
                actual = policy.decide(obs['time_s'], own, neighbors)
                for key, value in actual.items():
                    max_delta = max(max_delta, compare(value, expected[key], (case.name, step, key)))
                modes[actual['mode']] += 1
                if actual['committed'] and committed_step is None:
                    committed_step = step
                count += 1
        assert count
        results.append({
            'case': case.name,
            'source': trace.relative_to(ROOT).as_posix(),
            'sha256': sha256(trace),
            'matched_frames': count,
            'first_commit_step': committed_step,
            'mode_counts': dict(modes),
            'max_absolute_numeric_difference': max_delta,
        })
    assert len(results) == protocol['expected_episodes'], len(results)
    return results


def activation_fixture(config):
    own = Vehicle('npc', 14.4, -3.5, 1.0, 2.4, 1.1)
    stationary = Vehicle('ego', 8.5, 0., 0., 2.4, 1.1)
    moving = Vehicle('ego', 8.5, 0., 1.5, 2.4, 1.1)
    blocked = Vehicle('ego', 10., 0., 0., 2.4, 1.1)
    approval = assess(own, [stationary], config)
    reject_speed = assess(own, [moving], config)
    reject_overlap = assess(own, [blocked], config)
    assert approval['safe'] and approval['incentive_satisfied']
    assert reject_speed['incentive_satisfied'] and not reject_speed['safe']
    assert reject_speed['target_follower_after_acceleration_mps2'] < -config['safe_braking_mps2']
    assert reject_overlap['target_follower_gap_m'] < 0 and not reject_overlap['safe']

    scheduler = IntentScheduler(ClockSpec())
    idle = BehaviorIntent('npc', 'npc/0', 0, 'WAIT', 'npc_goal', 0., 0)
    merge = BehaviorIntent('npc', 'npc/1', 1, 'MERGE', 'npc_goal', 3., 120)
    scheduler.reset(idle, DelaySpec(frames=2), KeyedRandom(97))
    scheduler.submit(merge, 120)
    assert scheduler.advance(121).intent.action == 'WAIT'
    active = scheduler.advance(122)
    assert active.intent.action == 'MERGE' and active.activated_frame == 122
    assert not reject_speed['safe']
    return {
        'proposed_frame': merge.proposed_frame,
        'eligible_frame': 122,
        'activated_frame': active.activated_frame,
        'preceding_frame_action': 'WAIT',
        'own': asdict(own),
        'at_proposal': {'neighbor': asdict(stationary), 'assessment': approval},
        'at_activation': {'neighbor': asdict(moving), 'assessment': reject_speed},
        'blocked_gap': {'neighbor': asdict(blocked), 'assessment': reject_overlap},
        'interpretation': 'The shared delay can activate a valid earlier proposal after the measured gap has become unsafe. A new motion-side safety check is required before steering.',
    }


def speed_fixture(config):
    idm = IDMParameters(**config['idm'])
    free = acceleration(0., idm)
    assert free == idm.acceleration_mps2
    assert acceleration(2., idm, 2., 0.) < acceleration(2., idm, 8., 0.)
    assert ballistic(0., 1., -3., 1.) == (1. / 6., 0.)
    reference = SpeedReference(idm.desired_speed_mps,
                               config['reference_maximum_braking_mps2'],
                               config['reference_braking_preview_s'])
    target, state = reference.advance(2., -2., .05)
    assert target == 1.0 and state['reference_before_mps'] == 2.0
    return {'free_start_acceleration_mps2': free, 'stop_without_reverse': True,
            'braking_reference_target_mps': target, 'requested_speed_is_reference': True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--raw', type=Path, default=RAW)
    args = parser.parse_args()
    protocol_path = LEGACY / 'configs' / 'response6.json'
    protocol = load(protocol_path)
    cases = replay_cases(protocol, args.raw)
    result = {
        'status': 'passed',
        'source_config': protocol_path.relative_to(ROOT).as_posix(),
        'source_sha256': {
            name: sha256(LEGACY / name)
            for name in ('configs/response6.json', 'npc_policies/idm.py', 'npc_policies/mobil.py')
        },
        'cases': cases,
        'matched_frames': sum(case['matched_frames'] for case in cases),
        'speed_fixture': speed_fixture(protocol['npc_policy']),
        'activation_fixture': activation_fixture(protocol['npc_policy']),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps({'status': result['status'], 'cases': len(cases),
                      'matched_frames': result['matched_frames']}, ensure_ascii=False))


if __name__ == '__main__':
    main()
