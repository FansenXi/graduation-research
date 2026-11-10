"""Check past-state phase forecasts against all recorded shared candidate decisions."""
from dataclasses import asdict
from pathlib import Path
import argparse
import collections
import csv
import hashlib
import json
import sys
import time

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'tools')]
from joint_prediction import Actor, Scene, Settings
from motion_phase import MotionHistory, PhaseSettings
from phase_prediction import choose
from verify_numbers import assert_payload


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    design_path = BATCH / 'configs/planning_probe.json'
    design = read(design_path)
    run = ROOT / design['run']
    audit_path = ROOT / design['audit']
    audit = read(audit_path)
    assert read(run / 'status.json')['stage'] == 'passed' and audit['checks']['status'] == 'passed'
    assert audit['run_id'] == run.name
    cfg = read(run / 'config.json')
    assert cfg['gpu_index'] == 4 and cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert sha(run / 'source/joint_prediction.py') == sha(BATCH / 'joint_prediction.py')
    protocol = cfg['baseline_protocol']
    values = dict(protocol['planning']['prediction'])
    values['gap_margins_s'] = tuple(values['gap_margins_s'])
    settings = Settings(**values)
    phase_path = BATCH / 'configs/motion_phase.json'
    phase_settings = PhaseSettings.from_config(read(phase_path))
    replay = read(BATCH / 'results/replay_v1/motion_phase_replay.json')
    assert sha(phase_path) == replay['configuration_sha256']['configs/motion_phase.json']
    for name in ['motion_phase.py', 'phase_prediction.py', 'joint_prediction.py']:
        assert sha(BATCH / name) == replay['source_sha256'][name]
    records = []
    episodes = []
    witnesses = {}
    wall = collections.defaultdict(list)
    for proof in audit['episodes']:
        folder = run / proof['episode_id']
        rows_path, plans_path = folder / 'steps.jsonl', folder / 'plans.jsonl'
        assert sha(rows_path) == proof['steps_sha256'] and sha(plans_path) == proof['plans_sha256']
        rows = [json.loads(v) for v in rows_path.read_text('utf-8').splitlines()]
        history = MotionHistory(phase_settings)
        next_step = 0
        count = 0
        with plans_path.open(encoding='utf-8') as stream:
            for line in stream:
                plan = json.loads(line)
                for row in rows[next_step:plan['step'] + 1]:
                    assert row['step'] == next_step and row['executed_snapshot'] is not None
                    actors = tuple(Actor(**a) for a in row['executed_snapshot']['actors'])
                    phase = history.observe(row['frame'], row['time_s'], actors)
                    next_step += 1
                anchor = rows[plan['step']]
                assert phase.frame == plan['frame'] == anchor['frame'] and phase.time_s == plan['time_s']
                scene = Scene(**{**plan['scene'], 'actors': tuple(Actor(**a) for a in plan['scene']['actors'])})
                assert_payload(asdict(scene)['actors'], anchor['executed_snapshot']['actors'])
                assert_payload({k: v for k, v in plan['scene'].items() if k != 'actors'}, protocol['planning']['road_geometry'])
                candidates = {k: tuple(v) for k, v in plan['candidates'].items()}
                expected = {k: (v,) * settings.horizon_steps for k, v in protocol['planning']['candidate_speeds_mps'].items()}
                assert candidates == expected
                choices = {}
                for mode in design['modes']:
                    started = time.perf_counter()
                    best, options = choose(scene, candidates, mode, settings, phase, phase_settings)
                    wall[mode].append(time.perf_counter() - started)
                    choices[mode] = {'selected': best['candidate'], 'target_speed_mps': candidates[best['candidate']][0],
                                     'costs': {v['candidate']: v['cost'] for v in options}}
                    if mode == plan['method']:
                        assert best['candidate'] == plan['selected']
                        assert_payload(choices[mode]['costs'], {v['candidate']: v['cost'] for v in plan['options']})
                        assert_payload(best['cost'], plan['selected_cost'])
                changed = choices['joint']['selected'] != choices['phase_joint']['selected']
                goal_changed = choices['cv']['selected'] != choices['goal_cv']['selected']
                record = {'episode_id': proof['episode_id'], 'kind': proof['crossing_kind'], 'seed': proof['seed'],
                          'executed_method': plan['method'], 'step': plan['step'], 'time_s': plan['time_s'],
                          'merger_phase': phase.phase('merger').label, 'crosser_phase': phase.phase('crosser').label,
                          'phase_changes_joint': changed, 'goal_changes_cv': goal_changed,
                          **{m + '_selected': c['selected'] for m, c in choices.items()},
                          **{m + '_target_mps': c['target_speed_mps'] for m, c in choices.items()}}
                records.append(record)
                key = (proof['crossing_kind'], plan['method'])
                if changed and key not in witnesses:
                    witnesses[key] = {'scene': asdict(scene), 'phases': [asdict(p) for p in phase.phases],
                                      'step': plan['step'], 'time_s': plan['time_s'], 'episode_id': proof['episode_id'], 'choices': choices}
                count += 1
        assert count == proof['planning_calls']
        episodes.append({'episode_id': proof['episode_id'], 'planning_states': count,
                         'steps_sha256': sha(rows_path), 'plans_sha256': sha(plans_path)})
        print(json.dumps({'episode': proof['episode_id'], 'states': count}), flush=True)
    groups = collections.defaultdict(list)
    for row in records:
        groups[(row['kind'], row['executed_method'])].append(row)
    summary = [dict(zip(['kind', 'executed_method'], key)) | {'states': len(values),
               'phase_changes_joint': sum(r['phase_changes_joint'] for r in values),
               'goal_changes_cv': sum(r['goal_changes_cv'] for r in values)} for key, values in sorted(groups.items())]
    args.out.mkdir(parents=True, exist_ok=True)
    csv_path = args.out / 'choices.csv'
    with csv_path.open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)
    result = {'checks': {'status': 'passed', 'episodes': len(episodes), 'planning_states': len(records),
                        'recorded_method_choices_and_all_candidate_costs_reproduced': len(records),
                        'past_state_history_and_shared_candidates': 'passed'},
              'scope': 'Offline same-state candidate decisions; physical outcomes retain their original executed method.',
              'episodes': episodes, 'summary': summary, 'first_changed_witnesses': list(witnesses.values()),
              'wall_mean_ms': {m: 1000 * sum(v) / len(v) for m, v in wall.items()},
              'choices_sha256': sha(csv_path), 'physical_audit_sha256': sha(audit_path),
              'configuration_sha256': {p.relative_to(BATCH).as_posix(): sha(p) for p in [design_path, phase_path]},
              'source_sha256': {p.relative_to(BATCH).as_posix(): sha(p) for p in [Path(__file__), BATCH / 'phase_prediction.py', BATCH / 'motion_phase.py', BATCH / 'joint_prediction.py']}}
    (args.out / 'phase_choice_probe.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result['checks']))


if __name__ == '__main__':
    main()
