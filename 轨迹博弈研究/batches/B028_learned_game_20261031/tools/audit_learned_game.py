"""Audit full physical control/prediction runs and common approach equivalence."""
from dataclasses import asdict
import argparse
import hashlib
import itertools
import json
import math
from pathlib import Path
import statistics
import sys
from types import SimpleNamespace

BATCH = Path(__file__).resolve().parents[1]; ROOT = BATCH.parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def control_receipt(value, identifiers):
    assert value['status'] == 'passed' and value['requested_world_tick'] is False and not value['errors']
    assert value['requests'] == [{'role': role, 'actor_id': identifier, 'kind': 'vehicle'} for role, identifier in identifiers.items()]
    assert value['responses'] == [{'role': role, 'requested_actor_id': identifier, 'actor_id': identifier, 'error': ''} for role, identifier in identifiers.items()]


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--episode', action='append', default=[])
    parser.add_argument('--case-manifest', type=Path)
    parser.add_argument('--pilot-snapshot', type=Path)
    args = parser.parse_args(); run = args.run.resolve(); args.out.mkdir(exist_ok=False)
    partial = bool(args.episode)
    assert partial == (args.case_manifest is not None) == (args.pilot_snapshot is not None), 'Partial auditing needs explicit cases, manifest and immutable pilot snapshot'
    assert len(set(args.episode)) == len(args.episode)
    manifest_path = args.case_manifest if partial else BATCH / 'records/receipts' / run.name / 'raw_manifest.json'; manifest = read(manifest_path)
    for item in manifest:
        path = (run / item['path']).resolve(); assert path.is_relative_to(run)
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256'], str(path)
    stage = read(run / 'status.json')['stage']
    assert stage == 'passed' or (partial and stage in ['running_frozen_learned_response_cases', 'failed'])
    cfg = read(run / 'config.json'); p = cfg['baseline_protocol']; dt = cfg['simulation_dt_s']
    assert cfg['server'] == '10.128.131.169' and cfg['gpu_index'] == 4 and cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert cfg['capture_inference_gpu'] is True
    for path in ['renderer_gpu_attribution.json', 'inference_gpu_attribution.json']:
        proof = read(run / path); records = proof['records'] if isinstance(proof, dict) else proof
        assert records and all(item['gpu_uuid'] == cfg['gpu_uuid'] for item in records)
    frozen = read(run / 'source_sha256.json'); preflight = read(BATCH / 'records/import_preflight.json')
    for name, digest in frozen.items(): assert sha(run / 'source' / name) == digest == preflight['source_files'][name]
    for name, digest in read(BATCH / 'records/integration_checks.json')['byte_identical_runtime_files'].items(): assert frozen[name] == digest
    sys.path[:0] = [str(run / 'source'), str(ROOT / 'tools')]
    import numpy as np
    from PIL import Image
    from shapely.geometry import MultiPoint
    from verify_numbers import assert_payload as equal
    from control_bridge import ControlBridge
    from measurements import route_projection, CONTROL_FIELDS
    from method_loop import validate
    from learned_planning import Scene, choose
    from public_history import PublicHistory, measured_sample
    from response_learning.model import FrozenModels
    import torch
    torch.set_num_threads(cfg['cpu_threads'])
    assert not torch.cuda.is_available()
    models = FrozenModels(cfg['learned_models'], cfg['response_projection'])
    from trajectory_game.response_rules import Observation, Participant, parameters, target_heading_deg, vehicle_control
    from trajectory_game.actor_lifecycle import contact_covers
    from handoff import participant_settings
    from goals import GoalSpec, Checkpoint
    from model_adapter import official_speed_proposal
    validate(p, dt); pilot = read(args.pilot_snapshot if partial else run / 'pilot_summary.json')
    expected = set(itertools.product(p['seeds'], [v['id'] for v in p['initial_variants']], p['ego_post_handoff_controllers'], p['methods']))
    actual = {(e['seed'], e['initial_variant'], e['post_handoff_controller'], e['method']) for e in pilot['episodes']}
    if partial:
        assert actual <= expected and pilot['expected'] == p['expected_episodes'] == len(expected)
        assert pilot['completed'] == len(pilot['episodes'])
        assert set(args.episode) <= {e['episode_id'] for e in pilot['episodes']}
        pilot = {**pilot, 'episodes': [e for e in pilot['episodes'] if e['episode_id'] in args.episode]}
        assert len(pilot['episodes']) == len(args.episode)
        covered = {item['path'] for item in manifest}
        assert {'config.json','source_sha256.json','renderer_gpu_attribution.json','inference_gpu_attribution.json','runtime_versions.json'} <= covered
        assert {'source/'+name for name in frozen} <= covered
        required_case_files = {'steps.jsonl','plans.jsonl','summary.json','initial_state.json','handoff_state.json','warmup_history.json','setup_control_deliveries.json','vehicle_physics.json','physics_before_model.json','spawn_ack.json','collision_sensor_registration.json','cleanup_receipt.json','model_sensor_cleanup.json','learned_model_receipt.json','front.mp4'}
        assert all({name+'/'+filename for filename in required_case_files} <= covered for name in args.episode)
    else:
        assert len(pilot['episodes']) == pilot['completed'] == pilot['expected'] == p['expected_episodes'] == len(expected) and actual == expected
    proposal_cfg = read(BATCH / 'records/proposal_config.json'); assert proposal_cfg['status'] == 'passed'
    formula = SimpleNamespace(**proposal_cfg['values'])
    cases = []; groups = {}; total_frames = total_plans = terminal_frames = 0
    for summary in pilot['episodes']:
        folder = run / summary['episode_id']; equal(summary, read(folder / 'summary.json'))
        initial = read(folder / 'initial_state.json'); effective = initial['protocol']; ids = {role: initial[role]['id'] for role in ['ego', 'other']}
        assert initial['post_handoff_controller'] == summary['post_handoff_controller']
        variant = next(v for v in p['initial_variants'] if v['id'] == summary['initial_variant'])
        equal(effective, {**p, **{k: v for k, v in variant.items() if k != 'id'}})
        rows = lines(folder / 'steps.jsonl'); plans = lines(folder / 'plans.jsonl'); warmup = read(folder / 'warmup_history.json')
        # TorchVersion is a str subclass; compare the actual JSON receipt schema.
        equal(json.loads(json.dumps(models.receipt)), read(folder / 'learned_model_receipt.json'))
        equal(summary['frozen_response_verification'], models.verify())
        response_history = PublicHistory()
        for entry in warmup:
            response_history.push(measured_sample(entry['frame'], entry['executed_snapshot']['time_s'], entry['actors'], initial['route_start'], initial['road_yaw_deg']))
        assert len(rows) == summary['steps'] and len(plans) == summary['plan_count']; assert len(warmup) == 60
        equal(summary['simulation_duration_s'], len(rows) * dt); assert summary['status'] in ['completed', 'timeout', 'collision', 'offroute', 'wall_timeout']
        spawn = read(folder / 'spawn_ack.json'); assert spawn['requested_physical_frames'] == 1
        for index, entry in enumerate(warmup):
            assert entry['step'] == index and entry['frame'] == (warmup[index - 1]['frame'] if index else spawn['frame']) + 1
            equal(entry['executed_snapshot']['time_s'], (index - 60) * dt)
            for role in ids:
                assert entry['actors'][role]['id'] == ids[role]
                for key, value in {'throttle': 0., 'brake': 1., 'steer': 0.}.items(): equal(entry['applied_controls'][role][key], value, absolute=1e-5)
        assert max(math.sqrt(sum(v*v for v in r['actors'][role]['velocity_mps'])) for r in warmup[-5:] for role in ids) <= .05
        for entry in read(folder / 'setup_control_deliveries.json'): control_receipt(entry['receipt'], ids)
        physics = read(folder / 'vehicle_physics.json'); before = read(folder / 'physics_before_model.json')
        for role in ids:
            def static_physics(value):
                return {**value, 'wheels': [{k: v for k, v in wheel.items() if k != 'position'} for wheel in value['wheels']]}
            equal(static_physics(physics[role]), static_physics(before[role]))
        setting = participant_settings(parameters('vehicle_merge', summary['seed']), effective['npc_parameter_overrides']); setting['merge_goal_s_m'] = effective['other_goal_s_m']
        equal(setting, initial['npc_parameters']); equal(setting, summary['npc_parameters'])
        npc = Participant('vehicle_merge', 'responsive', effective['merge_conflict_s_m'], setting)
        goal = Checkpoint(GoalSpec(effective['ego_goal_mode'], effective['ego_goal_s_m'], effective['ego_exit_s_m'], effective['post_completion_sim_s']))
        bridge = ControlBridge(effective, dt, summary['post_handoff_controller']); by_step = {plan['step']: plan for plan in plans}
        expected_plan_steps = [r['step'] for r in rows if not r['terminal_without_actions'] and bridge.handoff.should_plan(r['step'], effective['planning_interval_frames'])]
        assert [plan['step'] for plan in plans] == expected_plan_steps
        previous = {role: {'steer': 0., 'throttle': 0., 'brake': 1.} for role in ids}; prior_events = {role: [] for role in ids}
        selected = selected_target = other_goal = npc_start = entered = cleared = first_overlap = None
        minima = []; overlaps = []; chosen = {}; inference_times = []; planning_times = []; last_snapshot = None; handoff = None
        proposals = frames_with_predictions = dependent_plans = 0
        expected_metadata = {s['id'] for s in summary['sensor_specifications'] if s['type'] != 'sensor.speedometer'} | {'speed'}
        for index, row in enumerate(rows):
            assert row['step'] == index and row['frame'] == (rows[index - 1]['frame'] if index else warmup[-1]['frame']) + 1
            assert row['world_snapshot_frame'] == row['frame']; equal(row['time_s'], index * dt)
            if index: equal(row['world_elapsed_seconds'] - rows[index - 1]['world_elapsed_seconds'], dt, absolute=1e-6)
            for role in ids:
                events = row['collisions'][role]; assert events[:len(prior_events[role])] == prior_events[role]
                assert all(rows[0]['frame'] <= e['frame'] <= row['frame'] for e in events); prior_events[role] = events
                availability = row['actor_availability'][role]; assert availability['actor_id'] == ids[role]
                if role in row['actors']:
                    equal(row[role], row['actors'][role]); assert row[role]['id'] == ids[role] and availability['status'] == 'live'
                    assert ids[role] in row['present_actor_ids'] and availability['snapshot_present'] and availability['proxy_alive']
            if set(row['actors']) == set(ids):
                polygons = [MultiPoint([(v[0], v[1]) for v in row[role]['bounding_box_world_vertices_m']]).convex_hull for role in ids]
                distance = float(polygons[0].distance(polygons[1])); area = float(polygons[0].intersection(polygons[1]).area)
                equal(row['footprint_clearance_m'], distance, absolute=1e-6); equal(row['footprint_intersection_area_m2'], area, absolute=1e-6)
                minima.append(distance); overlaps.append(area)
                if first_overlap is None and area > 0.: first_overlap = index
            missing = [role for role, value in row['actor_availability'].items() if value['status'] != 'live']; assert row['missing_actor_roles'] == missing
            if missing:
                assert row['terminal_without_actions'] and contact_covers(missing, row['collisions']) and index == len(rows) - 1
                assert row['action_applies_from_frame'] is None and row['ego_control'] is None and row['other_control'] is None
                terminal_frames += 1; continue
            own, other = [route_projection(row[role], initial['route_start'], initial['road_yaw_deg']) for role in ids]
            angle = math.radians(initial['road_yaw_deg']); vx, vy = row['other']['velocity_mps'][:2]
            current = {'frame': row['frame'], 'time_s': row['time_s'], 'ego_s_m': own['s_m'], 'ego_lateral_m': own['lateral_m'], 'ego_speed_mps': own['speed_mps'],
                       'other_s_m': other['s_m'], 'other_lateral_m': other['lateral_m'], 'other_v_s_mps': vx * math.cos(angle) + vy * math.sin(angle),
                       'other_v_lateral_mps': -vx * math.sin(angle) + vy * math.cos(angle), 'other_speed_mps': other['speed_mps']}
            equal(current, row['executed_snapshot'], absolute=1e-5); last_snapshot = current
            response_history.push(measured_sample(row['frame'], row['time_s'], row['actors'], initial['route_start'], initial['road_yaw_deg']))
            equal(asdict(response_history.samples[-1]), row['public_response_sample'])
            for key, value in {'ego_progress_m': own['s_m'], 'ego_speed_mps': own['speed_mps'], 'other_progress_m': other['s_m'], 'other_lateral_m': other['lateral_m'], 'other_speed_mps': other['speed_mps']}.items(): equal(row[key], value)
            for role in ids:
                assert set(row['applied_controls'][role]) == set(CONTROL_FIELDS)
                equal({key: row['applied_controls'][role][key] for key in previous[role]}, previous[role], absolute=1e-5)
            if other_goal is None and other['s_m'] >= effective['other_goal_s_m'] and abs(other['lateral_m']) < .5: other_goal = row['time_s']
            goal.update(row['time_s'], own['s_m'], other_goal)
            for key, value in {'ego_goal_time_s': goal.ego_goal_time_s, 'other_goal_time_s': other_goal, 'both_goals_time_s': goal.both_goals_time_s,
                               'ego_exit_time_s': goal.exit_reached_time_s, 'post_completion_observed_s': goal.safety_observation_s(), 'goal_brake_reason': goal.brake_reason()}.items(): equal(row[key], value)
            assert row['control_phase'] == ('common_prefix' if index < bridge.handoff.frame else 'planner')
            if row['terminal_without_actions']:
                assert index == len(rows) - 1 and any(row['collisions'].values()) and row['npc_decision'] is None and row['action_applies_from_frame'] is None
                terminal_frames += 1; continue
            assert row['action_applies_from_frame'] == row['frame'] + 1
            metadata = row['model_sensor_metadata']; assert set(metadata) == expected_metadata
            for name, value in metadata.items():
                assert value['frame'] == row['frame']
                if name != 'speed': equal(value['timestamp'], row['world_elapsed_seconds'], absolute=1e-6)
            predictions = row['model_prediction']['speed_wps']
            if predictions is not None:
                desired = official_speed_proposal(np, predictions[0], formula); equal(row['model_proposal_speed_mps'], desired, absolute=2e-6, relative=1e-6)
                proposals += 1; frames_with_predictions += 1
            else: assert index == 0 and row['model_proposal_speed_mps'] is None
            inference_times.append(row['inference_ms'])
            if index == bridge.handoff.frame:
                handoff = read(folder / 'handoff_state.json'); assert handoff['step'] == index and handoff['frame'] == row['frame']
                equal(handoff['executed_snapshot'], current); equal(handoff['ego'], row['ego']); equal(handoff['other'], row['other'])
                equal(handoff['prefix_integral'], bridge.controller.integral); equal(handoff['previous_controls'], previous)
                assert handoff['prefix_controller'] == 'pi_hold' and not handoff['npc_committed_before_tick'] and not npc.committed
            decision = npc.decide(Observation(row['time_s'], own['s_m'], own['speed_mps'], other['s_m'], other['lateral_m'], other['speed_mps']))
            equal(asdict(decision), row['npc_decision'])
            if npc.committed and npc_start is None: npc_start = row['time_s']
            in_shared = abs(other['lateral_m']) < 1.75
            if in_shared and entered is None: entered = row['time_s']
            if entered is not None and not in_shared and cleared is None: cleared = row['time_s']
            if index in by_step:
                plan = by_step[index]; assert plan['frame'] == row['frame'] and plan['method'] == summary['method']
                scene = Scene(**plan['scene']); assert not {'seed', 'condition', 'npc_parameters', 'npc_decision', 'commit_time'} & set(plan['scene'])
                expected_scene = {'family': 'vehicle_merge', 'ego_s_m': own['s_m'], 'ego_speed_mps': own['speed_mps'], 'other_s_m': other['s_m'],
                                  'other_lateral_m': other['lateral_m'], 'other_v_s_mps': current['other_v_s_mps'], 'other_v_lateral_mps': current['other_v_lateral_mps'],
                                  'conflict_s_m': effective['merge_conflict_s_m'], 'other_observation_age_s': 0.}
                for key, value in expected_scene.items(): equal(plan['scene'][key], value, absolute=1e-5)
                public = response_history.features(scene.family, scene.conflict_s_m)
                selected_option, options = choose(scene, summary['method'], effective['planning'], row['model_proposal_speed_mps'], public, models)
                equal(plan['model_proposal_speed_mps'], row['model_proposal_speed_mps'])
                equal([{'candidate': asdict(o['candidate']), 'forecasts': [asdict(f) for f in o['forecasts']], 'cost': o['cost'], 'learned_prediction': o.get('learned_prediction')} for o in options], plan['options'])
                equal(selected_option['metadata'], plan['planner_metadata']); assert selected_option['candidate'].name == plan['selected']
                selected = plan['selected']; selected_target = selected_option['candidate'].target_speed_mps; chosen[selected] = chosen.get(selected, 0) + 1
                dependent_plans += any(o['forecasts'] != options[0]['forecasts'] for o in options)
                planning_times.append(plan['planning_ms']); equal(row['planning_ms'], plan['planning_ms'])
            else: equal(row['planning_ms'], 0.)
            assert row['selected_candidate'] == selected
            target, command, controller_state = bridge.advance(index, own['speed_mps'], selected_target, own['s_m'], own['lateral_m'], row['ego']['rotation_deg'][2], initial['road_yaw_deg'], goal.brake_reason())
            equal(row['ego_target_speed_mps'], target); equal(row['ego_control'], command); equal(row['ego_controller_state'], controller_state)
            desired = 0. if other['s_m'] >= effective['npc_exit_s_m'] else decision.target_speed_mps
            heading = target_heading_deg(other['s_m'], other['lateral_m'], other['s_m'] + 5., decision.target_lateral_m, initial['road_yaw_deg'])
            other_command = vehicle_control(other['speed_mps'], desired, row['other']['rotation_deg'][2], heading); equal(row['other_control'], other_command)
            control_receipt(row['control_delivery'], ids); previous = {'ego': command, 'other': other_command}
            for role in ids:
                equal(row[role + '_control_at_frame'], {key: row['applied_controls'][role][key] for key in ['steer', 'throttle', 'brake']})
                values = row['world_accelerations_mps2'][role]; assert len(values) == 3 and all(math.isfinite(v) for v in values)
        for key, value in {'ego_goal_time_s': goal.ego_goal_time_s, 'other_goal_time_s': other_goal, 'both_goals_time_s': goal.both_goals_time_s,
                           'other_start_time_s': npc_start, 'other_enter_shared_time_s': entered, 'other_clear_shared_time_s': cleared,
                           'ego_exit_time_s': goal.exit_reached_time_s, 'post_completion_observed_s': goal.safety_observation_s(),
                           'post_completion_required_s': goal.spec.safety_tail_s}.items(): equal(summary[key], value)
        assert summary['ego_completion'] == (goal.ego_goal_time_s is not None) and summary['other_completion'] == (other_goal is not None)
        assert summary['collision'] == bool(any(prior_events.values())) and (summary['status'] == 'collision') == summary['collision']
        equal(summary['collision_events'], prior_events); equal(summary['min_footprint_clearance_m'], min(minima), absolute=1e-6)
        equal(summary['peak_footprint_intersection_area_m2'], max(overlaps), absolute=1e-6); equal(summary['first_footprint_overlap_step'], first_overlap)
        equal(summary['candidate_choice_counts'], chosen); equal(summary['inference_mean_ms'], statistics.mean(inference_times))
        equal(summary['planning_mean_ms'], statistics.mean(planning_times)); equal(summary['planning_p95_ms'], float(np.percentile(planning_times, 95)))
        for key, field in [('ego_progress_m', 'ego_s_m'), ('other_progress_m', 'other_s_m'), ('other_lateral_m', 'other_lateral_m')]: equal(summary[key], last_snapshot[field])
        if summary['status'] == 'completed':
            assert goal.ready() and not summary['collision']; drain = rows[-1]['final_contact_drain']; assert drain['world_ticks_requested'] == 0 and not any(drain['events'].values())
        cleaning = read(folder / 'cleanup_receipt.json'); equal(cleaning, summary['resource_cleanup'])
        assert cleaning['status'] == 'passed' and cleaning['requested_world_tick'] is False and not cleaning['errors']
        registration = read(folder / 'collision_sensor_registration.json'); assert set(cleaning['owned_actor_ids']) == set(ids.values()) | {r['sensor_id'] for r in registration.values()}
        assert {r['requested_actor_id'] for r in cleaning['responses']} | set(cleaning['already_absent_actor_ids']) == set(cleaning['owned_actor_ids'])
        sensors = read(folder / 'model_sensor_cleanup.json'); assert sensors['status'] == 'passed' and sensors['requested_world_tick'] is False
        assert set(sensors['owned_actor_ids']) == set(initial['model_sensor_ids']) and not sensors['errors']
        absent = set(sensors['already_absent_actor_ids'])
        assert {r['requested_actor_id'] for r in sensors['responses']} | absent == set(sensors['owned_actor_ids'])
        assert all((not r['error'] and r['actor_id'] == r['requested_actor_id']) or
                   (r['already_absent_acknowledged'] and r['requested_actor_id'] in absent and r['error'] == 'unable to destroy actor: not found') for r in sensors['responses'])
        for step in [0, bridge.handoff.frame]:
            with Image.open(folder / ('front_' + str(step) + '.png')) as im:
                camera = next(s for s in summary['sensor_specifications'] if s['type'] == 'sensor.camera.rgb'); assert list(im.size) == [camera['width'], camera['height']]
        assert (folder / 'front.mp4').stat().st_size > 1000
        assert handoff is not None and proposals == len([r for r in rows if not r['terminal_without_actions']]) - 1
        entry = {'episode_id': summary['episode_id'], 'method': summary['method'], 'post_handoff_controller': summary['post_handoff_controller'], 'initial_variant': summary['initial_variant'],
                 'status': summary['status'], 'frames': len(rows), 'plans': len(plans), 'ego_goal_time_s': goal.ego_goal_time_s,
                 'other_start_time_s': npc_start, 'other_goal_time_s': other_goal, 'both_goals_time_s': goal.both_goals_time_s,
                 'minimum_clearance_m': min(minima), 'peak_overlap_m2': max(overlaps), 'collision': summary['collision'],
                 'handoff': handoff, 'candidate_dependent_plans': dependent_plans, 'planning_mean_ms': summary['planning_mean_ms'], 'planning_p95_ms': summary['planning_p95_ms'],
                 'steps_sha256': sha(folder / 'steps.jsonl'), 'plans_sha256': sha(folder / 'plans.jsonl'), 'physics_sha256': sha(folder / 'vehicle_physics.json')}
        cases.append(entry); groups.setdefault((summary['seed'], summary['initial_variant']), []).append({'entry': entry, 'rows': rows, 'physics': physics})
        total_frames += len(rows); total_plans += len(plans)
    matching = []
    for key, group in groups.items():
        assert len(group) == (sum(e['seed'] == key[0] and e['initial_variant'] == key[1] for e in pilot['episodes']) if partial else 6)
        assert len(group) >= 2
        reference = group[0]; comparisons = []
        stop = reference['entry']['handoff']['step']
        for other in group[1:]:
            position = []; velocity = []; commands = []; integral = []
            for left, right in zip(reference['rows'][:stop + 1], other['rows'][:stop + 1]):
                for role in ['ego', 'other']:
                    position.append(math.dist(left[role]['position_m'], right[role]['position_m'])); velocity.append(math.dist(left[role]['velocity_mps'], right[role]['velocity_mps']))
                if left['step'] < stop:
                    for role in ['ego', 'other']:
                        commands.extend(abs(left[role + '_control'][field] - right[role + '_control'][field]) for field in ['steer', 'throttle', 'brake'])
                    integral.append(abs(left['ego_controller_state']['integral_after'] - right['ego_controller_state']['integral_after']))
            assert max(position) <= 1e-4 and max(velocity) <= 1e-4 and max(commands) <= 1e-5 and max(integral) <= 1e-5
            equal(reference['physics'], other['physics'], absolute=.001)
            comparisons.append({'reference': reference['entry']['episode_id'], 'other': other['entry']['episode_id'],
                                'maximum_prefix_and_handoff_position_difference_m': max(position), 'maximum_velocity_difference_mps': max(velocity),
                                'maximum_prefix_control_difference': max(commands), 'maximum_prefix_integral_difference': max(integral)})
        matching.append({'seed': key[0], 'variant': key[1], 'cases': len(group), 'comparisons': comparisons})
    result = {'status': 'passed', 'run_id': run.name, 'raw_files_verified': len(manifest), 'raw_manifest_sha256': sha(manifest_path),
              'frames_verified': total_frames, 'full_plans_recomputed': total_plans, 'episodes': cases, 'common_approach_groups': matching,
              'terminal_without_actions_frames': terminal_frames, 'method_groups': len(groups) * 2,
              'checks': ['all_raw_hashes', 'frozen_runtime', 'GPU4_rendering_and_inference', 'complete_case_grid', 'warmup_and_spawn_ack',
                         'unchanged_model_physics', 'sensor_and_world_clocks', 'proposal_reconstruction', 'full_candidates_forecasts_costs',
                         'NPC_decisions_from_actual_motion', 'PI_integral_transfer', 'control_ack_and_next_frame_readback', 'GEOS_geometry',
                         'lifecycle_and_cumulative_contact', 'goals_and_safety_tail', 'owned_and_model_sensor_cleanup', 'six_case_common_approach', 'frozen_CPU_response_checkpoints', 'one_second_public_history', 'raw_and_projected_learned_predictions'],
              'frozen_models': models.receipt, 'proposal_config_sha256': sha(BATCH / 'records/proposal_config.json'), 'analysis_script_sha256': sha(Path(__file__))}
    result.update(scope='finished_case_snapshot' if partial else 'complete_registered_run', run_fully_audited=not partial,
                  registered_episode_count=p['expected_episodes'], audited_episode_ids=[e['episode_id'] for e in cases])
    if partial: result['pilot_snapshot_sha256'] = sha(args.pilot_snapshot)
    else: assert result['method_groups'] == p['paired_groups']
    (args.out / ('finished_cases_audit.json' if partial else 'learned_game_audit.json')).write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', 'utf-8')
    print(json.dumps({'status': 'passed', 'episodes': len(cases), 'frames': total_frames, 'plans': total_plans, 'raw_files': len(manifest), 'common_approach_groups': len(matching)}))


if __name__ == '__main__': main()
