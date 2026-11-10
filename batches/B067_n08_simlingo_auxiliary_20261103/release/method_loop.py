"""Matched physical ego interventions and frozen methods against independent IDM/MOBIL."""
from dataclasses import asdict
import argparse
import itertools
import json
import math
from pathlib import Path
import random
import sys
import time
import traceback
from trajectory_game.response_rules import parameters
from trajectory_game.carla_support import select_route, actor_state
from trajectory_game.actor_lifecycle import capture, snapshot_membership, drain_events, contact_covers
from trajectory_game.resource_cleanup import cleanup
from model_adapter import SimLingoAdapter
from control_delivery import apply_controls
from control_bridge import ControlBridge
from measurements import control_record, physics_record, route_projection
from planning import Scene
from auxiliary_policy import METHODS, decide as decide_auxiliary, control as select_own_control
from independent_env import IndependentParticipant
from capture_adapter import CaptureAdapter
from public_history import PublicHistory, measured_sample
from history import History, Snapshot
from goals import GoalSpec, Checkpoint
from handoff import Handoff, participant_settings


def atomic_json(path, value):
    temp = path.with_suffix('.tmp'); temp.write_text(json.dumps(value, indent=2, allow_nan=False)); temp.replace(path)


def option_trace(option):
    return {'candidate': asdict(option['candidate']), 'forecasts': [asdict(x) for x in option['forecasts']],
            'cost': option['cost']}


def agent_control_state(adapter):
    value = getattr(adapter.agent, 'control', None)
    if value is None:
        return None
    result = {k: float(getattr(value, k)) for k in ('steer', 'throttle', 'brake')}
    if not all(math.isfinite(v) for v in result.values()):
        raise ValueError('Agent internal control is non-finite')
    return result


def validate(p, dt, allow_draft=False):
    import hashlib
    if dt != .05 or p['control_delivery'] != 'sync_batch': raise ValueError('Acknowledged20Hz control required')
    if p['families'] != ['vehicle_merge'] or p['conditions'] != ['responsive']: raise ValueError('Registered merge fixture required')
    if p['experiment_kind'] != 'simlingo_auxiliary' or p['methods'] != list(METHODS) or p['ego_post_handoff_controllers'] != ['pi_hold']:
        raise ValueError('Three registered B067 control paths and common PI controller required')
    if p['model_inference'] is not True:
        raise ValueError('All three groups require the official model')
    if p['ego_prefix_controller'] != 'pi_hold' or p['warmup_frames'] != 60: raise ValueError('Shared calibrated approach required')
    groups = len(p['seeds'])*len(p['initial_variants'])*len(p['npc_styles'])
    if p['expected_episodes'] != groups*len(p['methods']) or p['paired_groups'] != groups:
        raise ValueError('Complete registered initial-state/style/method grid required')
    if any(type(v) is not int or not 0 <= v < 2**31 for v in p['seeds']) or len(set(p['seeds'])) != len(p['seeds']): raise ValueError('Invalid seeds')
    if not p['record_vehicle_physics'] or not p['record_applied_gear_and_acceleration']: raise ValueError('Execution telemetry required')
    if p['initial_actor_acknowledgment_frames'] != 1 or not 0 < p['collision_event_drain_timeout_s'] <= 1: raise ValueError('Registered capture timing required')
    if not 0 < p['minimum_actor_extent_m'] < .1: raise ValueError('Invalid lifecycle threshold')
    if not allow_draft:
        selection_path = Path(__file__).resolve().parent/'controller_selection.json'
        selection = json.loads(selection_path.read_text('utf-8'))
        if p['status'] != 'frozen_for_preflight' or hashlib.sha256(selection_path.read_bytes()).hexdigest() != p['npc_controller_acceptance']:
            raise ValueError('Frozen controller acceptance evidence required')
        if selection['gate_status'] != 'qualified' or selection['selected_controller'] != p['npc_controller']:
            raise ValueError('Independent NPC controller must pass the registered calibration')
    if p['npc_controller'] not in ['p_hold', 'pi_hold']: raise ValueError('Registered NPC controller required')
    if not 0 < p['action_intervention_s'] <= 10 or not 0 < p['action_hold_target_mps'] <= 6 or p['action_release_target_mps'] != 6:
        raise ValueError('Registered physical action schedule required')
    for variant in p['initial_variants']:
        effective = {**p, **{k: v for k, v in variant.items() if k != 'id'}}
        handoff = ControlBridge(effective, dt, 'pi_hold').handoff
        if effective['npc_parameter_overrides']['decision_start_s'] <= handoff.frame*dt: raise ValueError('NPC readiness must follow handoff')
        GoalSpec(effective['ego_goal_mode'], effective['ego_goal_s_m'], effective['ego_exit_s_m'], effective['post_completion_sim_s'])
        if effective['ego_exit_s_m']+5. > effective['route_length_m']: raise ValueError('Exit margin required')
        for style in p['npc_styles']: IndependentParticipant(effective, p['seeds'][0], style, dt)


