"""Summarize candidate-library effects and independently repeated pilot trajectories."""
from pathlib import Path
import argparse
import csv
import hashlib
import json
import math
import statistics


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def audited_rows(run, audit_dir):
    handoff_path = audit_dir / 'handoff_audit.json'
    handoff = read(handoff_path)
    segments = read(audit_dir / 'segment_pairs.json')
    safety_path = audit_dir / 'safety_record_audit.json'
    safety = read(safety_path)
    for proof in [handoff, segments, safety]:
        assert proof['run_id'] == run.name and proof['checks']['status'] == 'passed'
    assert segments['handoff_audit_sha256'] == sha(handoff_path)
    assert handoff['safety_audit_sha256'] == sha(safety_path)
    assert read(run / 'status.json')['stage'] == 'passed'
    receipt = run.parents[1] / 'receipts' / run.name / 'raw_manifest.json'
    entries = read(receipt)
    manifest = {e['path']: e for e in entries}
    assert len(manifest) == len(entries)
    for name, entry in manifest.items():
        path = run / name
        assert path.is_file() and path.stat().st_size == entry['bytes'] and sha(path) == entry['sha256']
    summaries = {e['episode_id']: e for e in read(run / 'pilot_summary.json')['episodes']}
    safety_cases = {e['episode_id']: e for e in safety['cases']}
    deferrals = {e['episode_id']: e for e in segments['resumption_deferrals']}
    result = []
    for e in handoff['cases']:
        folder = run / e['episode_id']
        assert sha(folder / 'steps.jsonl') == safety_cases[e['episode_id']]['steps_sha256']
        assert read(folder / 'summary.json') == summaries[e['episode_id']]
        row = {k: e[k] for k in ['episode_id', 'family', 'seed', 'condition', 'method', 'initial_variant',
                                 'status', 'collision', 'ego_goal_time_s', 'other_goal_time_s', 'both_goal_time_s',
                                 'sum_goal_times_s', 'min_footprint_clearance_m', 'ego_waiting_s_before_goal',
                                 'other_waiting_s_before_goal', 'plan_count', 'planning_mean_ms']}
        row.update(maximum_resumption_deferral_s=deferrals[e['episode_id']]['maximum_resumption_deferral_duration_s'],
                   frames=e['frames'], steps_sha256=sha(folder / 'steps.jsonl'), plans_sha256=sha(folder / 'plans.jsonl'))
        result.append(row)
    assert len(result) == len(summaries)
    return result, segments, sha(receipt)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--audit-dir', type=Path, required=True)
    parser.add_argument('--pilot-run', type=Path, required=True)
    parser.add_argument('--pilot-audit-dir', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    assert args.run.resolve() != args.pilot_run.resolve()
    rows, segments, manifest_sha = audited_rows(args.run, args.audit_dir)
    pilot, _, pilot_manifest_sha = audited_rows(args.pilot_run, args.pilot_audit_dir)
    assert len(rows) == 24 and len(pilot) == 4 and len(segments['pairs']) == 12
    assert {e['family'] for e in rows} == {'vehicle_merge', 'pedestrian_cross', 'bicycle_cross'}
    assert {e['seed'] for e in rows} == {97, 103}
    totals = []
    for family in sorted({e['family'] for e in rows}):
        for library in ['constant', 'segments']:
            for method in ['cv', 'response']:
                values = [e for e in rows if e['family'] == family and e['initial_variant'] == library and e['method'] == method]
                assert len(values) == 2
                complete = [e for e in values if e['status'] == 'completed' and not e['collision']]
                calls = sum(e['plan_count'] for e in values)
                totals.append({'family': family, 'library': library, 'method': method, 'episodes': len(values),
                               'safe_completed': len(complete), 'collisions': sum(e['collision'] for e in values),
                               'both_goal_time_mean_s': statistics.mean(e['both_goal_time_s'] for e in complete) if complete else None,
                               'goal_time_sum_mean_s': statistics.mean(e['sum_goal_times_s'] for e in complete) if complete else None,
                               'minimum_clearance_m': min(e['min_footprint_clearance_m'] for e in values),
                               'maximum_resumption_deferral_s': max(e['maximum_resumption_deferral_s'] for e in values),
                               'call_weighted_planning_mean_ms': sum(e['plan_count'] * e['planning_mean_ms'] for e in values) / calls})
    lineage_path = Path(__file__).resolve().parents[1] / 'records/families24_lineage.json'
    lineage = read(lineage_path)
    for name, expected in lineage['method_and_loop_source_sha256'].items():
        assert sha(args.run / 'source' / name) == sha(args.pilot_run / 'source' / name) == expected
    repetitions = []
    identity = ['family', 'seed', 'condition', 'method', 'initial_variant']
    for old in pilot:
        candidates = [e for e in rows if all(e[k] == old[k] for k in identity)]
        assert len(candidates) == 1
        current = candidates[0]
        a = lines(args.pilot_run / old['episode_id'] / 'steps.jsonl')
        b = lines(args.run / current['episode_id'] / 'steps.jsonl')
        assert a and b
        errors = {role: [] for role in ['ego', 'other']}
        controls_equal = True
        for x, y in zip(a, b):
            assert x['time_s'] == y['time_s']
            for role in errors:
                errors[role].append(math.dist(x[role]['position_m'], y[role]['position_m']))
            controls_equal = controls_equal and x['ego_control'] == y['ego_control']
        repetitions.append({'episode_id': current['episode_id'], 'common_frames': min(len(a), len(b)),
                            'same_length': len(a) == len(b), 'same_status': old['status'] == current['status'],
                            'both_goal_time_delta_s': current['both_goal_time_s'] - old['both_goal_time_s'] if old['status'] == current['status'] == 'completed' else None,
                            'ego_controls_equal_over_common_frames': controls_equal,
                            'position_RMSE_m': {r: math.sqrt(statistics.mean(v * v for v in values)) for r, values in errors.items()},
                            'pilot_steps_sha256': old['steps_sha256'], 'repeat_steps_sha256': current['steps_sha256']})
    result = {'run_id': args.run.name,
              'checks': {'status': 'passed', 'episodes': len(rows), 'library_pairs': len(segments['pairs']),
                         'pilot_repetitions': len(repetitions), 'frozen_runtime_source_match': 'passed'},
              'episodes': rows, 'family_totals': totals, 'candidate_library_pairs': segments['pairs'],
              'pilot_repetitions': repetitions, 'source_lineage_sha256': sha(lineage_path),
              'raw_manifest_sha256': manifest_sha, 'pilot_raw_manifest_sha256': pilot_manifest_sha,
              'segment_audit_sha256': sha(args.audit_dir / 'segment_pairs.json'), 'analysis_script_sha256': sha(Path(__file__))}
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / 'families_comparison.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    with (args.out / 'episodes.csv').open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps(result['checks']))


if __name__ == '__main__':
    main()
