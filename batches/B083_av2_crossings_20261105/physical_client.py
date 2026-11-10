"""Check AV2-derived moving branches in the existing CARLA episode runner."""

import argparse
from copy import deepcopy
from dataclasses import replace
from math import dist, hypot
from pathlib import Path
import sys

from acquire import BATCH, read_json, write_json
from prepare_cases import steps, summarize
from trajectory_game.carla_adapter import CarlaAdapter
from trajectory_game.configuration import assemble, load_run_spec
from trajectory_game.runtime import EpisodeRunner

WALKER_PREROLL_FRAMES = 20
WALKER_VELOCITY_GAIN = 1.0 - 0.63 ** (1.0 / 5.0)
VEHICLE_BRAKE_RELEASE_FRAMES = 5
POSITION_TOLERANCE_M = 0.35
SPEED_TOLERANCE_MPS = 0.5
PAIR_POSITION_TOLERANCE_M = 0.02
PAIR_SPEED_TOLERANCE_MPS = 0.05


class BranchAdapter(CarlaAdapter):
    def __init__(self, resources, clock, target, source_lane_width, lane_width_tolerance):
        super().__init__(resources, clock, driver_view=True)
        self.target = target
        self.source_lane_width = source_lane_width
        self.lane_width_tolerance = lane_width_tolerance
        self.calibration = None

    def tick(self):
        if self.frame == -WALKER_PREROLL_FRAMES:
            walkers = {}
            for key, spec in self.specs.items():
                velocity = self.target[key]['velocity_sl_m']
                speed = hypot(*velocity)
                if spec.kind == 'pedestrian' and speed > 0:
                    walkers[key] = self._control('walker', {'speed_mps': speed,
                        'direction_sl': [value/speed for value in velocity], 'jump': False})
            if walkers:
                self._send(walkers)
        if self.frame == -VEHICLE_BRAKE_RELEASE_FRAMES:
            moving_vehicles = {key: self.carla.VehicleControl() for key, spec in self.specs.items()
                               if spec.kind != 'pedestrian' and hypot(*self.target[key]['velocity_sl_m']) > 0}
            if moving_vehicles:
                self._send(moving_vehicles)
        if self.frame == -1:
            commands = []
            for key, spec in self.specs.items():
                velocity = self.target[key]['velocity_sl_m']
                if spec.kind != 'pedestrian' and hypot(*velocity) > 0:
                    actor = self.actors[key]
                    vx, vy = self._to_world(velocity)
                    command = self.carla.command
                    commands.append(command.ApplyTargetVelocity(actor.id, self.carla.Vector3D(x=vx, y=vy)))
            if commands:
                replies = self.client.apply_batch_sync(commands, False)
                if len(replies) != len(commands) or any(reply.error for reply in replies):
                    raise RuntimeError('CARLA rejected initial velocity commands')
        result = super().tick()
        if result.frame == 0:
            self.calibration = self.read_branch(result)
            self._write('branch_start.json', self.calibration)
        return result

    def read_branch(self, result):
        road = self.world.get_map()
        conflict = self.scene.public_geometry.conflict_s_m
        def lane_at(s):
            wp = road.get_waypoint(self._location(s, 0., 0.), project_to_road=True,
                                   lane_type=self.carla.LaneType.Driving)
            if wp is None:
                return None, None
            return wp.lane_width, self._project((wp.transform.location.x, wp.transform.location.y))

        width, lane_center = lane_at(conflict)
        ego = next(spec.actor_id for spec in self.specs.values() if spec.role == 'ego')
        ego_s = self.target[ego]['position_sl_m'][0]
        _, ego_lane = lane_at(ego_s)
        ego_lane_error = dist(ego_lane, (ego_s, 0.)) if ego_lane else None
        matches_lane = (width is not None and abs(width-self.source_lane_width) <= self.lane_width_tolerance
                        and dist(lane_center, (conflict, 0.)) <= 0.45
                        and ego_lane_error is not None and ego_lane_error <= 0.45)
        actors = {}
        for key, state in result.actors.items():
            position_error = dist(state.position_sl_m, self.target[key]['position_sl_m'])
            velocity_error = dist(state.velocity_sl_m, self.target[key]['velocity_sl_m'])
            actors[key] = {'position_sl_m': state.position_sl_m, 'velocity_sl_mps': state.velocity_sl_m,
                           'position_error_m': position_error, 'velocity_error_mps': velocity_error,
                           'matched': position_error <= POSITION_TOLERANCE_M and velocity_error <= SPEED_TOLERANCE_MPS}
        return {'actors': actors, 'lane_width_m': width, 'source_lane_width_m': self.source_lane_width,
                'lane_center_sl_m': lane_center, 'lane_matched': matches_lane,
                'ego_start_lane_center_error_m': ego_lane_error,
                'matched_source_branch': matches_lane and all(actor['matched'] for actor in actors.values())}


