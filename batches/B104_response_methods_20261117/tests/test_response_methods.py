from dataclasses import asdict, replace
from pathlib import Path
import json
import math
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from response_methods import (Box, Pedestrian, Snapshot, Candidate, Track, Branch, Config,
                              compare, continuous_clearance, assess_distribution,
                              arbitrate_brake, _response, _cost)


def candidate(name, boxes, feasible=True):
    return Candidate(name, 'ep1', 'ego', 22, 5, boxes, feasible)


def track(name, boxes):
    return Track(name, 'ep1', 22, 5, boxes)


def branch(probability, tracks):
    return Branch(probability, 'ep1', 22, 5, tracks)


def fixture():
    initial_ego = Box(0., 0., 1., .7)
    snapshot = Snapshot('ep1', 'obs1', 20, 21, 22, 22, 'synthetic_cpu', 'complete', 'tracked',
                        (Pedestrian('ped', Box(8., 3., .3, .3), 0., 0.),), 4., 'ego', initial_ego)
    hold = candidate('hold', tuple(Box(float(i), 0., 1., .7) for i in range(5)))
    slow = candidate('slow', (hold.boxes[0], hold.boxes[1], hold.boxes[2],
                              Box(2.5, 0., 1., .7), Box(2.75, 0., 1., .7)))
    stop = candidate('stop', (hold.boxes[0],) * 5)
    return snapshot, (hold, slow, stop), Config()


