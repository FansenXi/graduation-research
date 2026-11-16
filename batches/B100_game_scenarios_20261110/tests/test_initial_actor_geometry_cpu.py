"""CPU checks of initial actor geometry and its opt-in configuration."""
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace as NS
import unittest

from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.configuration import _validate, load_run_spec


ROOT = Path(__file__).resolve().parents[3]
CONFIG = ROOT / 'batches/B045_modular_mvp_20261102/configs/point_rule_pilot.json'


def vector(x, y, z):
    return NS(x=x, y=y, z=z)


def rotation(roll, pitch, yaw):
    return NS(roll=roll, pitch=pitch, yaw=yaw)


class Box:
    def __init__(self):
        self.location = vector(.1, .2, .3)
        self.extent = vector(2., 1., .8)
        self.rotation = rotation(0., 0., 10.)

    def get_world_vertices(self, transform):
        assert transform.location.x == 5.
        return [vector(5. + x, 6. + y, 7. + z) for x in (-2., 2.) for y in (-1., 1.) for z in (-.8, .8)]


class Actor:
    def __init__(self, actor_id=41, type_id='vehicle.example'):
        self.id = actor_id
        self.type_id = type_id
        self.bounding_box = Box()

    def get_transform(self):
        return NS(location=vector(5., 6., 7.), rotation=rotation(1., 2., 3.))


class World:
    def __init__(self, frames=(17, 17)):
        self.frames = iter(frames)

    def get_snapshot(self):
        return NS(frame=next(self.frames))


def adapter_fixture():
    adapter = CarlaAdapter({'capture_initial_actor_geometry': True}, clock=None)
    adapter.world = World()
    adapter.native = 17
    adapter.frame = 0
    adapter.actors = {'ego': Actor(), 'ped': Actor(42, 'walker.example')}
    return adapter


class InitialActorGeometryTests(unittest.TestCase):
    def test_actor_geometry_preserves_native_coordinates_and_identity(self):
        result = adapter_fixture()._capture_initial_actor_geometry()
        self.assertEqual((result['episode_frame'], result['native_frame']), (0, 17))
        actor = result['actors']['ego']
        self.assertEqual((actor['actor_id'], actor['blueprint_id']), (41, 'vehicle.example'))
        self.assertEqual(actor['world_position_xyz_m'], [5., 6., 7.])
        self.assertEqual(actor['world_rotation_roll_pitch_yaw_deg'], [1., 2., 3.])
        self.assertEqual(actor['box_local_center_xyz_m'], [.1, .2, .3])
        self.assertEqual(actor['box_local_extent_xyz_m'], [2., 1., .8])
        self.assertEqual(len(actor['box_world_vertices_xyz_m']), 8)
        self.assertIn([3., 5., 6.2], actor['box_world_vertices_xyz_m'])
        self.assertEqual(result['actors']['ped']['actor_id'], 42)

    def test_changed_frame_duplicate_actor_and_bad_geometry_fail(self):
        adapter = adapter_fixture()
        adapter.world = World((17, 18))
        with self.assertRaisesRegex(ValueError, 'frame changed'):
            adapter._capture_initial_actor_geometry()
        adapter = adapter_fixture()
        adapter.actors['ped'].id = 41
        with self.assertRaisesRegex(ValueError, 'identity'):
            adapter._capture_initial_actor_geometry()
        adapter = adapter_fixture()
        adapter.actors['ego'].bounding_box.extent.z = float('nan')
        with self.assertRaisesRegex(ValueError, 'nonfinite'):
            adapter._capture_initial_actor_geometry()
        adapter = adapter_fixture()
        adapter.actors['ego'].bounding_box.extent.z = 0.
        with self.assertRaisesRegex(ValueError, 'positive'):
            adapter._capture_initial_actor_geometry()

    def test_geometry_is_explicit_boolean_and_carla_only(self):
        adapter = CarlaAdapter({}, clock=None)
        self.assertFalse(adapter.resources.get('capture_initial_actor_geometry', False))
        with self.assertRaisesRegex(ValueError, 'must be boolean'):
            CarlaAdapter({'capture_initial_actor_geometry': 'true'}, clock=None)
        original = load_run_spec(CONFIG)
        _validate(original)
        for value in (True, 'true', 1):
            changed = replace(original, resources=dict(original.resources, capture_initial_actor_geometry=value))
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'capture_initial_actor_geometry'):
                _validate(changed)


if __name__ == '__main__':
    unittest.main()