def make_physical(config, launch):
    cfg = deepcopy(config)
    cfg['resources'] = dict({key: launch[key] for key in
                            ('server', 'gpu_index', 'gpu_uuid', 'rpc_port', 'sensor_timeout_s')}, backend='carla')
    cfg['scene']['warmup_frames'] = 60
    dt = cfg['clock']['physics_step_ns'] / 1e9
    targets = {}
    for actor in cfg['scene']['actors']:
        initial = actor['initial_state']
        targets[actor['actor_id']] = deepcopy(initial)
        velocity = initial['velocity_sl_m']
        if actor['kind'] == 'pedestrian':
            lead = dt * sum(1.0 - (1.0-WALKER_VELOCITY_GAIN)**frame
                            for frame in range(1, WALKER_PREROLL_FRAMES+1))
        else:
            lead = dt
        initial['position_sl_m'] = [p-lead*v for p, v in zip(initial['position_sl_m'], velocity)]
        initial['velocity_sl_m'] = [0.0, 0.0]
    return cfg, targets


def run_arm(case, config, launch, output):
    cfg, targets = make_physical(config, launch)
    episode = cfg['episodes'][0]['episode_id']
    path = output / f'{episode}.json'
    write_json(path, cfg)
    spec = load_run_spec(path)
    spec = replace(spec, resources=dict(spec.resources, output=str(output/episode)))
    components = assemble(spec)
    old = components.simulator
    adapter = BranchAdapter(old.resources, spec.clock, targets, case['source_lane_width_m'],
                            launch['baseline_protocol']['lane_width_tolerance_m'])
    components.simulator = adapter
    result = EpisodeRunner().run(spec, components)
    summary = read_json(output/episode/'episode_summary.json')
    if result.fault:
        return {'fault': summary['fault'], 'calibration': adapter.calibration}
    return dict(summarize(steps(output/episode/'steps.jsonl'), summary, cfg), calibration=adapter.calibration)


def pair_calibration(arms):
    hold, slow = (arms[key]['calibration'] for key in ('hold', 'slow'))
    if hold is None or slow is None:
        return None
    deltas = {}
    for key, a in hold['actors'].items():
        b = slow['actors'][key]
        deltas[key] = {'position_delta_m': dist(a['position_sl_m'], b['position_sl_m']),
                       'velocity_delta_mps': dist(a['velocity_sl_mps'], b['velocity_sl_mps'])}
    same_state = all(item['position_delta_m'] <= PAIR_POSITION_TOLERANCE_M
                     and item['velocity_delta_mps'] <= PAIR_SPEED_TOLERANCE_MPS for item in deltas.values())
    return {'deltas': deltas, 'same_initial_state': same_state,
            'qualified': same_state and hold['matched_source_branch'] and slow['matched_source_branch']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    launch = read_json(args.config)
    protocol = launch['baseline_protocol']
    sys.path.insert(0, launch['carla_python'])
    cases = read_json(BATCH / protocol['cases'])['cases']
    output = args.out / 'cases'
    output.mkdir()
    results = []
    for case in cases:
        arms = {arm: run_arm(case, config, launch, output) for arm, config in case['arms'].items()}
        results.append({'case_id': case['case_id'], 'arms': arms, 'calibration': pair_calibration(arms)})
        write_json(args.out / 'pilot_summary.json', {'backend': 'carla', 'cases': results,
                                                  'episodes': sum(len(row['arms']) for row in results)})
    return int(any(arm['fault'] for case in results for arm in case['arms'].values()))


if __name__ == '__main__':
    raise SystemExit(main())
