"""Causal common-prefix diagnostics on synthetic, untrusted projections."""
import copy
import json
import math
from pathlib import Path
import sys
import unittest
from unittest.mock import patch


BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH / 'tools'))
from compare_common_prefix import compare_synthetic_prefix


def scope(name):
    return {'schema_version': 'replay_run_scope.v1', 'plan_id': 'plan', 'run_id': name,
            'episode_id': 'episode', 'episode_attempt_id': 'attempt-' + name, 'registry_sha256': 'a' * 64}


def state(actor, frame):
    offset = 0.0 if actor == 'ego' else 5.0
    s = offset + frame * 0.1
    return {'actor_id': actor, 'position_sl_m': [s, 0.0], 'velocity_sl_m': [2.0, 0.0],
            'body_heading_rad': 0.0, 'motion_heading_rad': 0.0,
            'box_vertices_sl_m': [[s-0.5, -0.5], [s+0.5, -0.5], [s+0.5, 0.5], [s-0.5, 0.5]],
            'availability': 'live'}


def controls(actor):
    return ({'throttle': 0.0, 'brake': 1.0, 'hand_brake': False} if actor == 'ego'
            else {'speed_mps': 0.0, 'jump': False, 'direction_sl': [1.0, 0.0]})


def command(side, actor, frame):
    return {'actor_id': actor, 'command_id': f'{side}.{actor}.{frame}', 'plan_id': None, 'intent_id': None,
            'issued_frame': frame, 'apply_frame': frame + 1, 'valid_through_frame': frame + 1,
            'control_type': 'vehicle' if actor == 'ego' else 'walker', 'control_values': controls(actor),
            'saturation': {}}


def fixture(*, boundary=2, last=5, warmup=2):
    actors = ['ego', 'ped']
    plan = {'schema_version': 'synthetic_prefix_plan.v1', 'pair_id': 'pair', 'left_scope': scope('left'),
            'right_scope': scope('right'), 'actor_ids': actors, 'warmup_frames': warmup,
            'boundary_frame': boundary, 'last_frame': last, 'physics_step_ns': 50000000,
            'matching': {'position_m': 0.01, 'speed_mps': 0.01, 'heading_rad': 0.01, 'control': 1e-5}}
    def side(name, native_base):
        rows = []
        for frame in range(-warmup, last + 1):
            states = {actor: state(actor, frame) for actor in actors}
            feedback = {}
            for actor in actors:
                previous = command(name, actor, frame - 1) if frame > 0 else None
                feedback[actor] = {'actor_id': actor, 'frame': frame, 'own_state': copy.deepcopy(states[actor]),
                    'applied_command_id': previous['command_id'] if previous else None,
                    'control_readback': copy.deepcopy(previous['control_values']) if previous else controls(actor),
                    'tracking_error': {}}
            commands = {actor: command(name, actor, frame) for actor in actors} if 0 <= frame < last else {}
            rows.append({'frame': frame, 'native_frame': native_base + frame, 'time_ns': frame * 50000000,
                         'actors': states, 'feedback': feedback, 'commands': commands})
        return {'scope': scope(name), 'frames': rows}
    return plan, side('left', 100), side('right', 500)


def row(side, frame):
    return next(value for value in side['frames'] if value['frame'] == frame)


def change_control(side, frame, actor, key, value):
    row(side, frame)['commands'][actor]['control_values'][key] = value
    row(side, frame + 1)['feedback'][actor]['control_readback'][key] = copy.deepcopy(value)


