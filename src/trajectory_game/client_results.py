"""Validate registered client result shapes without claiming research success."""
from __future__ import annotations

import math
import re


def _same_json_value(left, right):
    """Compare serialized values without Python's bool/int or int/float equivalence."""
    if type(left) is not type(right):
        return False
    if type(left) is dict:
        return (all(type(key) is str for key in left) and left.keys() == right.keys()
                and all(_same_json_value(left[key], right[key]) for key in left))
    if type(left) is list:
        return len(left) == len(right) and all(_same_json_value(a, b) for a, b in zip(left, right))
    if type(left) is float:
        return (math.isfinite(left) and math.isfinite(right) and left == right
                and (left != 0.0 or math.copysign(1.0, left) == math.copysign(1.0, right)))
    return type(left) in (str, int, bool, type(None)) and left == right


def _validate_b103_binding(returned, recorded, validation, diagnostic_terminal):
    """Recheck the client's summary binding, without authenticating its origin."""
    if (type(returned) is not dict or type(recorded) is not dict
            or not all(type(key) is str for key in returned) or returned.keys() != recorded.keys()
            or type(validation) is not dict
            or validation.get('status') != 'passed'):
        raise ValueError('B103 runner and recorded summary binding is missing')
    runner_artifact, disk_artifact = returned.get('artifact_manifest'), recorded.get('artifact_manifest')
    if (type(runner_artifact) is not dict or type(disk_artifact) is not dict
            or not all(type(key) is str for key in runner_artifact)
            or disk_artifact.keys() != runner_artifact.keys() | {'steps_rows', 'steps_sha256'}
            or any(not _same_json_value(returned[key], recorded[key])
                   for key in returned if key != 'artifact_manifest')
            or any(not _same_json_value(value, disk_artifact[key])
                   for key, value in runner_artifact.items())):
        raise ValueError('B103 runner and recorded summary fields differ')
    terminal = validation.get('terminal')
    count, reason = recorded.get('frame_count'), recorded.get('task_outcome')
    digest = disk_artifact.get('steps_sha256')
    if (type(terminal) is not dict or type(diagnostic_terminal) is not dict
            or not _same_json_value(terminal, diagnostic_terminal) or terminal.get('status') != 'passed'
            or type(count) is not int or count <= 0 or reason not in ('complete', 'timeout')
            or type(disk_artifact.get('steps_rows')) is not int or disk_artifact['steps_rows'] != count
            or type(disk_artifact.get('last_world_frame')) is not int or disk_artifact['last_world_frame'] != count - 1
            or type(terminal.get('frame_count')) is not int or terminal['frame_count'] != count
            or type(terminal.get('last_frame')) is not int or terminal['last_frame'] != count - 1
            or terminal.get('reason') != reason or not isinstance(digest, str)
            or re.fullmatch(r'[0-9a-f]{64}', digest) is None or terminal.get('steps_sha256') != digest):
        raise ValueError('B103 summary binding and terminal evidence differ')


