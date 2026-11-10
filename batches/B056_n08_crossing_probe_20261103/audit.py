"""Recheck the collected CARLA intervention matrix against its frozen inputs."""

import argparse
from collections import Counter
from itertools import combinations
import hashlib
import math
from pathlib import Path
import subprocess
import sys

from probe import BATCH, ROOT, make_case, pair, read, read_steps, write

EVALUATION = ROOT/'batches/B055_n08_evaluation_protocol_20261103'
sys.path.insert(0, str(EVALUATION/'tools'))
from evaluate import compact_row, event_horizon, match_prefix, readback, response_pair, speed


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def first_ego_response(a, b, start, end, thresholds):
    for i in range(start, end):
        first, second = a[i]['actors']['ego'], b[i]['actors']['ego']
        distance = math.dist(first['position_sl_m'], second['position_sl_m'])
        speed_difference = abs(speed(first)-speed(second))
        if distance >= thresholds['position_difference_m'] or speed_difference >= thresholds['speed_difference_mps']:
            return {'first_frame': i, 'position_difference_m': distance, 'speed_difference_mps': speed_difference}
    return None


def audit(run):
    summary = read(run/'pilot_summary.json')
    launcher = read(run/'config.json')
    dispatch = read(BATCH/'records/dispatch.json')
    protocol = launcher['baseline_protocol']
    assert read(run/'status.json')['stage'] == 'passed' and summary['status'] == 'passed'
    assert not read(run/'cleanup.log')['remaining']
    proof = read(run/'renderer_gpu_attribution.json')
    assert proof and all(p['gpu_uuid'] == dispatch['physical_gpu_uuid'] for p in proof)
    sources = read(run/'source_sha256.json')
    for name, checksum in sources.items():
        original = BATCH/name
        if name.startswith('trajectory_game/'):
            original = ROOT/'src'/name
        elif name == 'run_core.py':
            original = ROOT/'tools'/name
        elif name == 'configs/base.json':
            original = ROOT/protocol['source_config']
        blob = f'{dispatch["source_commit"]}:{original.relative_to(ROOT).as_posix()}'
        content = subprocess.check_output(['git', 'show', blob], cwd=ROOT)
        assert hashlib.sha256(content).hexdigest() == checksum == digest(run/'source'/name), name

    source = run/'source/configs/base.json'
    assert summary['base_config_sha256'] == digest(source)
    base = read(source)
    indexed = {case['name']: case for case in summary['cases']}
    assert len(indexed) == len(summary['cases']) == dispatch['expected_episodes']
    evaluation_path = EVALUATION/'configs/protocol_v1.json'
    evaluation = read(evaluation_path)
    pairs, response_evidence = [], []
    for seed_text, branch in protocol['intervention_frames_by_seed'].items():
        seed = int(seed_text)
        for policy in protocol['pedestrian_policies']:
            traces = {}
            compact = {}
            for intervention in protocol['speed_mps']:
                name, config = make_case(base, protocol, policy, seed, branch, intervention, 'carla')
                config['resources'].update({k: launcher[k] for k in ('server', 'gpu_index', 'gpu_uuid',
                                                                      'rpc_port', 'sensor_timeout_s')})
                episode = run/name/name
                assert read(episode.parent/'source/input_config.json') == config, name
                summary_path, steps = episode/'episode_summary.json', episode/'steps.jsonl'
                outcome = read(summary_path)
                assert not outcome['fault'] and indexed[name]['task_outcome'] == outcome['task_outcome'], name
                assert indexed[name]['contact_events'] == outcome['artifact_manifest']['contact_events'], name
                assert indexed[name]['steps_sha256'] == digest(steps), name
                trace = read_steps(steps)
                assert len(trace) == outcome['frame_count'] == indexed[name]['frames'], name
                traces[intervention] = trace
                compact[intervention] = {'summary': outcome, 'rows': [
                    compact_row(row, evaluation['prediction_witness_horizon_frames']) for row in trace]}
            for left, right in combinations(traces, 2):
                paired = dict(pair(traces[left], traces[right], branch, 'carla'), seed=seed, policy=policy,
                              interventions=[left, right])
                pairs.append(paired)
                a, b = compact[left], compact[right]
                command = paired['first_ego_command_difference_frame']
                prefix = match_prefix(a['rows'], b['rows'], command, evaluation['matching'])
                controls = [readback(case, command, evaluation['matching']['control']) for case in (a, b)]
                assert prefix['matches'] and all(c['confirmed'] for c in controls), (seed, policy, left, right)
                end, reason = event_horizon(a, b)
                ego = first_ego_response(a['rows'], b['rows'], command+1, end, evaluation['response'])
                assert ego is not None, (seed, policy, left, right)
                response = response_pair(a['rows'], b['rows'], command+1, end, evaluation['response'])
                response_evidence.append({'seed': seed, 'policy': policy, 'interventions': [left, right],
                                          'prefix': prefix, 'readback': controls, 'eligible_end_frame_exclusive': end,
                                          'eligible_end_reason': reason, 'ego': ego, 'pedestrian': response})
    assert pairs == summary['pairs']
    return dict(summary, source_commit=dispatch['source_commit'], source_files_verified=len(sources),
                outcomes=dict(Counter(c['task_outcome'] for c in summary['cases'])),
                response_protocol_sha256=digest(evaluation_path), response_evidence=response_evidence,
                responsive_pairs=sum(row['pedestrian']['observed'] for row in response_evidence))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    write(args.out, audit(args.run))


if __name__ == '__main__':
    main()