class CommonPrefixTests(unittest.TestCase):
    def test_spoofed_field_types_are_rejected(self):
        class SpoofValue:
            def __eq__(self, other):
                return True

            def __ne__(self, other):
                return False

        class SpoofString(str):
            pass

        class SpoofEmptyDict(dict):
            def __ne__(self, other):
                return False

        for field in ('plan_schema', 'scope_schema', 'state_actor', 'feedback_actor', 'command_actor',
                      'control_type', 'state_key', 'actor_key', 'matching_key', 'feedback_dict'):
            with self.subTest(field=field):
                plan, left, right = fixture()
                current = row(left, plan['boundary_frame'])
                if field == 'plan_schema':
                    plan['schema_version'] = SpoofValue()
                elif field == 'scope_schema':
                    plan['left_scope']['schema_version'] = SpoofValue()
                elif field == 'state_actor':
                    current['actors']['ego']['actor_id'] = SpoofValue()
                elif field == 'feedback_actor':
                    current['feedback']['ego']['actor_id'] = SpoofValue()
                elif field == 'command_actor':
                    current['commands']['ego']['actor_id'] = SpoofValue()
                elif field == 'control_type':
                    current['commands']['ego']['control_type'] = SpoofValue()
                elif field == 'state_key':
                    state = current['actors']['ego']
                    state[SpoofString('actor_id')] = state.pop('actor_id')
                elif field == 'actor_key':
                    actors = current['actors']
                    actors[SpoofString('ego')] = actors.pop('ego')
                elif field == 'matching_key':
                    plan['matching'][SpoofString('position_m')] = plan['matching'].pop('position_m')
                else:
                    current['actors']['ego'] = None
                    current['feedback']['ego'] = SpoofEmptyDict(current['feedback']['ego'])
                    current['feedback']['ego']['control_readback']['throttle'] = float('nan')
                with self.assertRaises(ValueError):
                    compare_synthetic_prefix(plan, left, right)

    def test_unencodable_frame_and_clock_integers_are_rejected(self):
        for key in ('warmup_frames', 'boundary_frame', 'last_frame', 'physics_step_ns'):
            with self.subTest(plan_field=key):
                plan, left, right = fixture()
                plan[key] = 10 ** 5000
                if key == 'boundary_frame':
                    plan['last_frame'] = plan[key]
                with self.assertRaises(ValueError):
                    compare_synthetic_prefix(plan, left, right)
        for key in ('frame', 'native_frame'):
            with self.subTest(frame_field=key):
                plan, left, right = fixture()
                left['frames'][0][key] = 10 ** 5000
                with self.assertRaises(ValueError):
                    compare_synthetic_prefix(plan, left, right)

    def test_inconsistent_or_missing_state_does_not_bypass_feedback_validation(self):
        for state_case in ('different', 'own_missing', 'world_missing'):
            for corruption in ('nan_readback', 'nested_inf', 'huge_readback', 'invalid_readback',
                               'nan_tracking', 'negative_inf_tracking', 'invalid_tracking', 'nan_frame'):
                with self.subTest(state_case=state_case, corruption=corruption):
                    plan, left, right = fixture()
                    current = row(left, plan['boundary_frame'])
                    feedback = current['feedback']['ego']
                    if state_case == 'different':
                        feedback['own_state']['position_sl_m'][0] += 1.0
                    elif state_case == 'own_missing':
                        feedback['own_state'] = None
                    else:
                        del current['actors']['ego']
                    if corruption == 'nan_readback':
                        feedback['control_readback']['throttle'] = float('nan')
                    elif corruption == 'nested_inf':
                        feedback['control_readback']['throttle'] = [0.0, [float('inf')]]
                    elif corruption == 'huge_readback':
                        feedback['control_readback']['throttle'] = 10 ** 5000
                    elif corruption == 'invalid_readback':
                        feedback['control_readback'] = None
                    elif corruption == 'nan_tracking':
                        feedback['tracking_error']['speed_mps'] = float('nan')
                    elif corruption == 'negative_inf_tracking':
                        feedback['tracking_error']['speed_mps'] = float('-inf')
                    elif corruption == 'invalid_tracking':
                        feedback['tracking_error'] = None
                    else:
                        feedback['frame'] = float('nan')
                    with self.assertRaises(ValueError):
                        compare_synthetic_prefix(plan, left, right)

            plan, left, right = fixture()
            current = row(left, plan['boundary_frame'])
            if state_case == 'different':
                current['feedback']['ego']['own_state']['position_sl_m'][0] += 1.0
            elif state_case == 'own_missing':
                current['feedback']['ego']['own_state'] = None
            else:
                del current['actors']['ego']
            result = compare_synthetic_prefix(plan, left, right)
            self.assertEqual(result['physical_control']['status'], 'unknown')
            json.dumps(result, allow_nan=False)

        plan, left, right = fixture()
        row(right, plan['boundary_frame'])['commands']['ego']['control_values']['throttle'] = 10 ** 5000
        with self.assertRaises(ValueError):
            compare_synthetic_prefix(plan, left, right)

    def test_fixed_limits_match_the_frozen_protocol(self):
        plan, _, _ = fixture()
        protocol = json.loads((BATCH / 'configs/protocol_v2.json').read_text(encoding='utf-8'))
        self.assertEqual(plan['matching'], {key: protocol['matching'][key] for key in plan['matching']})
        self.assertIs(protocol['matching']['require_identical_input_hashes'], True)

    def test_boundary_decision_and_first_command_and_readback_differences(self):
        plan, left, right = fixture()
        change_control(right, 2, 'ego', 'throttle', 0.7)
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['physical_control']['status'], 'matched')
        self.assertEqual((result['physical_control']['first_frame'], result['physical_control']['last_frame'],
                          result['physical_control']['frames_compared']), (-2, 2, 5))
        self.assertEqual((result['branch']['first_command_difference']['status'],
                          result['branch']['first_command_difference']['frame']), ('observed', 2))
        self.assertEqual((result['branch']['first_readback_difference']['status'],
                          result['branch']['first_readback_difference']['frame']), ('observed', 3))
        self.assertEqual((result['branch']['first_command_difference']['field'],
                          result['branch']['first_command_difference']['left']['throttle'],
                          result['branch']['first_command_difference']['right']['throttle']), ('throttle', 0.0, 0.7))
        self.assertEqual(result['branch']['first_readback_difference']['right']['throttle'], 0.7)
        link = result['branch']['first_command_difference']['right_association']
        self.assertEqual((link['command_id'], link['issued_frame'], link['apply_frame'], link['readback_frame'],
                          link['attributed_command_id']), ('right.ego.2', 2, 3, 3, 'right.ego.2'))
        self.assertEqual((link['synthetic_association'], link['command_id_origin'], link['verified_association']),
                         ('matched', 'unknown', 'unknown'))
        self.assertEqual(result['branch']['state_before']['left']['actors'], row(left, 2)['actors'])
        self.assertEqual(result['branch']['input_until_readback'], 'unknown')
        self.assertEqual(result['pair_status'], 'unknown')
        self.assertIs(result['diagnostic_only'], True)
        self.assertIn('model_inputs', result['missing'])
        self.assertIn('control_id_origin', result['missing'])
        json.dumps(result, allow_nan=False)

    def test_thresholds_and_periodic_headings(self):
        plan, left, right = fixture()
        lstate = row(left, -1)['actors']['ped']; rstate = row(right, -1)['actors']['ped']
        lstate['body_heading_rad'] = math.pi - 0.004
        rstate['body_heading_rad'] = -math.pi + 0.004
        rstate['position_sl_m'][0] += 0.009
        rstate['velocity_sl_m'][0] += 0.009
        row(left, -1)['feedback']['ped']['own_state'] = copy.deepcopy(lstate)
        row(right, -1)['feedback']['ped']['own_state'] = copy.deepcopy(rstate)
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'matched')
        rstate['position_sl_m'][0] += 0.003
        row(right, -1)['feedback']['ped']['own_state'] = copy.deepcopy(rstate)
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual((result['status'], result['first_difference']['frame'], result['first_difference']['field']),
                         ('different', -1, 'state.position_sl_m'))

    def test_polygon_rotation_reversal_and_mismatch(self):
        plan, left, right = fixture()
        item = row(right, 1)['actors']['ego']; points = item['box_vertices_sl_m']
        item['box_vertices_sl_m'] = list(reversed(points[2:] + points[:2]))
        row(right, 1)['feedback']['ego']['own_state'] = copy.deepcopy(item)
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'matched')
        item['box_vertices_sl_m'][0][0] += 0.02
        row(right, 1)['feedback']['ego']['own_state'] = copy.deepcopy(item)
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['first_difference']['field'],
                         'state.box_vertices_sl_m')

    def test_missing_motion_heading_is_not_equal_to_known_heading(self):
        plan, left, right = fixture()
        item = row(right, 0)['actors']['ped']; item['motion_heading_rad'] = None
        row(right, 0)['feedback']['ped']['own_state'] = copy.deepcopy(item)
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['first_difference']['field'],
                         'state.motion_heading_rad')

    def test_prefix_command_difference_precedes_next_frame_readback_difference(self):
        plan, left, right = fixture()
        change_control(right, 1, 'ego', 'throttle', 0.1)
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual(result['status'], 'different')
        self.assertEqual((result['first_difference']['frame'], result['first_difference']['field']),
                         (1, 'command.throttle'))

    def test_boundary_state_is_included_even_though_boundary_command_may_differ(self):
        plan, left, right = fixture()
        item = row(right, 2)['actors']['ped']; item['position_sl_m'][0] += 0.02
        row(right, 2)['feedback']['ped']['own_state'] = copy.deepcopy(item)
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual((result['status'], result['first_difference']['frame']), ('different', 2))

    def test_all_states_precede_commands_within_the_same_frame(self):
        plan, left, right = fixture(); change_control(right, 1, 'ego', 'throttle', 0.1)
        item = row(right, 1)['actors']['ped']; item['position_sl_m'][0] += 0.02
        row(right, 1)['feedback']['ped']['own_state'] = copy.deepcopy(item)
        first = compare_synthetic_prefix(plan, left, right)['physical_control']['first_difference']
        self.assertEqual((first['frame'], first['actor_id'], first['field']), (1, 'ped', 'state.position_sl_m'))

    def test_bool_int_and_vector_values_preserve_control_types(self):
        for key, value in (('hand_brake', 0), ('throttle', 0), ('throttle', 0.1)):
            with self.subTest(key=key, value=value):
                plan, left, right = fixture(); change_control(right, 0, 'ego', key, value)
                self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'different')
        plan, left, right = fixture(); change_control(right, 0, 'ped', 'direction_sl', [1.0, 0.0, 0.0])
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'different')

    def test_null_or_inconsistent_warmup_content_is_unknown(self):
        for field in ('actors', 'feedback', 'own_state', 'unavailable', 'inconsistent'):
            with self.subTest(field=field):
                plan, left, right = fixture(); warm = row(right, -1)
                if field in ('actors', 'feedback'):warm[field]['ped'] = None
                elif field == 'own_state':warm['feedback']['ped']['own_state'] = None
                elif field == 'unavailable':
                    warm['actors']['ped']['availability'] = 'unavailable'
                    warm['feedback']['ped']['own_state'] = copy.deepcopy(warm['actors']['ped'])
                else:warm['feedback']['ped']['own_state']['position_sl_m'][0] += 1.0
                result = compare_synthetic_prefix(plan, left, right)
                self.assertEqual(result['physical_control']['status'], 'unknown')
                self.assertEqual(result['pair_status'], 'unknown')

    def test_missing_duplicate_and_out_of_order_frames(self):
        plan, left, right = fixture(); right['frames'] = [item for item in right['frames'] if item['frame'] != -1]
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')
        for change in ('duplicate', 'order'):
            with self.subTest(change=change):
                plan, left, right = fixture()
                if change == 'duplicate':right['frames'].insert(1, copy.deepcopy(right['frames'][0]))
                else:right['frames'][0], right['frames'][1] = right['frames'][1], right['frames'][0]
                with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)

    def test_native_steps_across_warmup_formal_missing_and_readback(self):
        for target in (0, 1):
            with self.subTest(target=target):
                plan, left, right = fixture()
                for item in right['frames']:
                    if item['frame'] >= target:item['native_frame'] += 1
                result = compare_synthetic_prefix(plan, left, right)['physical_control']
                self.assertEqual(result['status'], 'unknown')
                self.assertTrue(any(item['field'] == 'native_frame_step_mismatch' and item['frame'] == target
                                    for item in result['gaps']))
        plan, left, right = fixture(); row(right, -1)['native_frame'] = row(right, -2)['native_frame']
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')
        for shifted in (False, True):
            with self.subTest(missing_middle=True, shifted=shifted):
                plan, left, right = fixture(); right['frames'] = [item for item in right['frames'] if item['frame'] != -1]
                if shifted:
                    for item in right['frames']:
                        if item['frame'] >= 0:item['native_frame'] += 1
                result = compare_synthetic_prefix(plan, left, right)['physical_control']
                self.assertEqual(result['status'], 'unknown')
                self.assertTrue(any(item['field'] == 'episode_frame_gap' for item in result['gaps']))
                self.assertEqual(any(item['field'] == 'native_frame_step_mismatch' for item in result['gaps']), shifted)
        for command_frame in (2, 3):
            with self.subTest(command_frame=command_frame):
                plan, left, right = fixture(); change_control(right, command_frame, 'ego', 'throttle', 0.7)
                for item in right['frames']:
                    if item['frame'] >= command_frame + 1:item['native_frame'] += 1
                result = compare_synthetic_prefix(plan, left, right)
                self.assertEqual(result['physical_control']['status'], 'matched')
                self.assertEqual(result['branch']['first_command_difference']['status'], 'observed')
                self.assertEqual(result['branch']['first_readback_difference']['status'], 'unknown')
                self.assertEqual(result['branch']['first_command_difference']['right_association']['synthetic_association'], 'unknown')

    def test_branch_command_search_stops_at_native_gap(self):
        for side_name in ('left', 'right'):
            for later_difference in (False, True):
                with self.subTest(side=side_name, later_difference=later_difference):
                    plan, left, right = fixture(); target = left if side_name == 'left' else right
                    for item in target['frames']:
                        if item['frame'] >= 3:item['native_frame'] += 1
                    if later_difference:change_control(right, 4, 'ego', 'throttle', 0.7)
                    result = compare_synthetic_prefix(plan, left, right)['branch']
                    self.assertEqual((result['first_command_difference']['status'],
                                      result['first_command_difference']['covered_through']), ('unknown', 2))
                    self.assertEqual(result['first_readback_difference']['status'], 'unknown')
        plan, left, right = fixture(); change_control(right, 4, 'ego', 'throttle', 0.7)
        result = compare_synthetic_prefix(plan, left, right)['branch']
        self.assertEqual((result['first_command_difference']['status'], result['first_command_difference']['frame']),
                         ('observed', 4))

    def test_malformed_and_nonfinite_state_are_rejected(self):
        for value in ([0.0], [True, 0.0], [float('nan'), 0.0], [float('inf'), 0.0], [10**400, 0.0]):
            with self.subTest(value=value):
                plan, left, right = fixture(); item = row(right, -2)['actors']['ego']; item['position_sl_m'] = value
                row(right, -2)['feedback']['ego']['own_state'] = copy.deepcopy(item)
                with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)

    def test_feedback_id_and_command_timing_are_checked(self):
        plan, left, right = fixture(); row(right, 2)['feedback']['ego']['applied_command_id'] = 'forged'
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')
        plan, left, right = fixture(); row(right, 1)['commands']['ego']['apply_frame'] = 7
        with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)
        plan, left, right = fixture(); row(right, 2)['feedback']['ego']['control_readback']['brake'] = 0.5
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')
        plan, left, right = fixture()
        row(right, 1)['commands']['ego']['command_id'] = row(right, 0)['commands']['ego']['command_id']
        with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)
        plan, left, right = fixture(); row(right, -1)['feedback']['ego']['applied_command_id'] = 'unrecorded'
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')

    def test_command_ids_may_match_across_actors_but_not_across_same_actor_frames(self):
        plan, left, right = fixture()
        for side in (left, right):
            for frame in range(plan['last_frame']):
                shared = row(side, frame)['commands']['ego']['command_id']
                row(side, frame)['commands']['ped']['command_id'] = shared
                row(side, frame + 1)['feedback']['ped']['applied_command_id'] = shared
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual(result['status'], 'matched')
        for actor in ('ego', 'ped'):
            link = next(item for item in result['command_readbacks']
                        if item['command_frame'] == 0 and item['actor_id'] == actor)
            self.assertEqual(link['left']['synthetic_association'], 'matched')
        row(right, 1)['commands']['ped']['command_id'] = row(right, 0)['commands']['ped']['command_id']
        with self.assertRaisesRegex(ValueError, 'command id reused'):
            compare_synthetic_prefix(plan, left, right)

    def test_tracking_error_uses_speed_units_and_unknown_units_remain_unknown(self):
        plan, left, right = fixture()
        row(left, 0)['feedback']['ego']['tracking_error'] = {'speed_mps': 0}
        row(right, 0)['feedback']['ego']['tracking_error'] = {'speed_mps': 0.005}
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'matched')
        row(right, 0)['feedback']['ego']['tracking_error']['speed_mps'] = 0.02
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'different')
        row(left, 0)['feedback']['ego']['tracking_error'] = {'unregistered_unit': 0.0}
        row(right, 0)['feedback']['ego']['tracking_error'] = {'unregistered_unit': 0.0}
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')

    def test_empty_initial_readback_has_unknown_availability(self):
        for frame in (-2, 0):
            for empty_sides in ('both', 'right'):
                with self.subTest(frame=frame, empty_sides=empty_sides):
                    plan, left, right = fixture()
                    if empty_sides == 'both':row(left, frame)['feedback']['ego']['control_readback'] = {}
                    row(right, frame)['feedback']['ego']['control_readback'] = {}
                    result = compare_synthetic_prefix(plan, left, right)['physical_control']
                    self.assertEqual(result['status'], 'unknown')
                    self.assertIsNone(result['first_difference'])
                    self.assertTrue(any(item['field'] == 'initial_readback_status_unknown' for item in result['gaps']))

    def test_invalid_scope_or_forged_threshold_cannot_match(self):
        plan, left, right = fixture(); plan['matching']['control'] = 1.0
        with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)
        plan, left, right = fixture(); right['scope']['episode_attempt_id'] = 'other'
        with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)
        plan, left, right = fixture(); plan['right_scope'] = copy.deepcopy(plan['left_scope'])
        with self.assertRaises(ValueError):compare_synthetic_prefix(plan, left, right)

    def test_later_gaps_do_not_erase_complete_prefix_or_invent_first_difference(self):
        plan, left, right = fixture(); row(right, 4)['actors']['ego'] = None
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['physical_control']['status'], 'matched')
        self.assertEqual(result['pair_status'], 'unknown')
        plan, left, right = fixture(); change_control(right, 2, 'ego', 'throttle', 0.7)
        right['frames'] = [item for item in right['frames'] if item['frame'] != 3]
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['branch']['first_command_difference']['frame'], 2)
        self.assertEqual(result['branch']['first_readback_difference']['status'], 'unknown')

    def test_prefix_links_preserve_per_side_ids_and_unknown_source(self):
        plan, left, right = fixture(); result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual(result['first_difference_scope'], 'not_observed')
        link = next(item for item in result['command_readbacks']
                    if item['command_frame'] == 0 and item['actor_id'] == 'ego')
        self.assertEqual((link['left']['command_id'], link['right']['command_id']), ('left.ego.0', 'right.ego.0'))
        for side in ('left', 'right'):
            self.assertEqual((link[side]['issued_frame'], link[side]['apply_frame'], link[side]['readback_frame']), (0, 1, 1))
            self.assertEqual(link[side]['command_id'], link[side]['attributed_command_id'])
            self.assertEqual((link[side]['synthetic_association'], link[side]['verified_association'],
                              link[side]['command_id_origin']), ('matched', 'unknown', 'unknown'))

    def test_earlier_missing_frame_makes_first_difference_only_observed(self):
        plan, left, right = fixture(); right['frames'] = [item for item in right['frames'] if item['frame'] != -2]
        item = row(right, 1)['actors']['ped']; item['position_sl_m'][0] += 0.02
        row(right, 1)['feedback']['ped']['own_state'] = copy.deepcopy(item)
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        self.assertEqual((result['status'], result['first_difference_scope'], result['first_difference']['frame']),
                         ('unknown', 'first_observed', 1))
        plan, left, right = fixture(); right['frames'] = [item for item in right['frames'] if item['frame'] != -2]
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['first_difference_scope'], 'unknown')

    def test_missing_and_mismatched_readback_links_do_not_claim_authentication(self):
        plan, left, right = fixture(); row(right, 1)['feedback']['ego']['applied_command_id'] = 'wrong'
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        link = next(item for item in result['command_readbacks']
                    if item['command_frame'] == 0 and item['actor_id'] == 'ego')['right']
        self.assertEqual((link['synthetic_association'], link['verified_association']), ('different', 'unknown'))
        plan, left, right = fixture(); row(right, 1)['feedback']['ego']['applied_command_id'] = None
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        link = next(item for item in result['command_readbacks']
                    if item['command_frame'] == 0 and item['actor_id'] == 'ego')['right']
        self.assertEqual((link['synthetic_association'], link['verified_association']), ('unknown', 'unknown'))
        plan, left, right = fixture(); row(right, 1)['actors']['ego'] = None
        row(right, 1)['feedback']['ego'] = {}
        result = compare_synthetic_prefix(plan, left, right)['physical_control']
        link = next(item for item in result['command_readbacks']
                    if item['command_frame'] == 0 and item['actor_id'] == 'ego')['right']
        self.assertEqual((link['readback_frame'], link['synthetic_association']), (None, 'unknown'))

    def test_missing_control_or_tracking_fields_are_unknown_not_differences(self):
        for missing in ('readback', 'command', 'tracking'):
            with self.subTest(missing=missing):
                plan, left, right = fixture()
                if missing in ('readback', 'command'):
                    row(right, 1)['feedback']['ego']['control_readback'].pop('brake')
                    if missing == 'command':row(right, 0)['commands']['ego']['control_values'].pop('brake')
                else:row(right, 0)['feedback']['ego']['tracking_error'] = {'speed_mps': 0.0}
                result = compare_synthetic_prefix(plan, left, right)['physical_control']
                self.assertEqual((result['status'], result['first_difference_scope']), ('unknown', 'unknown'))
                self.assertIsNone(result['first_difference'])

    def test_command_difference_does_not_imply_readback_difference(self):
        plan, left, right = fixture(); change_control(right, 2, 'ego', 'throttle', 0.7)
        row(right, 3)['feedback']['ego']['control_readback']['throttle'] = 0.0
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['branch']['first_command_difference']['status'], 'observed')
        self.assertEqual(result['branch']['first_readback_difference']['status'], 'unknown')
        self.assertEqual(result['pair_status'], 'unknown')

    def test_insufficient_branch_and_missing_actor_are_unknown(self):
        plan, left, right = fixture(boundary=2, last=2)
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['branch']['first_command_difference']['status'], 'unknown')
        self.assertEqual(result['branch']['first_readback_difference']['status'], 'unknown')
        plan, left, right = fixture(); row(right, 0)['actors'].pop('ped')
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['physical_control']['status'], 'unknown')
        plan, left, right = fixture(); change_control(right, 2, 'ego', 'throttle', 0.7)
        row(right, 2)['commands'].pop('ped')
        self.assertEqual(compare_synthetic_prefix(plan, left, right)['branch']['first_command_difference']['status'],
                         'unknown')

    def test_no_difference_is_limited_to_the_observed_branch(self):
        plan, left, right = fixture(); result = compare_synthetic_prefix(plan, left, right)
        command_result = result['branch']['first_command_difference']
        readback_result = result['branch']['first_readback_difference']
        self.assertEqual((command_result['status'], command_result['covered_through']), ('not_observed', 4))
        self.assertEqual((readback_result['status'], readback_result['covered_through']), ('not_observed', 5))

    def test_comparison_does_not_open_files(self):
        plan, left, right = fixture()
        with patch('builtins.open', side_effect=AssertionError('unexpected file access')):
            result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['physical_control']['status'], 'matched')
        self.assertEqual(result['pair_status'], 'unknown')


if __name__ == '__main__':
    unittest.main()
