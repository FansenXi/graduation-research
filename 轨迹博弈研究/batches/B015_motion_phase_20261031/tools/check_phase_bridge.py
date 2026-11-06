"""Reconstruct frozen physical decisions through the history-aware planner bridge."""
from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace
import hashlib
import json
import sys

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path[:0] = [str(BATCH), str(ROOT / 'src'), str(ROOT / 'tools')]
from joint_prediction import Actor, Scene
from motion_phase import MotionHistory, PhaseSettings
from phase_prediction import choose
from planning_bridge import Controller, encode, validate_planning_protocol
from verify_numbers import assert_payload


def read(path):
    return json.loads(path.read_text('utf-8'))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    run = ROOT / 'batches/B009_joint_20261031/records/raw/joint_planning_comparison12_v1'
    audit_path = ROOT / 'batches/B009_joint_20261031/results/planning_comparison12/closed_loop_audit.json'
    audit = read(audit_path)
    assert audit['checks']['status'] == 'passed'
    protocol_path = BATCH / 'configs/pilot6.json'
    protocol = read(protocol_path)
    validate_planning_protocol(protocol, .05)
    lineage = read(BATCH / 'records/physical_source_lineage.json')
    for name, digest in lineage['unchanged_runtime_files'].items():
        assert sha(run / 'source' / name) == sha(BATCH / name) == digest
    frames = plans = new_plans = 0
    cases = []
    for episode in audit['episodes']:
        folder = run / episode['episode_id']
        assert sha(folder / 'steps.jsonl') == episode['steps_sha256']
        assert sha(folder / 'plans.jsonl') == episode['plans_sha256']
        controller = Controller(protocol['planning'], episode['method'], .05, 2., 3.)
        original = iter((folder / 'plans.jsonl').open(encoding='utf-8'))
        case_plans = 0
        for line in (folder / 'steps.jsonl').open(encoding='utf-8'):
            row = json.loads(line)
            if row['ego_exit_time_s'] is not None:
                break
            snapshot = SimpleNamespace(time_s=row['time_s'], actors=tuple(Actor(**a) for a in row['executed_snapshot']['actors']))
            target, plan, phase = controller.advance(snapshot, row['step'], row['frame'])
            assert target == row['ego_target_speed_mps'] and phase == row['planning_phase']
            assert controller.plan_step == row['planner_plan_step'] and controller.plan_frame == row['planner_plan_frame']
            frames += 1
            if plan is None:
                continue
            saved = json.loads(next(original))
            actual = {k: v for k, v in plan.items() if k not in ['wall_duration_s', 'motion_phase']}
            assert_payload(encode(actual), {k: v for k, v in saved.items() if k != 'wall_duration_s'})
            phase_record = plan['motion_phase']
            assert phase_record['frame'] == row['frame'] and phase_record['time_s'] == row['time_s']
            assert_payload(phase_record['actors'], row['executed_snapshot']['actors'])
            case_plans += 1
        assert next(original, None) is None and case_plans == episode['planning_calls']
        plans += case_plans
        cases.append({'episode_id': episode['episode_id'], 'plans': case_plans})
        print(json.dumps(cases[-1]), flush=True)
    # Integrate both added modes through every physical frame of one recorded scene.
    folder = run / audit['episodes'][0]['episode_id']
    for mode in ['goal_cv', 'phase_joint']:
        controller = Controller(protocol['planning'], mode, .05, 2., 3.)
        history = MotionHistory(PhaseSettings.from_config(protocol['planning']['motion_phase']))
        for line in (folder / 'steps.jsonl').open(encoding='utf-8'):
            row = json.loads(line)
            if row['ego_exit_time_s'] is not None:
                break
            actors = tuple(Actor(**a) for a in row['executed_snapshot']['actors'])
            observed_phase = history.observe(row['frame'], row['time_s'], actors)
            target, plan, _ = controller.advance(SimpleNamespace(time_s=row['time_s'], actors=actors), row['step'], row['frame'])
            if plan is not None:
                scene = Scene(actors, **protocol['planning']['road_geometry'])
                selected, options = choose(scene, controller.candidates, mode, controller.settings, observed_phase, controller.phase_settings)
                assert selected['candidate'] == plan['selected']
                assert_payload(encode(options), encode(plan['options']))
                assert plan['selected'] in controller.candidates
                assert target == controller.candidates[plan['selected']][0]
                assert_payload(plan['motion_phase']['actors'], [asdict(a) for a in actors])
                assert set(plan['motion_phase']) == {'frame', 'time_s', 'actors', 'phases'}
                new_plans += 1
    rejected = 0
    for bad in ['unknown', '', None]:
        try:
            Controller(protocol['planning'], bad, .05, 2., 3.)
        except ValueError:
            rejected += 1
        else:
            raise AssertionError('Invalid prediction mode accepted')
    controller = Controller(protocol['planning'], 'phase_joint', .05, 2., 3.)
    actors = tuple(Actor(**a) for a in json.loads((folder / 'steps.jsonl').read_text('utf-8').splitlines()[0])['executed_snapshot']['actors'])
    controller.advance(SimpleNamespace(time_s=0., actors=actors), 0, 10)
    for step, frame, time_s in [(0, 10, 0.), (2, 12, .1), (1, 12, .05), (1, 11, .1)]:
        try:
            controller.advance(SimpleNamespace(time_s=time_s, actors=actors), step, frame)
        except ValueError:
            rejected += 1
        else:
            raise AssertionError('Invalid physical clock accepted')
    result = {'status': 'passed', 'original_episode_reconstructions': len(cases), 'physical_frames': frames,
              'original_full_plans_reconstructed': plans, 'new_mode_bridge_plans': new_plans,
              'invalid_mode_and_clock_rejections': rejected, 'unchanged_runtime_files': len(lineage['unchanged_runtime_files']),
              'cases': cases, 'physical_audit_sha256': sha(audit_path), 'protocol_sha256': sha(protocol_path),
              'source_sha256': {p.relative_to(BATCH).as_posix(): sha(p) for p in [Path(__file__), BATCH / 'planning_bridge.py', BATCH / 'motion_phase.py', BATCH / 'phase_prediction.py']}}
    (BATCH / 'records/phase_bridge_checks.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k not in ['cases', 'source_sha256']}))


if __name__ == '__main__':
    main()