class ResponseComparisonTest(unittest.TestCase):
    def test_frozen_synthetic_configuration_matches_defaults(self):
        path = Path(__file__).resolve().parents[1] / 'configs' / 'synthetic_defaults.json'
        self.assertEqual(json.loads(path.read_text(encoding='utf-8')), asdict(Config()))

    def test_shared_prediction_is_identical_and_conditioned_prediction_differs(self):
        snapshot, candidates, config = fixture()
        result = compare(snapshot, candidates, 'hold', config)
        self.assertEqual(result['status'], 'synthetic_only')
        shared = result['methods']['shared_response']['candidates']
        conditioned = result['methods']['candidate_response']['candidates']
        self.assertEqual(shared['hold']['prediction'], shared['slow']['prediction'])
        self.assertNotEqual(conditioned['hold']['prediction'], conditioned['slow']['prediction'])
        for method in result['methods'].values():
            self.assertEqual(set(method['candidates']), {'hold', 'slow', 'stop'})
            for candidate in method['candidates'].values():
                self.assertAlmostEqual(sum(b.probability for b in candidate['prediction']), 1.)
                self.assertEqual(candidate['upstream_feasible'], True)

    def test_hazard_uses_only_candidate_prefix_up_to_delay(self):
        snapshot, candidates, config = fixture()
        a = _response(snapshot, candidates[0], config)
        b = _response(snapshot, candidates[1], config)
        # The two paths agree through index 2; a one-step delay makes the
        # first three event probabilities independent of their later suffix.
        for i in range(3):
            self.assertEqual(a[i].probability, b[i].probability)
        self.assertNotEqual(a[3].probability, b[3].probability)

    def test_early_start_uses_prior_when_history_precedes_decision(self):
        snapshot, candidates, config = fixture()
        config = replace(config, response_delay_steps=4)
        fast = _response(snapshot, candidates[0], config)
        stopped = _response(replace(snapshot, ego_speed_mps=0.), candidates[0], config)
        for i in range(3):
            self.assertEqual(fast[i].probability, stopped[i].probability)
        self.assertNotEqual(fast[3].probability, stopped[3].probability)

    def test_final_frame_start_and_never_start_have_distinct_event_labels(self):
        snapshot, candidates, config = fixture()
        prediction = _response(snapshot, candidates[0], config)
        last_start, never = prediction[-2].tracks[0], prediction[-1].tracks[0]
        self.assertEqual(last_start.boxes, never.boxes)
        self.assertEqual(last_start.start_status, 'start')
        self.assertEqual(last_start.start_frame, 42)
        self.assertEqual((never.start_status, never.start_frame), ('no_start', None))

    def test_onset_has_no_crossing_displacement_at_start_grid_point(self):
        snapshot, candidates, config = fixture()
        path = _response(snapshot, candidates[0], config)[0].tracks[0].boxes
        self.assertEqual(path[1], path[0])
        self.assertNotEqual(path[2], path[1])

    def test_small_observed_drift_is_not_discarded(self):
        snapshot, candidates, config = fixture()
        person = replace(snapshot.pedestrians[0], vs=-.1)
        branches = _response(replace(snapshot, pedestrians=(person,)), candidates[2], config)
        self.assertLess(branches[-1].tracks[0].boxes[-1].s, person.box.s)

    def test_wait_cost_uses_speed_not_distance_per_grid_cell(self):
        snapshot, candidates, config = fixture()
        config = replace(config, stride_frames=1, walking_speed_mps=.1)
        c = replace(candidates[2], stride_frames=1, boxes=(candidates[2].boxes[0],) * 6)
        first = _response(snapshot, c, config)[0]
        weighted = replace(first, probability=1.)
        costs, _ = _cost(c, (weighted,), config)
        self.assertAlmostEqual(costs['wait'], config.wait_weight / 5.)

    def test_wait_threshold_is_invariant_to_position_translation(self):
        snapshot, candidates, config = fixture()
        values = []
        for position in (0., 8., 100.):
            person = replace(snapshot.pedestrians[0], box=replace(snapshot.pedestrians[0].box, s=position), vs=.05)
            sample = replace(snapshot, pedestrians=(person,))
            c = replace(candidates[2], boxes=(candidates[2].boxes[0],) * 21)
            waiting = replace(_response(sample, c, config)[-1], probability=1.)
            values.append(_cost(c, (waiting,), config)[0]['wait'])
        for value in values:
            self.assertAlmostEqual(value, config.wait_weight)

    def test_observation_failures_produce_stop_request(self):
        snapshot, candidates, config = fixture()
        cases = ((replace(snapshot, coverage='unknown'), 'coverage_not_complete'),
                 (replace(snapshot, target_status='lost', pedestrians=()), 'target_lost'),
                 (replace(snapshot, target_status='tracked', pedestrians=()), 'target_status_inconsistent'),
                 (replace(snapshot, source='simulator_geometry'), 'synthetic_input_required'),
                 (replace(snapshot, capture_frame=10), 'stale_observation'),
                 (replace(snapshot, available_frame=23), 'invalid_observation_timing_or_identity'))
        for sample, expected in cases:
            with self.subTest(expected=expected):
                result = compare(sample, candidates, 'hold', config)
                self.assertEqual(result['reason'], expected)
                self.assertEqual(result['fallback'], 'request_stop_preserve_native_brake')
                self.assertNotIn('methods', result)

    def test_clear_synthetic_coverage_has_empty_valid_distribution(self):
        snapshot, candidates, config = fixture()
        result = compare(replace(snapshot, pedestrians=(), target_status='clear'), candidates, 'hold', config)
        for method in result['methods'].values():
            for row in method['candidates'].values():
                self.assertEqual(row['risk'], 0.)
                self.assertIsNone(row['branch_risks'][0]['minimum_clearance_m'])

    def test_multiple_or_moving_people_are_not_silently_treated_as_clear(self):
        snapshot, candidates, config = fixture()
        p = snapshot.pedestrians[0]
        multi = replace(snapshot, pedestrians=(p, replace(p, actor_id='another')))
        moving = replace(snapshot, pedestrians=(replace(p, vl=1.),))
        self.assertEqual(compare(multi, candidates, 'hold', config)['reason'], 'multiple_pedestrians_not_supported')
        self.assertEqual(compare(moving, candidates, 'hold', config)['reason'], 'response_rule_requires_waiting_pedestrian')

    def test_no_upstream_feasible_candidate_requests_stop(self):
        snapshot, candidates, config = fixture()
        result = compare(snapshot, tuple(replace(c, upstream_feasible=False) for c in candidates), 'hold', config)
        for method in result['methods'].values():
            self.assertIsNone(method['selected'])
            self.assertEqual(method['fallback'], 'request_stop_preserve_native_brake')

    def test_mismatched_initial_states_or_missing_reference_are_rejected(self):
        snapshot, candidates, config = fixture()
        wrong = replace(candidates[1], boxes=(Box(9., 0., 1., .7),) + candidates[1].boxes[1:])
        self.assertEqual(compare(snapshot, (candidates[0], wrong), 'hold', config)['reason'],
                         'candidate_grid_or_reference_mismatch')
        self.assertEqual(compare(snapshot, candidates, 'missing', config)['reason'],
                         'candidate_grid_or_reference_mismatch')

    def test_foreign_identity_and_time_grid_are_rejected(self):
        snapshot, candidates, config = fixture()
        for change in ({'episode_id': 'foreign'}, {'actor_id': 'foreign'},
                       {'decision_frame': 23}, {'stride_frames': 4}):
            changed = replace(candidates[1], **change)
            self.assertEqual(compare(snapshot, (candidates[0], changed), 'hold', config)['status'], 'unavailable')
        shifted = tuple(replace(c, boxes=tuple(replace(b, s=b.s + 100.) for b in c.boxes)) for c in candidates)
        self.assertEqual(compare(snapshot, shifted, 'hold', config)['status'], 'unavailable')

    def test_huge_invalid_number_requests_stop(self):
        snapshot, candidates, config = fixture()
        self.assertEqual(compare(replace(snapshot, ego_speed_mps=10**400), candidates, 'hold', config)['status'], 'unavailable')
        self.assertEqual(compare(snapshot, candidates, 'hold', replace(config, physics_step_s=10**400))['status'], 'unavailable')


