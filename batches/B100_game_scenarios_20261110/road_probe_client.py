"""Read static CARLA route geometry before the B100 approach calibration."""
import argparse
import json
import math
from pathlib import Path
import sys

from trajectory_game.carla_support import select_route


BATCH = Path(__file__).resolve().parent


def project_xy(origin, yaw_rad, x, y):
    dx, dy = x - origin[0], y - origin[1]
    return (dx * math.cos(yaw_rad) + dy * math.sin(yaw_rad),
            -dx * math.sin(yaw_rad) + dy * math.cos(yaw_rad))


def _sample(road, carla, origin, yaw, s, lateral):
    x = origin[0] + s * math.cos(yaw) - lateral * math.sin(yaw)
    y = origin[1] + s * math.sin(yaw) + lateral * math.cos(yaw)
    request = carla.Location(x=x, y=y, z=origin[2])
    waypoint = road.get_waypoint(request, project_to_road=True, lane_type=carla.LaneType.Driving)
    result = {'requested_s_m': s, 'requested_l_m': lateral, 'query_world_xyz_m': [x, y, origin[2]]}
    if waypoint is None:
        return dict(result, status='unavailable')
    transform = waypoint.transform
    location, rotation = transform.location, transform.rotation
    along, across = project_xy(origin, yaw, location.x, location.y)
    heading = (rotation.yaw - math.degrees(yaw) + 180.) % 360. - 180.
    return dict(result, status='available', center_s_m=along, center_l_m=across,
                center_world_xyz_m=[location.x, location.y, location.z],
                longitudinal_error_m=along - s, lateral_error_m=across - lateral,
                vertical_error_m=location.z - origin[2], lane_width_m=waypoint.lane_width,
                heading_difference_deg=heading, pitch_deg=rotation.pitch, roll_deg=rotation.roll,
                road_id=waypoint.road_id, section_id=waypoint.section_id, lane_id=waypoint.lane_id,
                is_junction=bool(waypoint.is_junction))


def probe_map(client, protocol, carla):
    expected = protocol['carla_version']
    client_version, server_version = client.get_client_version(), client.get_server_version()
    if client_version != expected or server_version != expected:
        raise ValueError('CARLA client/server version differs from frozen protocol')
    world = client.get_world()
    settings = world.get_settings()
    settings.synchronous_mode = True
    settings.fixed_delta_seconds = protocol['physics_step_ns'] / 1e9
    settings.substepping = True
    settings.max_substep_delta_time = .01
    settings.max_substeps = 10
    world.apply_settings(settings)
    world = client.load_world(protocol['map']['name'], reset_settings=False)
    road = world.get_map()
    if not road.name.endswith('/' + protocol['map']['name']) and road.name != protocol['map']['name']:
        raise ValueError('loaded CARLA map differs from protocol')
    route = select_route(world, protocol['map'], carla)
    start = route[0].transform
    position, rotation = start.location, start.rotation
    origin = (position.x, position.y, position.z)
    yaw = math.radians(rotation.yaw)
    expected_origin = protocol['map']['expected_route_origin_xy_m']
    origin_error = math.dist(origin[:2], expected_origin)
    yaw_error = abs((rotation.yaw - protocol['map']['expected_route_yaw_deg'] + 180.) % 360. - 180.)
    if (origin_error > protocol['map']['route_origin_tolerance_m']
            or yaw_error > protocol['map']['route_yaw_tolerance_deg']):
        raise ValueError('selected route differs from the frozen route signature')
    grid = protocol['regular_samples_m']
    if (any(type(grid[name]) is not int for name in ('first', 'last', 'step'))
            or grid['step'] <= 0 or grid['first'] > grid['last']):
        raise ValueError('invalid sample grid')
    regular = list(range(grid['first'], grid['last'] + 1, grid['step']))
    candidates = [protocol['candidate_center_s_m'] + offset for offset in protocol['candidate_offsets_m']]
    if (len(candidates) != 7 or any(not math.isfinite(value) for value in candidates)
            or len(set(candidates)) != len(candidates)):
        raise ValueError('invalid candidate positions')
    lateral = protocol['query_l_m']
    samples = {name: [_sample(road, carla, origin, yaw, float(s), lateral) for s in values]
               for name, values in (('regular', regular), ('candidates', candidates))}
    library = world.get_blueprint_library()
    walkers = sorted(blueprint.id for blueprint in library.filter(protocol['walker_filter']))
    try:
        vehicle = library.find(protocol['vehicle_blueprint'])
        vehicle_id = vehicle.id
    except (RuntimeError, IndexError):
        vehicle_id = None
    return {
        'schema_version': 'b100.road_probe_result.v1', 'status': 'completed',
        'scope': 'static CARLA road and blueprint metadata; no actors, sensors, model or training',
        'map_name': road.name, 'client_version': client_version, 'server_version': server_version,
        'quality': protocol['carla_quality'], 'physics_step_ns': protocol['physics_step_ns'],
        'route_origin_xyz_m': list(origin), 'route_yaw_deg': rotation.yaw,
        'route_origin_error_m': origin_error, 'route_yaw_error_deg': yaw_error,
        'route_waypoints': len(route), 'samples': samples,
        'vehicle_blueprint_found': vehicle_id, 'first_walker_blueprint': walkers[0] if walkers else None,
        'walker_blueprint_count': len(walkers), 'actor_spawns': 0, 'physical_episodes': 0,
        'model_inference': 0, 'training_runs': 0,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    launch = json.loads(args.config.read_bytes())
    protocol = json.loads((BATCH / 'configs/road_probe_protocol_v1.json').read_bytes())
    if (launch.get('baseline_protocol') != protocol or launch.get('quality') != protocol['carla_quality']
            or launch.get('simulation_dt_s') != protocol['physics_step_ns'] / 1e9):
        raise ValueError('launcher and frozen road protocol differ')
    sys.path.insert(0, launch['carla_python'])
    import carla
    client = carla.Client('127.0.0.1', launch['rpc_port'])
    client.set_timeout(120.)
    result = probe_map(client, protocol, carla)
    target = args.out / 'pilot_summary.json'
    with target.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2, allow_nan=False)
        stream.write('\n')
    print(json.dumps({'status': result['status'], 'map': result['map_name'],
                      'samples': sum(len(values) for values in result['samples'].values())}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
