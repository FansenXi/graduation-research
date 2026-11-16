"""Recompute a compact, read-only audit of prior simulated driving traces."""
import argparse
import hashlib
import json
import math
from pathlib import Path

from check_protocol import validate


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def write_new_result(path, result):
    """Create one immutable audit snapshot without replacing a previous run."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        stream.write(json.dumps(result, ensure_ascii=False, indent=2)+'\n')


def close(a, b, tol=1e-5):
    if isinstance(a, bool) or isinstance(b, bool):
        return a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return math.isfinite(a) and math.isfinite(b) and abs(a-b) <= tol
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k], tol) for k in a)
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(close(x, y, tol) for x, y in zip(a, b))
    return a == b


def prefix_snapshot(row, frame, boundary):
    result = {'actors': row['world_frame']['actors']}
    for field in ('per_actor_observations', 'decisions', 'pending_intents', 'active_intents', 'plans'):
        result[field] = row[field].get('ped_01')
    if frame < boundary:
        result['controls'] = {x['actor_id']: x['control_values'] for x in row['issued_commands']}
    return result


def audit_trace(root, item, clock, guard):
    folder = (root / item['path']).resolve()
    if root not in folder.parents:
        raise ValueError('trace path escapes research root')
    trace = folder / 'steps.jsonl'
    summary = json.loads((folder / 'episode_summary.json').read_text(encoding='utf-8'))
    actual_hash = digest(trace)
    expected_hash = summary['artifact_manifest']['steps_sha256']
    if actual_hash != expected_hash:
        raise ValueError('trace hash mismatch')
    errors, previous, count = [], {}, 0
    low_run = 0
    first_stall = terminal_frame = None
    first_decision = frame_78 = None
    low_proposals = actual_stops = native_checks = native_low_brake_checks = command_checks = decision_checks = 0
    max_proposal_error = 0.0
    prefix = []
    normal_crossing_witness = []
    with trace.open(encoding='utf-8') as stream:
        for frame, line in enumerate(stream):
            row = json.loads(line)
            world = row['world_frame']
            count += 1
            if world['frame'] != frame or world['time_ns'] != frame*clock['physics_step_ns']:
                errors.append(f'frame or time mismatch at {frame}')
            for actor, command in previous.items():
                fb = world['feedback'][actor]
                expected = {k: v for k, v in command['control_values'].items()
                            if k != 'gear' or command['control_values'].get('manual_gear_shift')}
                got = fb['control_readback']
                if fb['applied_command_id'] != command['command_id'] or any(k not in got or not close(v, got[k]) for k, v in expected.items()):
                    errors.append(f'control readback mismatch for {actor} at {frame}')
                command_checks += 1
            commands = {c['actor_id']: c for c in row['issued_commands']}
            for cmd in commands.values():
                if cmd['issued_frame'] != frame or cmd['apply_frame'] != frame+1 or cmd['valid_through_frame'] != frame+1:
                    errors.append(f'control timing mismatch at {frame}')
            previous = commands
            result = row['task_result']
            if terminal_frame is None and result.get('termination_reason'):
                terminal_frame = frame
            if item['id'].startswith('B092_') and frame <= item['start']:
                prefix.append(prefix_snapshot(row, frame, item['start']))
            if item['id'].startswith('B096_'):
                for field in ('per_actor_observations', 'features', 'beliefs'):
                    if row[field].get('ped_01') is not None:
                        errors.append(f'nonvisual role channel present: {field} at {frame}')
            ev = row.get('ego_evidence', {}).get('ego', {})
            state = world['actors']['ego']
            speed = math.hypot(*state['velocity_sl_m'])
            proposal = ev.get('model_speed_proposal_mps')
            cmd = commands.get('ego')
            if item['id'] == 'B078_cross_native' and 61 <= frame <= 100:
                def bounds(vertices):
                    s, lateral = zip(*vertices)
                    return [min(s), max(s), min(lateral), max(lateral)]
                ego_box = bounds(state['box_vertices_sl_m'])
                ped = world['actors']['ped_01']
                ped_box = bounds(ped['box_vertices_sl_m'])
                corridor = [ego_box[0], ego_box[1] + guard['corridor_forward_m'],
                            ego_box[2] - guard['corridor_lateral_margin_m'], ego_box[3] + guard['corridor_lateral_margin_m']]
                occupied = (ped_box[1] >= corridor[0] and ped_box[0] <= corridor[1]
                            and ped_box[3] >= corridor[2] and ped_box[2] <= corridor[3])
                normal_crossing_witness.append({'frame': frame, 'ego_speed_mps': speed, 'proposal_mps': proposal,
                    'ego_box_sl_m': ego_box, 'ped_box_sl_m': ped_box, 'ped_velocity_sl_mps': ped['velocity_sl_m'],
                    'ped_currently_intersects_corridor': occupied,
                    'native_control': ev.get('original_control'), 'issued_control': cmd['control_values'] if cmd else None})
            if frame >= item['start'] and (terminal_frame is None or frame < terminal_frame):
                actual_stops += int(speed < guard['speed_stall_below_mps'])
                if isinstance(proposal, (int, float)) and math.isfinite(proposal):
                    low_proposals += int(proposal < guard['proposal_stall_below_mps'])
                    low_run = low_run+1 if proposal < guard['proposal_stall_below_mps'] and speed < guard['speed_stall_below_mps'] else 0
                    if low_run == guard['stall_samples'] and first_stall is None:
                        first_stall = {'first_frame': frame-low_run+1, 'confirmation_frame': frame,
                                       'proposal_mps': proposal, 'speed_mps': speed, 'position_s_m': state['position_sl_m'][0]}
            pred = ev.get('model_prediction') or {}
            wps = pred.get('speed_wps')
            if wps is not None and isinstance(proposal, (int, float)):
                # Frozen official config: carla_fps=20, wp_dilation=1, save_freq=5.
                calc = 2*math.dist(wps[0][0], wps[0][2])
                max_proposal_error = max(max_proposal_error, abs(calc-proposal))
                if abs(calc-proposal) > 1e-5:
                    errors.append(f'proposal recomputation mismatch at {frame}')
            if ev.get('reason') == 'original_control' and cmd:
                native_checks += 1
                if not close(ev['original_control'], cmd['control_values']):
                    errors.append(f'native command mismatch at {frame}')
                if isinstance(proposal, (int, float)) and proposal < guard['proposal_stall_below_mps']:
                    native_low_brake_checks += 1
                    if not close(ev['original_control']['brake'], 1.0):
                        errors.append(f'low proposal did not trigger native brake at {frame}')
            if ev.get('reason') in ('prefix', 'original_control', 'bridge_planned', 'bridge_carry'):
                if ev.get('sensor_native_frame') != world['native_frame']:
                    errors.append(f'sensor/world frame mismatch at {frame}')
            if ev.get('reason') == 'bridge_planned':
                comparisons = ev['comparisons']
                speeds = ev['candidate_speeds_mps']
                if comparisons:
                    paths = []
                    for value in comparisons.values():
                        if set(value['candidates']) != set(speeds):
                            errors.append(f'candidate set mismatch at {frame}')
                        paths.append({key: [p['ego_sl_m'] for p in candidate['prediction']]
                                      for key, candidate in value['candidates'].items()})
                    if any(not close(paths[0], path) for path in paths[1:]):
                        errors.append(f'candidate ego paths differ at {frame}')
                    decision_checks += 1
                expected_action = 'hold' if ev['selection'] == 'proposal' else comparisons[ev['selection']]['selected_action']
                if ev['selected_action'] != expected_action or not close(ev['target_speed_mps'], speeds[expected_action]):
                    errors.append(f'bridge selection mismatch at {frame}')
                sample = {'frame': frame, 'proposal_mps': proposal, 'candidate_speeds_mps': speeds,
                          'selection': ev['selection'], 'selected': ev['selected_action'],
                          'target_mps': ev['target_speed_mps'],
                          'shadow_selected': {k: v['selected_action'] for k, v in comparisons.items()},
                          'original_control': ev.get('original_control'), 'issued_control': cmd['control_values'] if cmd else None,
                          'observed_frame': ev.get('observed_frame')}
                if first_decision is None:
                    first_decision = sample
            if frame == 78 and cmd and item['id'] == 'B079_cross_proposal':
                frame_78 = {'frame': frame, 'speed_mps': speed, 'proposal_mps': proposal,
                            'original_control': ev.get('original_control'), 'issued_control': cmd['control_values']}
    if count != summary['frame_count'] or count != summary['artifact_manifest']['steps_rows']:
        errors.append('frame count mismatch')
    return ({'trace_sha256': actual_hash, 'rows': count, 'outcome': summary['task_outcome'], 'terminal_frame': terminal_frame,
             'control_readbacks_checked': command_checks, 'native_controls_checked': native_checks,
             'native_low_proposal_brake_checks': native_low_brake_checks,
             'common_candidate_decisions_checked': decision_checks, 'max_proposal_recompute_error_mps': max_proposal_error,
             'proposal_below_0_4_frames': low_proposals, 'speed_below_0_1_frames': actual_stops,
             'first_40_frame_joint_stall': first_stall, 'first_bridge_decision': first_decision,
             'normal_crossing_witness_61_100': normal_crossing_witness,
             'frame_78': frame_78, 'errors': errors}, prefix)


def audit(config, research_root, b096_root=None):
    errors = validate(config)
    if errors:
        raise ValueError('; '.join(errors))
    root = Path(research_root).resolve()
    reports, prefixes = {}, {}
    for item in config['historical_traces']:
        try:
            reports[item['id']], prefixes[item['id']] = audit_trace(root, item, config['clock'], config['guard'])
        except (OSError, KeyError, ValueError, TypeError, json.JSONDecodeError) as exc:
            reports[item['id']] = {'errors': [str(exc)], 'unavailable': True}
    pairs = [('B092_continue_30', 'B092_stop_30'), ('B092_continue_30', 'B092_creep_30'),
             ('B092_continue_40', 'B092_yield_40')]
    comparisons = []
    for a, b in pairs:
        x, y = prefixes.get(a, []), prefixes.get(b, [])
        mismatches = []
        if len(x) != 35 or len(y) != 35:
            mismatches.append('missing prefix frames')
        else:
            for frame, (left, right) in enumerate(zip(x, y)):
                for field in left:
                    if not close(left[field], right.get(field), 1e-9):
                        mismatches.append(f'{field} at frame {frame}')
        comparisons.append({'cases': [a, b], 'state_frames': [0, 34], 'command_frames': [0, 33],
                            'mismatches': mismatches, 'model_input_hashes_checked': False})
    role_path = root / 'batches/B092_failure_attribution_20261106/runs/vehicle_branches_v1/raw/cases/continue_3/continue_3/model_inputs/ped_01/000035.json'
    role_check = {'source': str(role_path.relative_to(root)), 'input_class': 'RGB_plus_simulator_local_state'}
    try:
        data = json.loads(role_path.read_text(encoding='utf-8'))
        prompt = data['prompt']
        role_check['prompt_fields_present'] = {key: key in prompt for key in ('sl_m', 'velocity_sl_mps', 'occupied_sl_m')}
        role_check['sha256'] = digest(role_path)
    except (OSError, KeyError, TypeError) as exc:
        role_check['error'] = str(exc)
    b096 = {}
    for version in ('v1', 'v2'):
        path = root / f'batches/B096_pure_visual_carla_20261110/results/physical_memory_{version}.json'
        try:
            data = json.loads(path.read_text(encoding='utf-8'))
            b096[version] = {'sha256': digest(path), 'reported_status': data['status'],
                             'cases': {k: {'outcome': v['outcome'], 'frames': v['frames'], 'steps_sha256': v['steps_sha256'],
                                           'role_images_and_truth_separated': v['role_images_and_truth_separated']}
                                       for k, v in data['cases'].items()},
                             'summary_is_raw_trace': False}
        except (OSError, KeyError) as exc:
            b096[version] = {'error': str(exc)}
    b096_frames = {'status': 'not_supplied', 'cases': {}}
    if b096_root is not None:
        cache = Path(b096_root).resolve()
        b096_frames['status'] = 'passed'
        for version in ('v1', 'v2'):
            for case in ('memory_none', 'memory_recent'):
                key = f'B096_{version}_{case}'
                try:
                    entry, _ = audit_trace(cache, {'id': key, 'kind': 'native', 'start': 34,
                                                   'path': f'{version}/{case}'}, config['clock'], config['guard'])
                    if entry['trace_sha256'] != b096[version]['cases'][case]['steps_sha256']:
                        entry['errors'].append('trace differs from B096 audit summary')
                    b096_frames['cases'][key] = entry
                except (OSError, KeyError, ValueError, TypeError, json.JSONDecodeError) as exc:
                    b096_frames['cases'][key] = {'errors': [str(exc)], 'unavailable': True}
                if b096_frames['cases'][key].get('errors'):
                    b096_frames['status'] = 'failed'
    failed = (any(r.get('errors') for r in reports.values()) or any(p['mismatches'] for p in comparisons)
              or 'error' in role_check or any('error' in x for x in b096.values()) or b096_frames['status'] == 'failed')
    return {'status': 'failed' if failed else 'passed', 'scope': 'historical audit; no new model inference or closed loop',
            'cases': reports, 'b092_prefix': comparisons, 'b092_pedestrian_inputs': role_check,
            'b096_summaries': b096, 'b096_frame_audit': b096_frames}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--research-root', type=Path, required=True)
    parser.add_argument('--b096-root', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    batch = Path(__file__).resolve().parents[1]
    output = args.out.resolve()
    if batch not in output.parents:
        raise ValueError('output must be inside B099')
    if output.exists():
        raise FileExistsError('audit output already exists; use a new run name')
    result = audit(json.loads(args.config.read_text(encoding='utf-8')), args.research_root, args.b096_root)
    result['audit_source_sha256'] = digest(Path(__file__))
    result['protocol_sha256'] = digest(args.config)
    result['protocol_checker_sha256'] = digest(Path(__file__).with_name('check_protocol.py'))
    write_new_result(output, result)
    print(json.dumps({'status': result['status'], 'historical_cases': len(result['cases']),
                      'b096_cases': len(result['b096_frame_audit']['cases']), 'out': str(output)}, ensure_ascii=False))
    return int(result['status'] != 'passed')


if __name__ == '__main__':
    raise SystemExit(main())
