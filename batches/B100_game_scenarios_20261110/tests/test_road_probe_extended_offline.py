"""Synthetic tests for the reference gate and typed comparison."""
import copy
import base64
import json
import subprocess
import unittest
from unittest.mock import patch

import replay_road_probe_offline as probe


def record(s, lateral=0.0):
    return {'requested_s_m': float(s), 'requested_l_m': lateral, 'query_world_xyz_m': [float(s), 0., 0.],
            'status': 'available', 'center_s_m': float(s), 'center_l_m': 0.,
            'center_world_xyz_m': [float(s), 0., 0.], 'longitudinal_error_m': 0.,
            'lateral_error_m': 0., 'vertical_error_m': 0., 'lane_width_m': 3.5,
            'heading_difference_deg': 0., 'pitch_deg': 360., 'roll_deg': 0.,
            'road_id': 516, 'section_id': 0, 'lane_id': 2, 'is_junction': True}


def protocol():
    return {'reference_comparison': {'regular_first_s_m': -9, 'regular_last_s_m': 40, 'count': 50,
            'position_tolerance_m': .001, 'angle_tolerance_deg': .01, 'lane_width_tolerance_m': .001,
            'discrete_fields': ['status', 'road_id', 'section_id', 'lane_id', 'is_junction']},
            'sampling': {'first_s_m': -217, 'last_s_m': 200, 'step_s_m': 1,
                         'regular_count': 418, 'query_l_m': 0., 'critical_s_m': [43.] * 7},
            'road_frame': {'origin_xyz_m': [0., 0., 0.], 'yaw_deg': 0.}}


class OfflineRoadProbeTests(unittest.TestCase):
    def setUp(self):
        self.protocol = protocol()
        self.reference = [record(s) for s in range(-9, 41)]
        self.calls = []

    def sampler(self, road, carla, origin, yaw, s, lateral):
        self.calls.append(s)
        return record(s, lateral)

    def test_exact_reference_allows_registered_grid(self):
        result = probe.query_checked(self.sampler, None, None, self.protocol, self.reference)
        self.assertEqual(result['status'], 'extended_sampled')
        self.assertEqual(len(result['reference_samples']), 50)
        self.assertEqual(len(result['extended_samples']), 418)
        self.assertEqual(len(result['critical_samples']), 7)
        self.assertEqual(self.calls[50], -217.)
        self.assertEqual(self.calls[467], 200.)

    def test_mismatch_in_last_common_point_blocks_all_expanded_queries(self):
        self.reference[-1]['road_id'] = 999
        result = probe.query_checked(self.sampler, None, None, self.protocol, self.reference)
        self.assertEqual(result['status'], 'reference_mismatch')
        self.assertEqual(self.calls, [float(s) for s in range(-9, 41)])
        self.assertIsNone(result['extended_samples'])
        self.assertEqual(result['reference_mismatches'][0]['requested_s_m'], 40)

    def test_tolerances_cyclic_angles_and_typed_flags(self):
        original, modified = record(0), record(0)
        modified['center_s_m'] += .0009
        modified['pitch_deg'] = .005
        rules = self.protocol['reference_comparison']
        self.assertEqual(probe.compare_samples(original, modified, rules), [])
        modified['center_s_m'] += .0002
        modified['is_junction'] = 1
        fields = {item['field'] for item in probe.compare_samples(original, modified, rules)}
        self.assertEqual(fields, {'center_s_m', 'is_junction'})

    def test_missing_unknown_fields_and_nonfinite_numbers_are_mismatches(self):
        original = record(0)
        changed = copy.deepcopy(original)
        del changed['lane_id']
        changed['new_field'] = 12
        changed['center_l_m'] = float('nan')
        fields = {item['field'] for item in probe.compare_samples(original, changed, self.protocol['reference_comparison'])}
        self.assertEqual(fields, {'<keys>', 'center_l_m'})

    def test_unavailable_status_does_not_hide_key_mismatch(self):
        original = record(0)
        changed = {'requested_s_m': 0., 'requested_l_m': 0., 'query_world_xyz_m': [0., 0., 0.],
                   'status': 'unavailable'}
        fields = {item['field'] for item in probe.compare_samples(original, changed, self.protocol['reference_comparison'])}
        self.assertEqual(fields, {'<keys>', 'status'})

    def test_ssh_timeout_returns_failure_receipt(self):
        with patch.object(probe.subprocess, 'run', side_effect=subprocess.TimeoutExpired('ssh', 240)):
            result = probe.remote_result('remote script', {}, 'commit-id', 'source-sha', {'map': 'map-sha'})
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['stage'], 'transport')
        self.assertEqual(result['input_sha256'], {'map': 'map-sha'})
        self.assertIn('TimeoutExpired', result['error'])

    def test_failed_worker_cannot_claim_success(self):
        payload = base64.b64encode(json.dumps({'status': 'extended_sampled', 'stage': 'complete'}).encode()).decode()
        reply = json.dumps({'returncode': 1, 'stdout_b64': payload, 'stderr_b64': ''}).encode()
        response = subprocess.CompletedProcess(['ssh'], 0, stdout=reply, stderr=b'')
        with patch.object(probe.subprocess, 'run', return_value=response):
            result = probe.remote_result('remote script', {}, 'commit-id', 'source-sha', {})
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['stage'], 'worker_exit_validation')


if __name__ == '__main__':
    unittest.main()
