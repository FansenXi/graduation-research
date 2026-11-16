"""Exercise the prefix diagnostic with actual synthetic point-simulator frames."""
from dataclasses import replace
from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / 'src'), str(ROOT / 'batches/B099_ego_vla_20261110/tools')]
from compare_common_prefix import compare_synthetic_prefix
from test_common_prefix import fixture
from trajectory_game.configuration import load_run_spec
from trajectory_game.contracts import ActuatorCommand
from trajectory_game.point_simulator import PointSimulator
from trajectory_game.recording import _payload


def point_arm(name, spec, scope, boundary, last):
    scene = replace(spec.scene, warmup_frames=2)
    simulator = PointSimulator(spec.clock); world = simulator.reset(scene); rows = []
    try:
        for frame in range(-scene.warmup_frames, last + 1):
            if world.episode_id != scope['episode_id']:
                raise ValueError('point world and synthetic scope episode differ')
            commands = {}
            if 0 <= frame < last:
                for actor in scene.actors:
                    if actor.kind == 'vehicle':
                        values = {'throttle': 0.4 if name == 'right' and frame >= boundary else 0.0,
                                  'brake': 0.0, 'steer': 0.0}
                        kind = 'vehicle'
                    else:
                        values = {'speed_mps': 0.0, 'heading_rad': actor.initial_state.body_heading_rad}
                        kind = 'walker'
                    commands[actor.actor_id] = ActuatorCommand(actor.actor_id, f'{name}.{actor.actor_id}.{frame}',
                        None, None, frame, frame + 1, frame + 1, kind, values, {'reference_speed_mps': 0.0})
            rows.append({'frame': world.frame, 'native_frame': world.native_frame, 'time_ns': world.time_ns,
                         'actors': _payload(world.actors), 'feedback': _payload(world.feedback),
                         'commands': _payload(commands)})
            if frame < last:
                if frame >= 0:simulator.apply_batch(tuple(commands.values()))
                world = simulator.tick()
    finally:
        simulator.close()
    return {'scope': scope, 'frames': rows}


class PointSimulatorPrefixTests(unittest.TestCase):
    def test_actual_point_simulator_branches_are_projected_without_fabricating_initial_readback(self):
        spec = load_run_spec(ROOT / 'batches/B045_modular_mvp_20261102/configs/point_rule_pilot.json')
        plan, _, _ = fixture(); plan['actor_ids'] = sorted(actor.actor_id for actor in spec.scene.actors)
        plan['left_scope']['episode_id'] = plan['right_scope']['episode_id'] = 'unbound'
        left = point_arm('left', spec, plan['left_scope'], plan['boundary_frame'], plan['last_frame'])
        right = point_arm('right', spec, plan['right_scope'], plan['boundary_frame'], plan['last_frame'])
        result = compare_synthetic_prefix(plan, left, right)
        self.assertEqual(result['physical_control']['status'], 'unknown')
        self.assertTrue(any(item['field'] == 'initial_readback_status_unknown'
                            for item in result['physical_control']['gaps']))
        self.assertIsNone(result['physical_control']['first_difference'])
        self.assertEqual(set(result['branch']['state_before']['left']['actors']), {'ego', 'ped_01'})
        self.assertEqual((result['branch']['first_command_difference']['status'],
                          result['branch']['first_command_difference']['frame']), ('observed', 2))
        self.assertEqual((result['branch']['first_readback_difference']['status'],
                          result['branch']['first_readback_difference']['frame']), ('observed', 3))
        link = result['branch']['first_readback_difference']['right_association']
        self.assertEqual((link['command_id'], link['attributed_command_id'], link['synthetic_association'],
                          link['verified_association']), ('right.ego.2', 'right.ego.2', 'matched', 'unknown'))
        self.assertGreater(right['frames'][5]['actors']['ego']['velocity_sl_m'][0],
                           left['frames'][5]['actors']['ego']['velocity_sl_m'][0])
        self.assertEqual((result['pair_status'], result['branch']['input_until_readback']), ('unknown', 'unknown'))


if __name__ == '__main__':unittest.main()