def geometry(states):
    from shapely.geometry import MultiPoint
    if set(states) != {'ego', 'other'}: return None
    polygons = [MultiPoint([(v[0], v[1]) for v in states[role]['bounding_box_world_vertices_m']]).convex_hull for role in ['ego', 'other']]
    return {'clearance_m': float(polygons[0].distance(polygons[1])), 'intersection_area_m2': float(polygons[0].intersection(polygons[1]).area)}


def episode(cfg, p, seed, method, post_mode, variant_id, style, out, client, world, carla, np, cv2):
    out.mkdir(exist_ok=False); dt = cfg['simulation_dt_s']; bridge = ControlBridge(p, dt, post_mode); handoff = bridge.handoff
    route = select_route(world, p, carla); start = route[0].transform; forward = start.get_forward_vector(); right = start.get_right_vector()
    origin = [start.location.x, start.location.y]; yaw = start.rotation.yaw
    settings = participant_settings(parameters('vehicle_merge', seed), p['npc_parameter_overrides']); settings['merge_goal_s_m'] = p['other_goal_s_m']
    npc = IndependentParticipant(p, seed, style, dt)
    goals = Checkpoint(GoalSpec(p['ego_goal_mode'], p['ego_goal_s_m'], p['ego_exit_s_m'], p['post_completion_sim_s']))
    owned = []; actors = {}; events = {'ego': [], 'other': []}; adapter = writer = rows_file = plans_file = None
    history = History(); public_history = PublicHistory(); response_models = None; samples = []; plan_count = 0; choices = {}; inference_times = []; planning_times = []; setup_deliveries = []
    entered = cleared = committed = other_goal = first_overlap = minimum = None; peak = 0.; previous_controls = None
    result = {'family': 'vehicle_merge', 'seed': seed, 'condition': 'responsive', 'method': method,
              'post_handoff_controller': post_mode, 'initial_variant': variant_id, 'status': 'initializing',
              'policy_inputs': 'Fixed action schedule' if not p['model_inference'] else 'Official SimLingo proposal, measured public history and road geometry',
              'npc_parameters': {'common_approach': settings, 'independent': npc.config, 'style_id': style['id']}, 'conflict_s_m': p['merge_conflict_s_m'], 'upstream_metric_file_logging': False,
              'ego_prefix_controller': p['ego_prefix_controller'], 'model_inference': p['model_inference'], 'npc_style': style['id'], 'npc_controller': p['npc_controller']}
    def location(s, lateral=0.):
        return carla.Location(x=start.location.x + s * forward.x + lateral * right.x,
                              y=start.location.y + s * forward.y + lateral * right.y, z=start.location.z + .5)
    def deliver(commands, stage):
        receipt = apply_controls(client, carla, actors, commands)
        if receipt['status'] != 'passed':
            atomic_json(out / 'control_delivery_failure.json', {'stage': stage, 'receipt': receipt}); raise RuntimeError('Control delivery failed')
        if stage != 'closed_loop': setup_deliveries.append({'stage': stage, 'receipt': receipt})
        return receipt
    def actual(snapshot):
        return capture(actors, actor_state, snapshot_membership(snapshot, actors), p['minimum_actor_extent_m'])
    def snapshot_value(frame, time_s, states):
        own, other = [route_projection(states[role], origin, yaw) for role in ['ego', 'other']]
        vx, vy = states['other']['velocity_mps'][:2]
        value = Snapshot(frame, time_s, own['s_m'], own['lateral_m'], own['speed_mps'], other['s_m'], other['lateral_m'],
                         vx * forward.x + vy * forward.y, vx * right.x + vy * right.y, other['speed_mps'])
        history.push(value); public_history.push(measured_sample(frame, time_s, states, origin, yaw)); return value
    def base_row(step, frame, snapshot, states, availability, captured):
        return {'step': step, 'frame': frame, 'time_s': step * dt, 'world_snapshot_frame': snapshot.frame,
                'world_elapsed_seconds': snapshot.timestamp.elapsed_seconds, 'actors': states, **states,
                'actor_availability': availability, 'present_actor_ids': snapshot_membership(snapshot, actors),
                'collisions': captured, 'missing_actor_roles': [r for r, value in availability.items() if value['status'] != 'live']}
    try:
        import torch
        random.seed(seed); np.random.seed(seed); torch.manual_seed(seed); world.set_pedestrians_seed(seed)
        lib = world.get_blueprint_library(); bp = lib.find('vehicle.lincoln.mkz_2020'); bp.set_attribute('role_name', 'hero')
        ego = world.spawn_actor(bp, carla.Transform(location(0.), start.rotation)); owned.append(ego); actors['ego'] = ego
        other = world.spawn_actor(lib.find('vehicle.tesla.model3'), carla.Transform(location(8., -3.5), start.rotation)); owned.append(other); actors['other'] = other
        initial_control = {role: {'steer': 0., 'throttle': 0., 'brake': 1.} for role in actors}; deliver(initial_control, 'initial')
        registration = {}
        for role, actor in actors.items():
            sensor = world.spawn_actor(lib.find('sensor.other.collision'), carla.Transform(), attach_to=actor); owned.append(sensor)
            def callback(event, observer=role):
                events[observer].append({'frame': event.frame, 'other_id': event.other_actor.id,
                                        'other_role': next((r for r, a in actors.items() if a.id == event.other_actor.id), 'environment'),
                                        'other_type': event.other_actor.type_id,
                                        'impulse': [event.normal_impulse.x, event.normal_impulse.y, event.normal_impulse.z]})
            sensor.listen(callback); registration[role] = {'actor_id': actor.id, 'sensor_id': sensor.id}
        frame = world.tick(30); snapshot = world.get_snapshot(); states, availability = actual(snapshot)
        atomic_json(out / 'spawn_ack.json', {'frame': frame, 'actors': states, 'availability': availability, 'requested_physical_frames': 1})
        if len(states) != 2: raise RuntimeError('Actor spawn acknowledgement failed')
        atomic_json(out / 'physics_before_model.json', {role: physics_record(actor.get_physics_control()) for role, actor in actors.items()})
        atomic_json(out / 'progress.json', {'stage': 'loading_model', 'method': method, 'post_handoff_controller': post_mode})
        adapter_type = SimLingoAdapter if p['model_inference'] else CaptureAdapter
        adapter = adapter_type(cfg, out, world, client, route, ego, out.name, carla, np)
        result['sensor_specifications'] = adapter.specifications; width, height = adapter.camera_spec['width'], adapter.camera_spec['height']
        warmup = []
        for step in range(p['warmup_frames']):
            frame = world.tick(30); snapshot = world.get_snapshot(); states, availability = actual(snapshot)
            if len(states) != 2: raise RuntimeError('Warmup actor unavailable')
            value = snapshot_value(frame, (step - p['warmup_frames']) * dt, states)
            warmup.append({'step': step, 'frame': frame, 'executed_snapshot': asdict(value), 'actors': states,
                           'applied_controls': {role: control_record(actor.get_control()) for role, actor in actors.items()}})
        atomic_json(out / 'warmup_history.json', warmup)
        atomic_json(out / 'setup_control_deliveries.json', setup_deliveries)
        if any(events.values()) or max(math.sqrt(sum(v*v for v in r['actors'][role]['velocity_mps'])) for r in warmup[-5:] for role in actors) > .05:
            raise RuntimeError('Actors did not settle without contact')
        adapter.flush(); previous_controls = initial_control
        initial = {'ego': states['ego'], 'other': states['other'], 'route_start': origin, 'road_yaw_deg': yaw,
                   'family': 'vehicle_merge', 'seed': seed, 'condition': 'responsive', 'npc_parameters': {'common_approach': settings, 'independent': npc.config}, 'npc_style': style['id'],
                   'protocol': p, 'method': method, 'initial_variant': variant_id, 'post_handoff_controller': post_mode,
                   'model_sensor_ids': [actor.id for actor in adapter.owned]}
        atomic_json(out / 'initial_state.json', initial); atomic_json(out / 'collision_sensor_registration.json', registration)
        atomic_json(out / 'vehicle_physics.json', {role: physics_record(actor.get_physics_control()) for role, actor in actors.items()})
        rows_file = (out / 'steps.jsonl').open('w'); plans_file = (out / 'plans.jsonl').open('w')
        writer = cv2.VideoWriter(str(out / 'front.mp4'), cv2.VideoWriter_fourcc(*'mp4v'), 1. / dt / 4., (width, height))
        if not writer.isOpened(): raise RuntimeError('Evidence video did not open')
        selected_target = selected_name = None; began = time.monotonic(); status = 'timeout'; last_current = None
        for step in range(round(p['timeout_sim_s'] / dt)):
            frame = world.tick(30); snapshot = world.get_snapshot(); states, availability = actual(snapshot)
            if snapshot.frame != frame: raise RuntimeError('World snapshot frame mismatch')
            missing = [role for role, value in availability.items() if value['status'] != 'live']; captured = {r: list(v) for r, v in events.items()}
            shape = geometry(states); contact_drain = None
            if missing or (shape is not None and shape['intersection_area_m2'] > 0.):
                contact_drain = drain_events(events, lambda e: contact_covers(missing, e) if missing else any(e.values()), p['collision_event_drain_timeout_s'])
                captured = contact_drain['events']
            row = base_row(step, frame, snapshot, states, availability, captured); row['collision_event_drain'] = contact_drain
            if shape is not None:
                row.update(footprint_clearance_m=shape['clearance_m'], footprint_intersection_area_m2=shape['intersection_area_m2'])
                minimum = shape['clearance_m'] if minimum is None else min(minimum, shape['clearance_m']); peak = max(peak, shape['intersection_area_m2'])
                if shape['intersection_area_m2'] > 0. and first_overlap is None: first_overlap = step
            if missing:
                row.update(terminal_without_actions=True, action_applies_from_frame=None, ego_control=None, other_control=None, npc_decision=None)
                rows_file.write(json.dumps(row, allow_nan=False) + '\n'); rows_file.flush(); samples.append(row)
                if not contact_covers(missing, captured): raise RuntimeError('Actor unavailable without related contact')
                status = 'collision'; break
            current = snapshot_value(frame, step * dt, states); last_current = current
            applied = {role: control_record(actor.get_control()) for role, actor in actors.items()}
            for role in actors:
                if max(abs(applied[role][key] - previous_controls[role][key]) for key in previous_controls[role]) > 1e-5:
                    atomic_json(out / 'control_readback_failure.json', {'frame': frame, 'role': role, 'applied': applied[role], 'expected': previous_controls[role]})
                    raise RuntimeError('Previous acknowledged control did not apply')
            other_done = current.other_s_m >= p['other_goal_s_m'] and abs(current.other_lateral_m) < .5
            if other_done and other_goal is None: other_goal = step * dt
            goals.update(step * dt, current.ego_s_m, other_goal)
            row.update(executed_snapshot=asdict(current), public_response_sample=asdict(public_history.samples[-1]), applied_controls=applied,
                       ego_progress_m=current.ego_s_m, ego_speed_mps=current.ego_speed_mps,
                       other_progress_m=current.other_s_m, other_lateral_m=current.other_lateral_m, other_speed_mps=current.other_speed_mps,
                       ego_goal_time_s=goals.ego_goal_time_s, other_goal_time_s=other_goal, both_goals_time_s=goals.both_goals_time_s,
                       ego_exit_time_s=goals.exit_reached_time_s, post_completion_observed_s=goals.safety_observation_s(),
                       goal_brake_reason=goals.brake_reason(), control_phase='common_prefix' if handoff.uses_prefix(step) else 'planner')
            if any(captured.values()):
                row.update(terminal_without_actions=True, action_applies_from_frame=None, ego_control=None, other_control=None, npc_decision=None)
                rows_file.write(json.dumps(row, allow_nan=False) + '\n'); rows_file.flush(); samples.append(row); status = 'collision'; break
            agent_control_before = agent_control_state(adapter)
            original_control, proposal, prediction, image, inference_ms = adapter.step(frame, snapshot.timestamp.elapsed_seconds, cfg['sensor_timeout_s'])
            agent_control_after = agent_control_state(adapter)
            if world.get_snapshot().frame != frame: raise RuntimeError('Model inference advanced physical time')
            for role, actor in actors.items():
                after = control_record(actor.get_control())
                if any(after[key] != applied[role][key] for key in applied[role]): raise RuntimeError('Model inference changed applied control')
            inference_times.append(inference_ms)
            if step % 4 == 0: writer.write(image)
            if step in [0, handoff.frame]:
                if not cv2.imwrite(str(out / ('front_' + str(step) + '.png')), image): raise RuntimeError('Evidence image save failed')
            if step == handoff.frame:
                atomic_json(out / 'handoff_state.json', {'step': step, 'time_s': step * dt, 'frame': frame,
                            'executed_snapshot': asdict(current), 'ego': states['ego'], 'other': states['other'],
                            'npc_committed_before_tick': npc.committed, 'prefix_integral': bridge.controller.integral,
                            'prefix_controller': bridge.controller.mode, 'post_handoff_controller': post_mode,
                            'previous_controls': previous_controls})
            decision, other_command, other_controller_state = npc.advance(step, states, origin, yaw)
            if npc.committed and committed is None: committed = step * dt
            in_shared = abs(current.other_lateral_m) < 1.75
            if in_shared and entered is None: entered = step * dt
            if entered is not None and not in_shared and cleared is None: cleared = step * dt
            planning_ms = 0.
            if not handoff.uses_prefix(step) and method != 'native_after_prefix' and proposal is None:
                atomic_json(out / 'proposal_failure.json', {'step': step, 'frame': frame, 'method': method,
                            'proposal_status': adapter.last_proposal_status, 'model_control': original_control})
                raise RuntimeError('Model speed proposal unavailable after PI handoff')
            if handoff.should_plan(step, p['planning_interval_frames']):
                scene = Scene('vehicle_merge', current.ego_s_m, current.ego_speed_mps, current.other_s_m, current.other_lateral_m,
                              current.other_v_s_mps, current.other_v_lateral_mps, p['merge_conflict_s_m'],
                              ego.bounding_box.extent.x, ego.bounding_box.extent.y, other.bounding_box.extent.x, other.bounding_box.extent.y, 0.)
                public = public_history.features(scene.family, scene.conflict_s_m)
                began_plan = time.monotonic(); selected = decide_auxiliary(method, scene, p['planning'], proposal)
                planning_ms = (time.monotonic() - began_plan) * 1000.; planning_times.append(planning_ms); plan_count += 1
                selected_target = selected['target_speed_mps']
                selected_name = selected['selected_candidate'] or 'native_official'
                choices[selected_name] = choices.get(selected_name, 0) + 1
                plans_file.write(json.dumps({'step': step, 'frame': frame, 'scene': asdict(scene), 'method': method,
                    'model_proposal_speed_mps': proposal, 'selected': selected_name, 'planning_ms': planning_ms,
                    'proposal_status': adapter.last_proposal_status, 'shadow_status': selected['status'],
                    'shadow_selected': selected['shadow_selected'], 'public_response_history': public,
                    'options': [option_trace(o) for o in selected['options']]}, allow_nan=False) + '\n'); plans_file.flush()
            in_prefix = handoff.uses_prefix(step)
            if in_prefix or method != 'native_after_prefix':
                target, shared_command, controller_state = bridge.advance(step, current.ego_speed_mps, selected_target,
                            current.ego_s_m, current.ego_lateral_m, states['ego']['rotation_deg'][2], yaw, goals.brake_reason())
            else:
                target, shared_command = None, None
                controller_state = {'mode': 'native_official', 'phase': 'post_handoff'}
            own_command, control_source, override_reason = select_own_control(method, in_prefix, original_control,
                                                                               shared_command, goals.brake_reason())
            commands = {'ego': own_command, 'other': other_command}; delivery = deliver(commands, 'closed_loop')
            row.update(model_control=original_control, model_proposal_speed_mps=proposal, model_prediction=prediction,
                       model_sensor_metadata=adapter.last_sensor_metadata, inference_ms=inference_ms, planning_ms=planning_ms,
                       model_proposal_status=adapter.last_proposal_status, model_prediction_nonfinite=adapter.last_prediction_nonfinite,
                       agent_control_before_step=agent_control_before, agent_control_after_step=agent_control_after,
                       ego_control_source=control_source, control_override_reason=override_reason,
                       ego_target_speed_mps=target, selected_candidate=selected_name, ego_control=own_command, other_control=other_command,
                       ego_controller_state=controller_state, npc_decision=decision, other_controller_state=other_controller_state, control_delivery=delivery,
                       ego_control_at_frame={k: applied['ego'][k] for k in ['steer', 'throttle', 'brake']},
                       other_control_at_frame={k: applied['other'][k] for k in ['steer', 'throttle', 'brake']},
                       world_accelerations_mps2={role: [getattr(actor.get_acceleration(), axis) for axis in 'xyz'] for role, actor in actors.items()},
                       action_applies_from_frame=frame + 1, terminal_without_actions=False)
            row['collisions'] = {r: list(v) for r, v in events.items()}
            if goals.ready() or step == round(p['timeout_sim_s'] / dt) - 1:
                row['final_contact_drain'] = drain_events(events, lambda e: any(e.values()), p['collision_event_drain_timeout_s'])
                row['collisions'] = row['final_contact_drain']['events']
            rows_file.write(json.dumps(row, allow_nan=False) + '\n'); rows_file.flush(); samples.append(row); previous_controls = commands
            if step % 20 == 0: atomic_json(out / 'progress.json', {'stage': 'running', 'step': step, 'time_s': step * dt, 'ego_progress_m': current.ego_s_m, 'method': method, 'post_handoff_controller': post_mode, 'npc_mode': decision['mode']})
            if any(row['collisions'].values()): status = 'collision'; break
            if abs(current.ego_lateral_m) > 3.5: status = 'offroute'; break
            if goals.ready(): status = 'completed'; break
            if time.monotonic() - began > p['timeout_wall_s']: status = 'wall_timeout'; break
        last_events = samples[-1]['collisions']
        result['frozen_response_verification'] = {'status': 'not_used', 'predictor': 'registered_rule_response'}
        result.update(status=status, steps=len(samples), simulation_duration_s=len(samples) * dt,
                      ego_completion=goals.ego_goal_time_s is not None, other_completion=other_goal is not None,
                      ego_goal_time_s=goals.ego_goal_time_s, other_goal_time_s=other_goal, both_goals_time_s=goals.both_goals_time_s,
                      other_start_time_s=committed, other_enter_shared_time_s=entered, other_clear_shared_time_s=cleared,
                      ego_progress_m=last_current.ego_s_m if last_current else None, other_progress_m=last_current.other_s_m if last_current else None,
                      other_lateral_m=last_current.other_lateral_m if last_current else None,
                      collision=bool(any(last_events.values())), collision_events=last_events, min_footprint_clearance_m=minimum,
                      peak_footprint_intersection_area_m2=peak, first_footprint_overlap_step=first_overlap,
                      plan_count=plan_count, candidate_choice_counts=choices,
                      inference_mean_ms=float(np.mean(inference_times)) if inference_times else None,
                      planning_mean_ms=float(np.mean(planning_times)) if planning_times else None,
                      planning_p95_ms=float(np.percentile(planning_times, 95)) if planning_times else None,
                      planner_handoff_step=handoff.frame, ego_prefix_duration_s=handoff.frame * dt, ego_prefix_target_speed_mps=handoff.target_speed_mps,
                      ego_goal_mode=goals.spec.mode, ego_exit_time_s=goals.exit_reached_time_s,
                      post_completion_required_s=goals.spec.safety_tail_s, post_completion_observed_s=goals.safety_observation_s(), wall_duration_s=time.monotonic() - began)
    except Exception:
        result.update(status='infrastructure_failure', error=traceback.format_exc()); raise
    finally:
        primary_error = sys.exc_info()[0] is not None
        if rows_file is not None: rows_file.close()
        if plans_file is not None: plans_file.close()
        if writer is not None: writer.release()
        atomic_json(out / 'summary.json', result); receipt = cleanup(client, carla, owned, adapter)
        if adapter is not None: atomic_json(out / 'model_sensor_cleanup.json', getattr(adapter, 'cleanup_receipt', {'status': 'missing'}))
        atomic_json(out / 'cleanup_receipt.json', receipt); result['resource_cleanup'] = receipt; atomic_json(out / 'summary.json', result)
        atomic_json(out / 'progress.json', {'stage': result['status'], 'steps': len(samples)})
        if receipt['status'] != 'passed' and not primary_error: raise RuntimeError('Resource cleanup failed')
    return result


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--config', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); cfg = json.loads(args.config.read_text()); p = cfg['baseline_protocol']; validate(p, cfg['simulation_dt_s']); sys.path.insert(0, cfg['carla_python'])
    if cfg['capture_inference_gpu'] != p['model_inference']: raise ValueError('GPU inference capture must match the experiment')
    import carla
    import numpy as np
    import cv2
    import torch
    import importlib.metadata
    torch.set_num_threads(cfg['cpu_threads']); client = carla.Client('127.0.0.1', cfg['rpc_port']); client.set_timeout(120); world = client.get_world()
    if not world.get_map().name.endswith(p['map_suffix']): raise RuntimeError('Unexpected map')
    atomic_json(args.out / 'runtime_versions.json', {'python': sys.version, 'numpy': np.__version__, 'opencv': cv2.__version__,
                'carla_client': client.get_client_version(), 'carla_server': client.get_server_version(),
                'gear_field_source': 'Vehicle.get_control().gear', 'model_inference': p['model_inference'],
                **{name: importlib.metadata.version(name) for name in ['torch', 'transformers', 'peft', 'pytorch-lightning']}})
    original = world.get_settings(); settings = world.get_settings(); settings.synchronous_mode = True; settings.fixed_delta_seconds = cfg['simulation_dt_s']
    settings.no_rendering_mode = False; settings.substepping = True; settings.max_substep_delta_time = .01; settings.max_substeps = 10
    world.apply_settings(settings); world.set_weather(carla.WeatherParameters.ClearNoon); results = []
    atomic_json(args.out / 'pilot_summary.json', {'episodes': results, 'completed': 0, 'expected': p['expected_episodes']})
    try:
        for seed, variant, style, mode, method in itertools.product(p['seeds'], p['initial_variants'], p['npc_styles'], p['ego_post_handoff_controllers'], p['methods']):
            effective = {**p, **{k: v for k, v in variant.items() if k != 'id'}}
            name = f'vehicle_merge_s{seed}_v{variant["id"]}_{style["id"]}_{mode}_{method}'
            result = episode(cfg, effective, seed, method, mode, variant['id'], style, args.out / name, client, world, carla, np, cv2)
            result['episode_id'] = name; atomic_json(args.out / name / 'summary.json', result); results.append(result)
            atomic_json(args.out / 'pilot_summary.json', {'episodes': results, 'completed': len(results), 'expected': p['expected_episodes']})
    finally: world.apply_settings(original)


if __name__ == '__main__': main()