class RiskTest(unittest.TestCase):
    def test_low_probability_danger_is_not_discarded(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 2)
        safe = track('ped', (Box(9., 0., .2, .2),) * 2)
        dangerous = track('ped', (safe.boxes[0], Box(0., 0., .2, .2)))
        result = assess_distribution(ego, (branch(.999, (safe,)), branch(.001, (dangerous,))), {'ped': safe.boxes[0]}, .5)
        self.assertAlmostEqual(result['risk'], .001)
        self.assertEqual([x['unsafe'] for x in result['branches']], [False, True])

    def test_joint_branch_is_counted_once_even_with_two_people_at_multiple_times(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 3)
        p1 = track('p1', (Box(0., 0., .2, .2),) * 3)
        p2 = track('p2', (Box(0., 0., .2, .2),) * 3)
        result = assess_distribution(ego, (branch(.2, (p1, p2)), branch(.8, (p1, p2))), {'p1': p1.boxes[0], 'p2': p2.boxes[0]}, .5)
        self.assertAlmostEqual(result['risk'], 1.)

    def test_crossing_between_samples_is_a_breach(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 2)
        pedestrian = track('ped', (Box(0., -3., .2, .2), Box(0., 3., .2, .2)))
        self.assertEqual(continuous_clearance(ego.boxes[0], ego.boxes[1], *pedestrian.boxes), 0.)
        self.assertEqual(assess_distribution(ego, (branch(1., (pedestrian,)),), {'ped': pedestrian.boxes[0]}, .5)['risk'], 1.)

    def test_diagonal_closest_approach_between_samples(self):
        ego = Box(0., 0., .5, .5)
        start = Box(4., 0., .5, .5)
        end = Box(0., 4., .5, .5)
        self.assertAlmostEqual(continuous_clearance(ego, ego, start, end), math.sqrt(2.))

    def test_tangency_counts_as_risk_despite_roundoff(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 2)
        pedestrian = track('ped', (Box(2.2, 0., .7, .2),) * 2)
        result = assess_distribution(ego, (branch(1., (pedestrian,)),), {'ped': pedestrian.boxes[0]}, .5)
        self.assertEqual(result['risk'], 1.)

    def test_distribution_must_be_complete_and_not_normalized_silently(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 2)
        p = track('ped', (Box(3., 0., .2, .2),) * 2)
        for branches in ((branch(.99, (p,)),), (branch(math.nan, (p,)),),
                         (branch(1., ()),), (branch(1., (p, p)),),
                         (branch(1., (replace(p, boxes=(p.boxes[0],)),)),),
                         (branch(1., (replace(p, actor_id=[]),)),),
                         (branch(1., (replace(p, episode_id='foreign'),)),),
                         (branch(1., (replace(p, decision_frame=23),)),),
                         (replace(branch(1., (p,)), stride_frames=4),)):
            with self.subTest(branches=branches), self.assertRaises(ValueError):
                assess_distribution(ego, branches, {'ped': p.boxes[0]}, .5)

    def test_prediction_must_start_at_the_estimated_actor_state(self):
        ego = candidate('x', (Box(0., 0., 1., .5),) * 2)
        observed = Box(8., 0., .2, .2)
        fabricated = track('ped', (Box(9., 0., .2, .2),) * 2)
        with self.assertRaises(ValueError):
            assess_distribution(ego, (branch(1., (fabricated,)),), {'ped': observed}, .5)


class BrakeTest(unittest.TestCase):
    def test_native_brake_is_never_weakened(self):
        native = {'throttle': 0., 'brake': 1., 'steer': .3, 'gear': 1, 'reverse': False,
                  'hand_brake': False, 'manual_gear_shift': False}
        auxiliary = {'throttle': .8, 'brake': .291, 'steer': -.2}
        actual = arbitrate_brake(native, auxiliary, feedback_verified=True)['control']
        self.assertEqual(actual['brake'], 1.)
        self.assertEqual(actual['throttle'], 0.)
        self.assertEqual(actual['steer'], .3)
        self.assertEqual(actual['gear'], 1)

    def test_auxiliary_can_increase_braking_and_invalid_input_preserves_native(self):
        native = {'throttle': .4, 'brake': 0., 'steer': .1, 'gear': 1, 'reverse': False,
                  'hand_brake': False, 'manual_gear_shift': False}
        auxiliary = {'throttle': .3, 'brake': .8, 'steer': 0.}
        self.assertEqual(arbitrate_brake(native, auxiliary, feedback_verified=True)['control']['brake'], .8)
        self.assertEqual(arbitrate_brake(native, auxiliary, feedback_verified=True)['control']['throttle'], 0.)
        invalid = dict(auxiliary, brake=10**400)
        self.assertEqual(arbitrate_brake(native, invalid)['control'], native)
        conflict = dict(native, brake=.2)
        self.assertEqual(arbitrate_brake(conflict, auxiliary, feedback_verified=True)['control'], conflict)

    def test_unverified_or_reverse_control_cannot_engage(self):
        native = {'throttle': 0., 'brake': 0., 'steer': 0., 'gear': 0, 'reverse': False,
                  'hand_brake': False, 'manual_gear_shift': False}
        auxiliary = {'throttle': .8, 'brake': 0., 'steer': 0.}
        self.assertEqual(arbitrate_brake(native, auxiliary)['control'], native)
        for changed in (dict(native, reverse=True), dict(native, hand_brake=True),
                        dict(native, manual_gear_shift=True, gear=-1)):
            self.assertEqual(arbitrate_brake(changed, auxiliary, feedback_verified=True)['control'], changed)


if __name__ == '__main__':
    unittest.main()