def _finite_number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _validate_b103_pedestrian_execution(protocol, diagnostic, arms, frames):
    """Recheck both arms' reported movement evidence against the frozen protocol."""
    config = protocol.get('pedestrian_execution')
    expected = {'activation_delay_frames': 5, 'readback_deadline_frames': 10,
                'motion_window_steps': 20, 'min_control_speed_mps': 0.1,
                'min_actual_speed_mps': 0.1, 'min_displacement_m': 0.1}
    if (not isinstance(config, dict) or set(config) != set(expected)
            or protocol['clock']['physics_step_ns'] != 50_000_000
            or any(type(config.get(key)) is not int or config[key] != value
                   for key, value in expected.items() if type(value) is int)
            or any(not _finite_number(config.get(key)) or config[key] != value
                   for key, value in expected.items() if type(value) is float)):
        raise ValueError('B103 pedestrian execution protocol is incomplete or unregistered')
    evidence = diagnostic.get('pedestrian_execution')
    common_last = diagnostic.get('preset_intent_common_last_frame')
    if (not isinstance(evidence, dict) or set(evidence) != set(arms)
            or type(common_last) is not int or common_last != min(frames) - 2):
        raise ValueError('B103 pedestrian execution or common coverage is missing')
    first_intents = []
    evidence_fields = {'status', 'reason', 'actor_id', 'proceed_proposal_frame', 'proceed_intent_id',
                       'activation_frame', 'activation_intent_id', 'command_frame', 'command_id',
                       'command_intent_id', 'readback_frame', 'readback_command_id', 'readback_speed_mps',
                       'window_first_frame', 'window_last_frame', 'observed_through_frame',
                       'peak_speed_mps', 'max_displacement_m', 'terminal_reason'}
    for arm, count in zip(arms, frames):
        item, result = evidence[arm], diagnostic['arms'][arm]
        if (not isinstance(item, dict) or set(item) != evidence_fields
                or item.get('status') != 'passed' or item.get('reason') != 'criteria_met'
                or item.get('actor_id') != 'ped_01'):
            raise ValueError('B103 pedestrian execution was not observed')
        names = ('proceed_proposal_frame', 'activation_frame', 'command_frame', 'readback_frame',
                 'window_first_frame', 'window_last_frame', 'observed_through_frame')
        if any(type(item.get(name)) is not int for name in names):
            raise ValueError('B103 pedestrian execution frame is missing')
        proposal, activation, command, readback, first, last, observed = (item[name] for name in names)
        if (not protocol['pedestrian_start_frame'] <= proposal <= common_last
                or type(result.get('first_pedestrian_proceed_proposal_frame')) is not int
                or result['first_pedestrian_proceed_proposal_frame'] != proposal
                or activation != proposal + config['activation_delay_frames']
                or command < activation or readback != command + 1
                or readback > activation + config['readback_deadline_frames']
                or first != readback or last != first + config['motion_window_steps']
                or observed != last or last >= count
                or item.get('terminal_reason') != result.get('terminal_reason')):
            raise ValueError('B103 pedestrian execution timing or terminal state differs')
        first_motion = result.get('first_pedestrian_movement_frame')
        if type(first_motion) is not int or not 0 <= first_motion <= last:
            raise ValueError('B103 pedestrian motion summary differs from the observation window')
        intent = item.get('proceed_intent_id')
        command_id = item.get('command_id')
        if (not isinstance(intent, str) or not intent.strip()
                or item.get('activation_intent_id') != intent or item.get('command_intent_id') != intent
                or not isinstance(command_id, str) or not command_id.strip()
                or item.get('readback_command_id') != command_id):
            raise ValueError('B103 pedestrian execution identities differ')
        first_intents.append((proposal, intent))
        speed, peak, distance = (item.get(key) for key in
                                 ('readback_speed_mps', 'peak_speed_mps', 'max_displacement_m'))
        if (not all(_finite_number(value) for value in (speed, peak, distance))
                or speed <= config['min_control_speed_mps'] or peak <= config['min_actual_speed_mps']
                or distance < config['min_displacement_m']):
            raise ValueError('B103 pedestrian execution did not reach the motion thresholds')
    if first_intents[0] != first_intents[1]:
        raise ValueError('B103 pedestrian execution contradicts the shared intent sequence')


