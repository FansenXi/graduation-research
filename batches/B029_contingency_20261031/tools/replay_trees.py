"""Evaluate branching decisions on the complete frozen common-handoff state corpus."""
import argparse
from collections import Counter
import csv
import datetime
import hashlib
import json
import math
import os
import re
from pathlib import Path
import statistics
import sys
import time

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
sys.path.insert(0, str(BATCH))
from contingency import choose
from planning import Scene


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--protocol', type=Path, required=True); parser.add_argument('--tag', required=True)
    parser.add_argument('--source-commit', required=True)
    args = parser.parse_args()
    if not re.fullmatch('[0-9a-f]{7,40}', args.source_commit):
        raise ValueError('Resolve the source commit to a hexadecimal Git revision before running')
    if not args.tag.replace('_', '').isalnum() or len(args.tag) > 60:
        raise ValueError('Short unique local analysis tag required')
    output = BATCH/'work'/args.tag; results = BATCH/'results'/args.tag
    assert not output.exists() and not results.exists()
    p = read(args.protocol); audit_path = ROOT/p['audit']; assert sha(audit_path) == p['audit_sha256']
    audit = read(audit_path); assert audit['status'] == 'passed'; run = ROOT/p['source_run']
    assert read(run/'status.json')['stage'] == 'passed' and sum(e['plans'] for e in audit['episodes']) == p['expected_input_plans']
    lineage = read(BATCH/'records/lineage.json')
    for name, value in lineage['byte_identical_sources'].items():
        assert sha(BATCH/name) == sha(run/'source'/name) == value
    output.mkdir(); results.mkdir(); queries = output/'query_results.jsonl'
    counts = Counter(); cells = {}; selected_examples = []; latencies = []; gain_witness = None; inputs = {}
    started = time.time(); source = {path.relative_to(BATCH).as_posix(): sha(path) for path in sorted(BATCH.rglob('*.py')) if 'work' not in path.parts}
    def progress(episode, step):
        receipt = {'stage': 'running', 'pid': os.getpid(), 'episode': episode, 'step': step, 'queries': counts['queries'], 'elapsed_s': time.time()-started}
        (output/'progress.json').write_text(json.dumps(receipt, indent=2)+'\n', 'utf-8')
    with queries.open('w', encoding='utf-8') as file:
        for case in audit['episodes']:
            folder = run/case['episode_id']; plan_path = folder/'plans.jsonl'; initial_path = folder/'initial_state.json'
            assert sha(plan_path) == case['plans_sha256']; inputs[case['episode_id']] = {'plans_sha256': sha(plan_path), 'initial_sha256': sha(initial_path)}
            initial = read(initial_path); cfg = initial['protocol']['planning']
            assert cfg['dt_s'] == p['dt_s'] and cfg['horizon_steps'] == p['horizon_steps']
            plans = [json.loads(line) for line in plan_path.read_text('utf-8').splitlines()]
            for plan in plans:
                scene = Scene(**plan['scene']); proposal = plan['model_proposal_speed_mps']
                for tau in p['branch_time_s']:
                    before = time.perf_counter(); value = choose(scene, cfg, proposal, tau, p['observation_position_resolution_m'])
                    duration = (time.perf_counter()-before)*1000.; latencies.append(duration)
                    if case['method'] == 'response':
                        assert value['constant_target_response']['selected'] == plan['selected']
                        old = next(o['cost']['total'] for o in plan['options'] if o['candidate']['name'] == plan['selected'])
                        assert math.isclose(value['constant_target_response']['cost']['total'], old, abs_tol=1e-8)
                        counts['frozen_response_selections_reconstructed'] += 1
                    counts['queries'] += 1; counts['objective_equivalences'] += value['checks']['original_objective_equivalences']
                    counts['common_prefix_checks'] += value['checks']['common_prefixes']; counts['policy_assignments'] += value['checks']['enumerated_policy_assignments']
                    cell = cells.setdefault((case['episode_id'], tau), {'queries': 0, 'changed_root': 0, 'changed_from_flat': 0, 'oracle_gap_queries': 0,
                                                                          'predicted_cost_gains': [], 'latencies': [], 'group_counts': Counter()})
                    segment = value['solutions']['segmented_openloop']; tree = value['solutions']['observed_cluster_tree']; ideal = value['solutions']['ideal_information_tree']
                    changed = abs(tree['root_target_speed_mps']-segment['root_target_speed_mps']) > 1e-6
                    flat_change = abs(tree['root_target_speed_mps']-value['constant_target_response']['target_speed_mps']) > 1e-6
                    gain = segment['cost']['total']-tree['cost']['total']; optimism = tree['cost']['total']-ideal['cost']['total']
                    cell['queries'] += 1; cell['changed_root'] += changed; cell['changed_from_flat'] += flat_change
                    cell['oracle_gap_queries'] += optimism > 1e-8; cell['predicted_cost_gains'].append(gain); cell['latencies'].append(duration)
                    cell['group_counts'][len(tree['observation_groups'])] += 1
                    record = {'episode_id': case['episode_id'], 'step': plan['step'], 'time_s': plan['step']*.05,
                              'branch_time_s': tau, 'scene': plan['scene'], 'proposal_mps': proposal, 'CPU_latency_ms': duration, **value}
                    file.write(json.dumps(record, allow_nan=False)+'\n')
                    if plan['step'] == 140:
                        selected_examples.append(record)
                    if gain_witness is None and changed and gain > .01:
                        gain_witness = record
                if time.time()-started > 300:
                    raise TimeoutError('Registered five-minute local CPU replay budget exceeded')
                if counts['queries'] % 100 == 0:
                    progress(case['episode_id'], plan['step'])
    expected = p['expected_input_plans']*len(p['branch_time_s']); assert counts['queries'] == expected
    table = []
    for (episode, tau), cell in cells.items():
        table.append({'episode_id': episode, 'branch_time_s': tau, 'queries': cell['queries'],
                      'changed_root_vs_segmented': cell['changed_root'], 'changed_root_vs_constant': cell['changed_from_flat'],
                      'ideal_information_optimism_queries': cell['oracle_gap_queries'],
                      'mean_predicted_cost_gain': statistics.mean(cell['predicted_cost_gains']),
                      'mean_CPU_ms': statistics.mean(cell['latencies']), 'observation_group_counts': dict(cell['group_counts'])})
    aggregates = []
    for tau in p['branch_time_s']:
        rows = [x for x in table if x['branch_time_s'] == tau]
        aggregates.append({'branch_time_s': tau, 'queries': sum(x['queries'] for x in rows),
                           'changed_root_vs_segmented': sum(x['changed_root_vs_segmented'] for x in rows),
                           'changed_root_vs_constant': sum(x['changed_root_vs_constant'] for x in rows),
                           'ideal_information_optimism_queries': sum(x['ideal_information_optimism_queries'] for x in rows),
                           'episode_macro_predicted_cost_gain': statistics.mean(x['mean_predicted_cost_gain'] for x in rows),
                           'episode_macro_CPU_ms': statistics.mean(x['mean_CPU_ms'] for x in rows)})
    result = {'status': 'passed', 'protocol_sha256': sha(args.protocol), 'audit_sha256': sha(audit_path), 'source_commit': args.source_commit,
              'execution': 'Local CPU replay; inputs are frozen public scene and model proposal.', 'python': sys.version,
              'started_at': datetime.datetime.fromtimestamp(started, datetime.timezone.utc).isoformat(), 'elapsed_s': time.time()-started,
              'counts': dict(counts), 'cells': table, 'by_branch_time': aggregates,
              'CPU_mean_ms': statistics.mean(latencies), 'CPU_max_ms': max(latencies), 'input_files': inputs, 'source_files': source,
              'detailed_queries': str(queries.resolve()), 'detailed_queries_sha256': sha(queries),
              'handoff_examples': selected_examples, 'first_root_change_witness': gain_witness,
              'interpretation': 'Costs and branch information are model predictions. Actual closed-loop safety and task times are the next experiment.'}
    (results/'tree_replay.json').write_text(json.dumps(result, indent=2, allow_nan=False)+'\n', 'utf-8')
    with (results/'branch_time_summary.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, fieldnames=list(aggregates[0])); writer.writeheader(); writer.writerows(aggregates)
    (output/'progress.json').write_text(json.dumps({'stage': 'passed', 'counts': dict(counts), 'result': str(results/'tree_replay.json')}, indent=2)+'\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'counts': dict(counts), 'by_branch_time': aggregates, 'CPU_mean_ms': result['CPU_mean_ms'], 'elapsed_s': result['elapsed_s']}))


if __name__ == '__main__':
    main()
