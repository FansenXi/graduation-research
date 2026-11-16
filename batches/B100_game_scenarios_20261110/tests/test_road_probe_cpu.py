"""Pure CPU checks for the static CARLA road probe."""
import json
import hashlib
from copy import deepcopy
import math
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch


BATCH = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BATCH))
import road_probe_client as probe
import road_probe_collect as collect
import road_probe_dispatch as dispatch


class FakeRoad:
    name = '/Game/Carla/Maps/Town10HD_Opt'

    def get_waypoint(self, location, *, project_to_road, lane_type):
        assert project_to_road and lane_type == 'driving'
        if location.x > 30:
            return None
        point = SimpleNamespace(x=location.x + .1, y=location.y + .2, z=location.z - .3)
        rotation = SimpleNamespace(yaw=10., pitch=1., roll=2.)
        return SimpleNamespace(transform=SimpleNamespace(location=point, rotation=rotation), lane_width=3.5,
                               road_id=12, section_id=3, lane_id=-1, is_junction=False)


class FakeWorld:
    def __init__(self):
        self.settings = SimpleNamespace()
        self.road = FakeRoad()

    def get_settings(self):
        return self.settings

    def apply_settings(self, settings):
        assert settings is self.settings

    def get_map(self):
        return self.road

    def get_blueprint_library(self):
        return SimpleNamespace(filter=lambda pattern: [SimpleNamespace(id='walker.pedestrian.0002'),
                                                        SimpleNamespace(id='walker.pedestrian.0001')],
                               find=lambda name: SimpleNamespace(id=name))


class FakeClient:
    def __init__(self):
        self.world = FakeWorld()

    def get_client_version(self):
        return '0.9.15'

    def get_server_version(self):
        return '0.9.15'

    def get_world(self):
        return self.world

    def load_world(self, name, *, reset_settings):
        assert name == 'Town10HD_Opt' and not reset_settings
        return self.world