def _b103_summary(summary, protocol):
    arms = protocol.get('arms')
    branch = protocol.get('branch_frame')
    start = protocol.get('pedestrian_start_frame')
    clock = protocol.get('clock')
    if (arms != ['hold', 'gentle_deceleration'] or type(branch) is not int or branch < 0
            or type(start) is not int or start < branch or not isinstance(clock, dict)
            or type(clock.get('physics_step_ns')) is not int or clock['physics_step_ns'] <= 0):
        raise ValueError('B103 frozen protocol is incomplete')
    diagnostic = summary.get('pair_diagnostic')
    if (summary.get('status') != 'passed' or summary.get('execution_status') != 'completed'
            or not isinstance(diagnostic, dict) or summary.get('formal_pair_verified') is not False
            or summary.get('research_effect_measured') is not False):
        raise ValueError('B103 execution or pair diagnostic is incomplete')
    state = diagnostic.get('status')
    if (state != 'observed_unauthenticated' or summary.get('pair_diagnostic_status') != state
            or diagnostic.get('formal_pair_verified') is not False
            or diagnostic.get('preset_nonresponse_diagnostic') != 'same_intent_sequence'):
        raise ValueError('B103 pair diagnostic did not reach an accepted observed state')
    cases = summary.get('cases')
    windows, contacts = diagnostic.get('windows'), diagnostic.get('contacts')
    arm_results, terminals = diagnostic.get('arms'), diagnostic.get('terminal_evidence')
    if (not isinstance(cases, list) or len(cases) != len(arms)
            or not all(isinstance(case, dict) and case.get('arm') == arm for case, arm in zip(cases, arms))
            or any(not isinstance(value, dict) or set(value) != set(arms)
                   for value in (windows, contacts, arm_results, terminals))):
        raise ValueError('B103 arm, window, contact, or terminal evidence is incomplete')
    required_checks = {'speed_window', 'position', 'lateral', 'heading', 'pedestrian_stationary',
                       'pedestrian_wait_intent', 'no_contacts'}
    frames = []
    for arm, case in zip(arms, cases):
        record = case.get('summary')
        window, contact, result, terminal = windows[arm], contacts[arm], arm_results[arm], terminals[arm]
        _validate_b103_binding(case.get('runner_summary'), record, case.get('summary_validation'), terminal)
        if (case.get('cleanup_confirmed') is not True or not isinstance(record, dict)
                or record.get('episode_id') != arm or 'fault' not in record or record['fault'] is not None
                or not isinstance(window, dict) or window.get('status') != 'passed'
                or not isinstance(window.get('checks'), dict) or set(window['checks']) != required_checks
                or any(value is not True for value in window['checks'].values())
                or type(window.get('contact_events')) is not int or window['contact_events'] != 0
                or not isinstance(contact, dict) or contact.get('status') != 'none'
                or contact.get('observed_kinds') != [] or not isinstance(result, dict)
                or not isinstance(terminal, dict) or terminal.get('status') != 'passed'):
            raise ValueError('B103 arm fault, cleanup, window, contact, or terminal evidence is invalid')
        count, reason = record.get('frame_count'), record.get('task_outcome')
        artifact = record.get('artifact_manifest')
        if (type(count) is not int or count <= start + 5 or reason not in ('complete', 'timeout')
                or not isinstance(artifact, dict) or not isinstance(record.get('clock'), dict)
                or type(record['clock'].get('physics_step_ns')) is not int
                or record['clock']['physics_step_ns'] != clock['physics_step_ns']
                or type(result.get('frames')) is not int or result['frames'] != count
                or result.get('terminal_reason') != reason
                or contact.get('terminal_reason') != reason or terminal.get('reason') != reason
                or terminal.get('frame_count') != count or terminal.get('last_frame') != count - 1
                or artifact.get('last_world_frame') != count - 1 or artifact.get('steps_rows') != count
                or artifact.get('steps') != 'steps.jsonl' or artifact.get('backend') != 'carla'):
            raise ValueError('B103 arm summary, terminal state, or frame count differs')
        if reason == 'timeout' and (type(protocol.get('timeout_frames')) is not int
                                    or count - 1 != protocol['timeout_frames']):
            raise ValueError('B103 timeout frame differs from protocol')
        steps_hash = artifact.get('steps_sha256')
        if (not isinstance(steps_hash, str) or re.fullmatch(r'[0-9a-f]{64}', steps_hash) is None
                or terminal.get('steps_sha256') != steps_hash):
            raise ValueError('B103 recorded step digest differs')
        cleanup = artifact.get('cleanup')
        if not isinstance(cleanup, dict):
            raise ValueError('B103 cleanup evidence is missing')
        owned, destroyed = cleanup.get('owned_actor_ids'), cleanup.get('destroyed_actor_ids')
        if (cleanup.get('errors') != [] or type(cleanup.get('world_ticks_requested')) is not int
                or cleanup['world_ticks_requested'] != 0 or not isinstance(owned, list) or not owned
                or not isinstance(destroyed, list) or not all(isinstance(x, str) and x for x in owned + destroyed)
                or len(owned) != len(set(owned)) or len(destroyed) != len(set(destroyed))
                or set(owned) != set(destroyed)):
            raise ValueError('B103 actor cleanup evidence is incomplete')
        frames.append(count)
    _validate_b103_pedestrian_execution(protocol, diagnostic, arms, frames)
    command = diagnostic.get('first_command_difference_frame')
    readback = diagnostic.get('first_readback_difference_frame')
    distance = diagnostic.get('pedestrian_position_difference_max_m')
    if (type(command) is not int or type(readback) is not int or command < branch
            or readback < command + 1 or command >= min(frames) - 1 or readback >= min(frames)
            or not _finite_number(distance) or distance < 0):
        raise ValueError('B103 command, readback, or pedestrian evidence is invalid')
    return {'format': 'b103_carla_pilot_summary.v1', 'execution_status': 'passed',
            'diagnostic_status': state, 'formal_pair_verified': False}


