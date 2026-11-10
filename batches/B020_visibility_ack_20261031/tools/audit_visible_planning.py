"""Rebuild visibility-gated closed-loop decisions from frozen physical records."""
from dataclasses import asdict
from pathlib import Path
import argparse
import hashlib
import itertools
import json
import math
import statistics
import sys

import numpy as np
from PIL import Image

BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]
sys.path.insert(0, str(ROOT / 'tools'))
from verify_numbers import assert_payload


def read(path):
    return json.loads(path.read_text('utf-8'))


def lines(path):
    return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_plan(expected, recorded):
    assert math.isfinite(recorded['wall_duration_s']) and recorded['wall_duration_s'] >= 0
    # Runtime depends on CPU scheduling; every decision field must reproduce.
    assert_payload({k: v for k, v in expected.items() if k != 'wall_duration_s'},
                   {k: v for k, v in recorded.items() if k != 'wall_duration_s'})


def check_delivery(receipt, identifiers):
    assert receipt['status'] == 'passed' and receipt['requested_world_tick'] is False and not receipt['errors']
    assert math.isfinite(receipt['wall_duration_s']) and receipt['wall_duration_s'] >= 0
    assert len(receipt['requests']) == len(receipt['responses']) == len(identifiers)
    assert {v['role']: v['actor_id'] for v in receipt['requests']} == identifiers
    assert {v['role']: v['requested_actor_id'] for v in receipt['responses']} == identifiers
    assert all(v['actor_id'] == v['requested_actor_id'] and not v['error'] for v in receipt['responses'])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--run', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    run = args.run.resolve()
    cfg = read(run / 'config.json')
    p = cfg['baseline_protocol']
    dt = cfg['simulation_dt_s']
    assert read(run / 'status.json')['stage'] == 'passed' and p['mode'] == 'planning'
    assert cfg['gpu_index'] == 4 and cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert not read(run / 'runtime_versions.json')['model_inference']
    attribution = read(run / 'renderer_gpu_attribution.json')
    assert attribution and all(v['gpu_uuid'] == cfg['gpu_uuid'] for v in attribution)
    source_hashes = read(run / 'source_sha256.json')
    for name, digest in source_hashes.items():
        assert sha(run / 'source' / name) == digest
    sys.path.insert(0, str(run / 'source'))
    from closed_loop import validate, geometry
    from goals import GoalSpec, Checkpoint
    from observer import measure_visible, project_actor, mounted_position, observed_actor
    from pair_model import Controller, encode
    from trajectory_game.actor_lifecycle import contact_covers
    from trajectory_game.response_rules import Participant, Observation as NPCObservation
    from trajectory_game.response_rules import parameters, vehicle_control, target_heading_deg
    from visibility import VisibleTrack, visible_pixels
    validate(p, dt)
    audit_design_path = BATCH / 'configs/audit.json'
    tolerances = read(audit_design_path)
    pilot = read(run / 'pilot_summary.json')
    assert pilot['expected'] == pilot['completed'] == len(pilot['episodes']) == p['expected_episodes']
    assert len({s['episode_id'] for s in pilot['episodes']}) == len(pilot['episodes'])
    expected_axes = set(itertools.product(p['cases'], p['seeds'], p['crossing_kinds'], p['methods']))
    assert {(s['case'], s['seed'], s['crossing_kind'], s['method']) for s in pilot['episodes']} == expected_axes
    results = []
    grouped_prefixes = {}
    max_mount_error = 0.
    for summary in pilot['episodes']:
        folder = run / summary['episode_id']
        assert summary == read(folder / 'summary.json')
        initial = read(folder / 'initial_state.json')
        assert initial['protocol'] == p and initial['method'] == summary['method']
        for key in ['seed', 'case', 'crossing_kind']:
            assert initial[key] == summary[key]
        rows = lines(folder / 'steps.jsonl')
        recorded_plans = lines(folder / 'plans.jsonl')
        plan_by_step = {v['step']: v for v in recorded_plans}
        assert len(plan_by_step) == len(recorded_plans) == summary['planning_calls']
        kind, case = summary['crossing_kind'], summary['case']
        family = 'pedestrian_cross' if kind == 'pedestrian' else 'bicycle_cross'
        private = parameters(family, summary['seed'])
        private.update(decision_start_s=p['npc_decision_start_by_kind'][kind],
                       crossing_half_width_m=-p['crosser_goal_y_m'])
        assert private == initial['npc_parameters'] == summary['npc_parameters']
        npc = Participant(family, 'responsive', p['crosser_s_m'], private)
        controller = Controller(p['planning'], summary['method'], dt, p['prefix_duration_s'],
                                p['prefix_target_speed_mps'], p['cold_start_target_speed_mps'])
        track = VisibleTrack(p['minimum_visible_pixels'], p['maximum_track_age_s'])
        goal = Checkpoint(GoalSpec(p['ego_goal_mode'], p['ego_goal_s_m'], p['ego_exit_s_m'],
                                   p['post_completion_sim_s']))
        origin, yaw = initial['route_start'], initial['road_yaw_deg']
        angle = math.radians(yaw)
        right = (-math.sin(angle), math.cos(angle))
        other_goal = None
        calls = 0
        plans_checked = set()
        changes = []
        previous_visible = None
        hidden_moving = 0
        phases = {}
        observed_position_errors = []
        hidden_position_errors = []
        maximum_age = 0.
        first_overlap = None
        clearance_values = []
        overlap_values = []
        known_ids = {r: s['id'] for r, s in initial['actors'].items()}
        for i, row in enumerate(rows):
            assert row['step'] == i and math.isclose(row['time_s'], i * dt, abs_tol=1e-8)
            if i:
                assert row['frame'] == rows[i - 1]['frame'] + 1
            assert row['world_snapshot_frame'] == row['frame']
            assert set(row['collisions']) == {'ego', 'crosser'}
            for role, events in row['collisions'].items():
                assert all(rows[0]['frame'] <= e['frame'] <= row['frame'] for e in events)
                if i:
                    old_events = rows[i - 1]['collisions'][role]
                    assert events[:len(old_events)] == old_events
            present = case == 'static' or case == 'blink' and p['blink_start_s'] <= row['time_s'] < p['blink_end_s']
            assert row['occluder_present'] == present
            expected_roles = {'ego', 'crosser', 'occluder'} if present else {'ego', 'crosser'}
            assert set(row['actor_availability']) == expected_roles
            missing = [r for r, value in row['actor_availability'].items() if value['status'] != 'live']
            assert row['missing_actor_roles'] == missing and set(row['actors']) == expected_roles - set(missing)
            if present and 'occluder' not in known_ids:
                known_ids['occluder'] = row['actor_availability']['occluder']['actor_id']
                assert i == round(p['blink_start_s'] / dt)
            for role, value in row['actor_availability'].items():
                assert value['actor_id'] == known_ids[role]
                assert value['snapshot_present'] == (value['actor_id'] in row['present_actor_ids'])
                if role in row['actors']:
                    assert row['actors'][role]['id'] == known_ids[role] and value['proxy_alive'] and value['snapshot_present']
            metadata = row['sensor_metadata']
            assert metadata['rgb']['frame'] == metadata['instance']['frame'] == row['frame']
            assert_payload(metadata['rgb'], metadata['instance'], absolute=1e-6)
            assert math.isclose(metadata['rgb']['timestamp'] - rows[0]['sensor_metadata']['rgb']['timestamp'], i * dt, abs_tol=1e-6)
            if 'ego' in row['actors']:
                mount_error = math.dist(mounted_position(row['actors']['ego'], p['camera_location_m']), metadata['rgb']['position_m'])
                max_mount_error = max(max_mount_error, mount_error)
                assert mount_error <= tolerances['camera_mount_position_absolute_m']
                assert max(abs((a - b + 180) % 360 - 180) for a, b in zip(metadata['rgb']['rotation_deg'], row['actors']['ego']['rotation_deg'])) <= tolerances['camera_mount_rotation_absolute_deg']
            mask_path = (folder / row['instance_frame']).resolve()
            assert mask_path.is_relative_to(folder.resolve())
            rgba = np.asarray(Image.open(mask_path).convert('RGBA'))
            assert list(rgba.shape[:2]) == [p['image_size'][1], p['image_size'][0]]
            pixels = visible_pixels(rgba[:, :, [2, 1, 0, 3]], known_ids['crosser'], tuple(initial['semantic_tags']))
            assert_payload(pixels, row['pixel_measurement'])
            obs = None
            if row['measurement_error'] is None:
                def reader():
                    nonlocal calls
                    calls += 1
                    return measure_visible(row['actors']['crosser'], row['frame'], row['time_s'], origin, yaw, kind)
                obs = track.update(row['frame'], row['time_s'], pixels['pixel_count'], reader)
                assert_payload(asdict(obs), row['observation'])
                assert calls == row['measurement_reader_calls']
                maximum_age = max(maximum_age, obs.age_s or 0.)
                if not obs.visible and obs.valid_for_planning and math.hypot(obs.sample.v_s_mps, obs.sample.v_lateral_mps) > p['movement_threshold_mps']:
                    hidden_moving += 1
                if previous_visible is None or obs.visible != previous_visible:
                    changes.append({'frame': row['frame'], 'time_s': row['time_s'], 'visible': obs.visible, 'pixel_count': pixels['pixel_count']})
                previous_visible = obs.visible
            else:
                assert row['observation'] is None and row.get('terminal_without_actions')
            own = project_actor(row['actors']['ego'], origin, yaw, 'ego', 'vehicle') if 'ego' in row['actors'] else None
            other = project_actor(row['actors']['crosser'], origin, yaw, 'crosser', kind) if 'crosser' in row['actors'] else None
            if other is not None and other_goal is None and other.lateral_m <= p['crosser_goal_y_m']:
                other_goal = row['time_s']
            if own is None:
                goal.advance_unavailable(row['time_s'])
            else:
                goal.update(row['time_s'], own.s_m, other_goal)
            assert row['ego_goal_time_s'] == goal.ego_goal_time_s and row['other_goal_time_s'] == other_goal
            assert row['both_goals_time_s'] == goal.both_goals_time_s and row['ego_exit_time_s'] == goal.exit_reached_time_s
            assert_payload(row['safety_observed_s'], goal.safety_observation_s())
            pairs = geometry(row['actors'])
            assert_payload(pairs, row['pair_geometry'])
            clearance = min((v['clearance_m'] for v in pairs.values()), default=None)
            overlap = max((v['intersection_area_m2'] for v in pairs.values()), default=None)
            assert_payload(clearance, row['footprint_clearance_m'])
            assert_payload(overlap, row['footprint_intersection_area_m2'])
            if clearance is not None:
                clearance_values.append(clearance)
                overlap_values.append(overlap)
                if overlap > 0 and first_overlap is None:
                    first_overlap = i
            if row.get('terminal_without_actions'):
                assert i == len(rows) - 1 and summary['status'] == 'collision' and any(row['collisions'].values())
                assert not missing or contact_covers(missing, row['collisions'])
                assert row['action_applies_from_frame'] is None and row['controls'] == {} and row['NPC_decision'] is None
                assert i not in plan_by_step
                continue
            assert not missing and obs is not None and row['action_applies_from_frame'] == row['frame'] + 1
            decision = npc.decide(NPCObservation(row['time_s'], own.s_m, own.speed_mps, other.s_m, other.lateral_m, other.speed_mps))
            assert_payload(asdict(decision), row['NPC_decision'])
            if goal.brake_reason() is None:
                target, expected_plan, phase = controller.advance(own, obs, i, row['frame'])
            else:
                target, expected_plan, phase = 0., None, 'exit'
            assert phase == row['planning_phase'] and controller.plan_step == row['planner_plan_step']
            phases[phase] = phases.get(phase, 0) + 1
            if expected_plan is None:
                assert i not in plan_by_step
            else:
                check_plan(encode(expected_plan), plan_by_step[i])
                plans_checked.add(i)
            assert_payload(target, row['ego_target_speed_mps'])
            assert_payload(decision.target_speed_mps, row['crosser_target_speed_mps'])
            if obs.valid_for_planning:
                perceived = observed_actor(obs.sample, obs.age_s, controller.compensated)
                error = math.hypot(perceived.s_m - other.s_m, perceived.lateral_m - other.lateral_m)
                observed_position_errors.append(error)
                if not obs.visible:
                    hidden_position_errors.append(error)
            heading = target_heading_deg(own.s_m, own.lateral_m, own.s_m + 6., 0., yaw)
            commands = {'ego': vehicle_control(own.speed_mps, target, row['actors']['ego']['rotation_deg'][2], heading)}
            if goal.brake_reason() is not None:
                commands['ego'] = {'steer': 0., 'throttle': 0., 'brake': 1.}
            if kind == 'pedestrian':
                commands['crosser'] = {'speed': decision.target_speed_mps, 'direction': [-right[0], -right[1], 0.]}
            else:
                commands['crosser'] = vehicle_control(other.speed_mps, decision.target_speed_mps, row['actors']['crosser']['rotation_deg'][2], yaw - 90.)
            assert_payload(commands, row['controls'], absolute=1e-5)
            if p.get('control_delivery') == 'sync_batch':
                check_delivery(row['control_delivery'], {r: known_ids[r] for r in ['ego', 'crosser']})
            if i:
                assert_payload(row['applied_controls_at_frame'], rows[i - 1]['controls'], absolute=1e-5)
            if 'final_contact_drain' in row:
                drain = row['final_contact_drain']
                assert drain['world_ticks_requested'] == 0 and drain['events'] == row['collisions']
                assert drain['condition_met'] == any(drain['events'].values())
                assert 0 <= drain['elapsed_wall_s'] <= p['collision_event_drain_timeout_s'] + .1
        assert plans_checked == set(plan_by_step)
        assert len(rows) == summary['steps'] and math.isclose(len(rows) * dt, summary['simulation_duration_s'])
        visible = sum(bool(r['observation'] and r['observation']['visible']) for r in rows)
        assert summary['visible_frames'] == visible and summary['hidden_frames'] == len(rows) - visible
        assert summary['measurement_reader_calls'] == rows[-1]['measurement_reader_calls'] and summary['visibility_changes'] == changes
        assert_payload(min(clearance_values), summary['minimum_clearance_m'])
        assert_payload(max(overlap_values), summary['peak_overlap_m2'])
        assert first_overlap == summary['first_overlap_step']
        assert summary['collision_events'] == rows[-1]['collisions'] and summary['collision'] == any(summary['collision_events'].values())
        assert summary['ego_goal_time_s'] == goal.ego_goal_time_s and summary['other_goal_time_s'] == other_goal
        assert summary['both_goals_time_s'] == goal.both_goals_time_s
        assert_payload(summary['safety_observed_s'], goal.safety_observation_s())
        if summary['status'] == 'completed':
            assert goal.ready() and not summary['collision'] and 'final_contact_drain' in rows[-1]
        elif summary['status'] == 'collision':
            assert summary['collision']
        else:
            assert summary['status'] in ['timeout', 'offroute', 'wall_timeout']
            if summary['status'] == 'timeout':
                assert len(rows) == round(p['timeout_sim_s'] / dt)
            if summary['status'] == 'offroute':
                assert abs(project_actor(rows[-1]['actors']['ego'], origin, yaw, 'ego', 'vehicle').lateral_m) > 3.5
        assert (folder / 'rgb.mp4').stat().st_size > 0
        cleanup = read(folder / 'cleanup_receipt.json')
        assert cleanup == summary['resource_cleanup'] and cleanup['status'] == 'passed'
        assert cleanup['requested_world_tick'] is False and not cleanup['errors']
        from settlement_audit_support import audit_fixture
        audit_fixture(folder, p, summary, rows, check_delivery, assert_payload)
        for settlement in summary['occluder_settlements']:
            assert settlement['speed_before_freeze_mps'] <= p['maximum_settling_speed_mps']
            for row in rows:
                if row['occluder_present'] and row['frame'] > settlement['world_frame'] and 'occluder' in row['actors']:
                    assert math.dist(row['actors']['occluder']['position_m'], settlement['state']['position_m']) < 1e-4
        prefix = rows[:round(p['prefix_duration_s'] / dt) + 1]
        assert len(prefix) == round(p['prefix_duration_s'] / dt) + 1
        grouped_prefixes.setdefault((kind, summary['seed']), []).append((summary['episode_id'], prefix))
        results.append({k: summary[k] for k in ['episode_id', 'case', 'seed', 'crossing_kind', 'method', 'status', 'collision', 'ego_goal_time_s', 'other_goal_time_s', 'both_goals_time_s', 'minimum_clearance_m', 'peak_overlap_m2', 'planning_calls', 'planning_mean_wall_s']})
        results[-1].update(frames=len(rows), visible_frames=visible, hidden_frames=len(rows) - visible,
                           hidden_cached_moving_frames=hidden_moving, maximum_observation_age_s=maximum_age,
                           planning_phases=phases, observed_position_error_mean_m=statistics.mean(observed_position_errors) if observed_position_errors else None,
                           hidden_position_error_mean_m=statistics.mean(hidden_position_errors) if hidden_position_errors else None,
                           steps_sha256=sha(folder / 'steps.jsonl'), plans_sha256=sha(folder / 'plans.jsonl'))
    matches = []
    for (kind, seed), cases in grouped_prefixes.items():
        reference_id, reference = cases[0]
        for episode_id, current in cases[1:]:
            errors = {}
            for a, b in zip(reference[:-1], current[:-1]):
                assert a['planning_phase'] == b['planning_phase'] == 'prefix'
                assert_payload(a['ego_target_speed_mps'], p['prefix_target_speed_mps'])
                assert_payload(b['ego_target_speed_mps'], p['prefix_target_speed_mps'])
                assert_payload(a['controls'], b['controls'], absolute=1e-5)
            for role in ['ego', 'crosser']:
                distances = [math.dist(a['actors'][role]['position_m'], b['actors'][role]['position_m']) for a, b in zip(reference, current)]
                velocities = [math.dist(a['actors'][role]['velocity_mps'], b['actors'][role]['velocity_mps']) for a, b in zip(reference, current)]
                assert max(distances) <= p['matching']['position_tolerance_m'] and max(velocities) <= p['matching']['velocity_tolerance_mps']
                errors[role] = {'position_RMSE_m': math.sqrt(statistics.mean(v * v for v in distances)),
                                'maximum_position_error_m': max(distances), 'maximum_velocity_error_mps': max(velocities)}
            matches.append({'kind': kind, 'seed': seed, 'reference': reference_id, 'episode_id': episode_id, 'prefix_and_handoff': errors})
    result = {'run_id': run.name,
              'checks': {'status': 'passed', 'episodes': len(results), 'frames': sum(v['frames'] for v in results),
                         'plans_recomputed': sum(v['planning_calls'] for v in results), 'lossless_masks_and_cached_footprint': 'passed',
                         'NPC_and_applied_controls': 'passed', 'goals_geometry_and_cleanup': 'passed',
                         'prefix_matching': 'passed', 'maximum_camera_mount_error_m': max_mount_error},
              'episodes': results, 'prefix_matches': matches, 'audit_design_sha256': sha(audit_design_path),
              'analysis_script_sha256': sha(Path(__file__)), 'frozen_source_sha256': source_hashes}
    args.out.mkdir(exist_ok=True, parents=True)
    (args.out / 'visible_planning_audit.json').write_text(json.dumps(result, indent=2) + '\n', 'utf-8')
    print(json.dumps(result['checks']))


if __name__ == '__main__':
    main()