class RoadProbeTests(unittest.TestCase):
    def test_projection_preserves_road_axes(self):
        s, lateral = probe.project_xy((1., 2., 3.), math.pi / 2, -2., 7.)
        self.assertAlmostEqual(s, 5.)
        self.assertAlmostEqual(lateral, 3.)

    def test_static_samples_and_missing_waypoints(self):
        protocol = json.loads((BATCH / 'configs/road_probe_protocol_v1.json').read_bytes())
        protocol['map']['expected_route_origin_xy_m'] = [1., 2.]
        protocol['map']['expected_route_yaw_deg'] = 0.
        point = SimpleNamespace(x=1., y=2., z=3.)
        rotation = SimpleNamespace(yaw=0.)
        route = [SimpleNamespace(transform=SimpleNamespace(location=point, rotation=rotation))]
        carla = SimpleNamespace(Location=lambda **kwargs: SimpleNamespace(**kwargs),
                                LaneType=SimpleNamespace(Driving='driving'))
        client = FakeClient()
        with patch.object(probe, 'select_route', return_value=route):
            result = probe.probe_map(client, protocol, carla)
        self.assertEqual((len(result['samples']['regular']), len(result['samples']['candidates'])), (50, 7))
        sample = result['samples']['regular'][0]
        self.assertEqual(sample['status'], 'available')
        self.assertAlmostEqual(sample['lateral_error_m'], .2)
        self.assertEqual(result['samples']['regular'][-1]['status'], 'unavailable')
        self.assertEqual(result['first_walker_blueprint'], 'walker.pedestrian.0001')
        self.assertEqual((result['actor_spawns'], result['model_inference']), (0, 0))
        self.assertTrue(client.world.settings.synchronous_mode)

    def test_route_signature_mismatch_stops_probe(self):
        protocol = json.loads((BATCH / 'configs/road_probe_protocol_v1.json').read_bytes())
        point = SimpleNamespace(x=1., y=2., z=3.)
        route = [SimpleNamespace(transform=SimpleNamespace(location=point, rotation=SimpleNamespace(yaw=0.)))]
        with patch.object(probe, 'select_route', return_value=route):
            with self.assertRaisesRegex(ValueError, 'route'):
                probe.probe_map(FakeClient(), protocol, SimpleNamespace())

    def test_run_id_rejects_paths_and_shell_text(self):
        self.assertEqual(dispatch.checked_run_id('b100_road-01'), 'b100_road-01')
        for invalid in ('../bad', '', 'x;whoami', 'bad/id', 'UPPER'):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                dispatch.checked_run_id(invalid)

    def test_collection_checks_device_and_sample_identity(self):
        protocol_bytes = (BATCH / 'configs/road_probe_protocol_v1.json').read_bytes()
        protocol = json.loads(protocol_bytes)
        run_id = 'synthetic_road_01'
        cfg = json.loads((BATCH / 'configs/road_probe_server169.json').read_bytes())
        cfg['remote_root'] += '/jobs/' + run_id
        frozen = {'source_commit': 'a' * 40, 'deployed_sha256': {'one': 'b' * 64}}
        point = SimpleNamespace(x=protocol['map']['expected_route_origin_xy_m'][0],
                                y=protocol['map']['expected_route_origin_xy_m'][1], z=0.)
        rotation = SimpleNamespace(yaw=protocol['map']['expected_route_yaw_deg'])
        route = [SimpleNamespace(transform=SimpleNamespace(location=point, rotation=rotation))]
        carla = SimpleNamespace(Location=lambda **kwargs: SimpleNamespace(**kwargs),
                                LaneType=SimpleNamespace(Driving='driving'))
        with patch.object(probe, 'select_route', return_value=route):
            result = probe.probe_map(FakeClient(), protocol, carla)
        encode = lambda value: json.dumps(value).encode('utf-8')
        artifacts = {'job_status': encode({'stage': 'passed'}), 'deployed_manifest': encode(frozen['deployed_sha256']),
                     'result': encode(result), 'renderer': encode([{'gpu_uuid': dispatch.GPU, 'pid': 41}]),
                     'run_status': encode({'stage': 'passed'}), 'run_manifest': encode(frozen['deployed_sha256']),
                     'run_config': encode(dict(cfg, baseline_protocol=protocol))}
        names = {'result': 'pilot_summary.json', 'renderer': 'renderer_gpu_attribution.json',
                 'run_status': 'status.json', 'run_manifest': 'source_sha256.json', 'run_config': 'config.json'}
        receipt = dict(run_id=run_id, remote_root=cfg['remote_root'], source_commit=frozen['source_commit'],
                       deployed_sha256=frozen['deployed_sha256'], status='passed', launcher_exit_code=0,
                       output_sha256={name: hashlib.sha256(artifacts[key]).hexdigest() for key, name in names.items()})
        artifacts['receipt'] = encode(receipt)
        with patch.object(dispatch, 'frozen_files', return_value=(cfg, frozen, {})), \
             patch.object(dispatch, 'committed_file', return_value=protocol_bytes):
            self.assertEqual(collect.verify(run_id, artifacts)['status'], 'passed')
            artifacts['renderer'] = encode([{'gpu_uuid': 'another GPU', 'pid': 41}])
            receipt['output_sha256']['renderer_gpu_attribution.json'] = hashlib.sha256(artifacts['renderer']).hexdigest()
            artifacts['receipt'] = encode(receipt)
            with self.assertRaisesRegex(ValueError, 'GPU attribution'):
                collect.verify(run_id, artifacts)
            artifacts['renderer'] = encode([{'gpu_uuid': dispatch.GPU, 'pid': 41}])
            receipt['output_sha256']['renderer_gpu_attribution.json'] = hashlib.sha256(artifacts['renderer']).hexdigest()
            result['samples']['candidates'][0]['requested_s_m'] += 1
            artifacts['result'] = encode(result)
            receipt['output_sha256']['pilot_summary.json'] = hashlib.sha256(artifacts['result']).hexdigest()
            artifacts['receipt'] = encode(receipt)
            with self.assertRaisesRegex(ValueError, 'sample position'):
                collect.verify(run_id, artifacts)

    def test_geometry_rejects_consistent_receipt_for_invalid_samples(self):
        protocol = json.loads((BATCH / 'configs/road_probe_protocol_v1.json').read_bytes())
        point = SimpleNamespace(x=protocol['map']['expected_route_origin_xy_m'][0],
                                y=protocol['map']['expected_route_origin_xy_m'][1], z=0.)
        rotation = SimpleNamespace(yaw=protocol['map']['expected_route_yaw_deg'])
        route = [SimpleNamespace(transform=SimpleNamespace(location=point, rotation=rotation))]
        carla = SimpleNamespace(Location=lambda **kwargs: SimpleNamespace(**kwargs),
                                LaneType=SimpleNamespace(Driving='driving'))
        with patch.object(probe, 'select_route', return_value=route):
            result = probe.probe_map(FakeClient(), protocol, carla)
        collect.verify_geometry(result, protocol)
        for mutation in ('origin', 'query', 'projection', 'missing', 'nan'):
            altered = deepcopy(result)
            sample = altered['samples']['candidates'][0]
            if mutation == 'origin':
                altered['route_origin_xyz_m'][0] += 1.
            elif mutation == 'query':
                sample['query_world_xyz_m'][1] += 1.
            elif mutation == 'projection':
                sample['center_s_m'] += 1.
            elif mutation == 'missing':
                del sample['lane_width_m']
            else:
                sample['requested_s_m'] = float('nan')
            with self.subTest(mutation=mutation), self.assertRaises(ValueError):
                collect.verify_geometry(altered, protocol)
        with self.assertRaisesRegex(ValueError, 'nonfinite JSON'):
            collect.strict_json(b'{"x":NaN}')
        with self.assertRaisesRegex(ValueError, 'nonfinite JSON'):
            collect.strict_json(b'{"extra":1e999}')
        with self.assertRaisesRegex(ValueError, 'duplicate JSON'):
            collect.strict_json(b'{"x":1,"x":2}')


if __name__ == '__main__':
    unittest.main()