def validate_summary(summary, protocol):
    if not isinstance(summary, dict) or not isinstance(protocol, dict):
        raise ValueError('client summary or protocol is not an object')
    if summary.get('schema') == 'b103_carla_pilot_summary.v1':
        return _b103_summary(summary, protocol)
    if 'schema' in summary:
        raise ValueError('client summary schema is not registered')
    if summary.get('backend') == 'carla' and 'cases' in summary:
        scenarios, cases = protocol.get('scenarios'), summary.get('cases')
        if (summary.get('status') != 'passed' or not isinstance(scenarios, list) or not scenarios
                or not isinstance(cases, list) or len(cases) != len(scenarios)):
            raise ValueError('B096 case execution is incomplete')
        for scenario, case in zip(scenarios, cases):
            if (not isinstance(scenario, dict) or not isinstance(case, dict)
                    or not isinstance(scenario.get('name'), str) or case.get('name') != scenario['name']
                    or 'fault' not in case or case['fault'] is not None
                    or not isinstance(case.get('result'), dict)):
                raise ValueError('B096 case result is missing, faulted, or out of protocol order')
        return {'format': 'b096_carla_cases', 'execution_status': 'passed',
                'diagnostic_status': 'not_reported', 'formal_pair_verified': False}
    if 'status' in summary and 'episodes' in summary:
        if (summary.get('status') != 'passed' or 'fault' not in summary or summary['fault'] is not None
                or not isinstance(summary.get('episodes'), list) or not summary['episodes']
                or not all(isinstance(item, dict) for item in summary['episodes'])):
            raise ValueError('core CLI episode execution is incomplete or faulted')
        return {'format': 'core_cli_episodes', 'execution_status': 'passed',
                'diagnostic_status': 'not_reported', 'formal_pair_verified': False}
    if all(key in summary for key in ('completed', 'expected', 'episodes')):
        completed, expected, episodes = summary['completed'], summary['expected'], summary['episodes']
        if (type(completed) is not int or type(expected) is not int or expected <= 0
                or completed != expected or not isinstance(episodes, list) or len(episodes) != expected
                or not all(isinstance(item, dict) for item in episodes)):
            raise ValueError('legacy method loop episode execution is incomplete')
        return {'format': 'legacy_method_loop', 'execution_status': 'passed',
                'diagnostic_status': 'not_reported', 'formal_pair_verified': False}
    raise ValueError('client summary format is not registered')
