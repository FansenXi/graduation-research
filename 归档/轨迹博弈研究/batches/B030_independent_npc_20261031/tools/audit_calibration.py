"""Verify raw bytes, physical clocks, controls and all eight calibration profiles."""
import argparse
import csv
import hashlib
import itertools
import json
import math
from pathlib import Path
import sys

BATCH = Path(__file__).resolve().parents[1]
def read(path): return json.loads(path.read_text('utf-8'))
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def lines(path): return [json.loads(line) for line in path.read_text('utf-8').splitlines()]


def near(actual, expected, tolerance=1e-8):
    if isinstance(expected, dict):
        assert set(actual) == set(expected), (set(actual), set(expected))
        for key in expected: near(actual[key], expected[key], tolerance)
    elif isinstance(expected, list):
        assert len(actual) == len(expected)
        for a, b in zip(actual, expected): near(a, b, tolerance)
    elif isinstance(expected, (int, float)) and not isinstance(expected, bool):
        assert math.isfinite(actual) and abs(actual - expected) <= tolerance, (actual, expected, tolerance)
    else: assert actual == expected, (actual, expected)


def receipt(value, actor_id):
    assert value['status'] == 'passed' and value['requested_world_tick'] is False and not value['errors']
    assert value['requests'] == [{'role': 'ego', 'actor_id': actor_id, 'kind': 'vehicle'}]
    assert value['responses'] == [{'role': 'ego', 'requested_actor_id': actor_id, 'actor_id': actor_id, 'error': ''}]


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--run', type=Path, required=True); parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args(); run = args.run.resolve(); args.out.mkdir(exist_ok=False)
    manifest_path = BATCH / 'records/receipts' / run.name / 'raw_manifest.json'; manifest = read(manifest_path)
    for item in manifest:
        path = (run / item['path']).resolve(); assert path.is_relative_to(run)
        assert path.stat().st_size == item['bytes'] and sha(path) == item['sha256'], str(path)
    assert read(run / 'status.json')['stage'] == 'passed'
    cfg = read(run / 'config.json'); p = cfg['baseline_protocol']; dt = p['simulation_dt_s']
    assert cfg['server'] == '10.128.131.169' and cfg['gpu_index'] == 4 and cfg['gpu_uuid'] == 'GPU-2b60ac37-9277-0c8e-3b3a-1a81b9f5b487'
    assert cfg['capture_inference_gpu'] is False and not read(run / 'runtime_versions.json')['model_inference']
    assert read(run / 'runtime_versions.json')['gear_field_source'] == 'Vehicle.get_control().gear'
    gpu = read(run / 'renderer_gpu_attribution.json'); assert gpu and all(v['gpu_uuid'] == cfg['gpu_uuid'] for v in gpu)
    frozen = read(run / 'source_sha256.json'); preflight = read(BATCH / 'records/import_preflight.json')
    for name, digest in frozen.items():
        assert sha(run / 'source' / name) == digest == preflight['source_files'][name]
    sys.path.insert(0, str(run / 'source'))
    from closed_loop import validate
    from measurements import route_projection, CONTROL_FIELDS
    from calibration_reference import Reference, summarize
    from speed_control import SpeedController, Settings
    from trajectory_game.response_rules import target_heading_deg, vehicle_control
    validate(p, dt); pilot = read(run / 'pilot_summary.json'); assert pilot['completed'] == pilot['expected'] == p['expected_episodes'] == 8
    assert len(pilot['episodes']) == 8
    assert {(e['controller'], e['profile_id']) for e in pilot['episodes']} == set(itertools.product(p['controllers'], [x['id'] for x in p['profiles']]))
    reports = []; common_physics = common_initial = None; total = 0
    for proof in pilot['episodes']:
        folder = run / proof['episode_id']; summary = read(folder / 'summary.json'); near(summary, proof)
        assert summary['status'] == 'completed' and not summary['collision_events']
        rows = lines(folder / 'frames.jsonl'); assert len(rows) == summary['steps'] == round(p['duration_s'] / dt)
        near(summary['simulation_duration_s'], len(rows) * dt)
        initial = read(folder / 'initial_state.json'); assert initial['protocol'] == p; actor_id = initial['ego_actor_id']
        physics = read(folder / 'vehicle_physics.json'); assert physics['mass'] > 0 and len(physics['wheels']) == 4
        normalized = {key: initial['state'][key] for key in ('type', 'position_m', 'velocity_mps', 'rotation_deg', 'bounding_box_world_vertices_m')}
        if common_physics is None: common_physics, common_initial = physics, normalized
        near(physics, common_physics); near(normalized, common_initial, 1e-5)
        warm = read(folder / 'warmup.json'); assert len(warm['frames']) == p['warmup_frames'] and not warm['collision_events']
        for value in warm['control_receipts']: receipt(value, actor_id)
        for index, row in enumerate(warm['frames']):
            assert row['step'] == index and row['sensor_frame'] == row['frame']
            if index: assert row['frame'] == warm['frames'][index - 1]['frame'] + 1
            near(row['speed_mps'], math.sqrt(sum(v*v for v in row['state']['velocity_mps'])))
            for key, value in {'throttle': 0., 'brake': 1., 'steer': 0.}.items(): near(row['applied_control'][key], value, 1e-5)
        assert max(r['speed_mps'] for r in warm['frames'][-5:]) <= .05
        controller = SpeedController(summary['controller'], Settings(**{k: v for k, v in p['controller'].items() if k != 'anti_windup'}))
        profile = next(x for x in p['profiles'] if x['id'] == summary['profile_id']); reference = Reference(profile,p)
        extent = initial['vehicle_bounding_box_extent_m']; assert len(extent) == 3 and min(extent) > 0
        previous = {'throttle': 0., 'brake': 1., 'steer': 0.}
        for index, row in enumerate(rows):
            assert row['step'] == index and row['sensor_frame'] == row['frame']
            assert row['frame'] == (rows[index - 1]['frame'] if index else warm['frames'][-1]['frame']) + 1
            near(row['time_s'], index * dt); near(row['sensor_timestamp'], row['world_elapsed_seconds'], 1e-6)
            if index: near(row['world_elapsed_seconds'] - rows[index - 1]['world_elapsed_seconds'], dt, 1e-6)
            assert row['state']['id'] == actor_id and not row['collisions']
            assert set(row['applied_control']) == set(CONTROL_FIELDS)
            assert type(row['applied_control']['gear']) is int
            assert all(type(row['applied_control'][k]) is bool for k in ('reverse', 'hand_brake', 'manual_gear_shift'))
            assert len(row['world_acceleration_mps2']) == 3 and all(math.isfinite(v) for v in row['world_acceleration_mps2'])
            projection = route_projection(row['state'], initial['route_start'], initial['road_yaw_deg']); near(row['projection'], projection)
            target, reference_state = reference.advance(index, projection['speed_mps'], projection['s_m'], extent[0])
            angle = math.radians(initial['road_yaw_deg']); origin = initial['route_start']
            front = max((v[0]-origin[0])*math.cos(angle)+(v[1]-origin[1])*math.sin(angle) for v in row['state']['bounding_box_world_vertices_m'])
            reference_state['physical_bumper_gap_m'] = None if profile['virtual_stop_s_m'] is None else profile['virtual_stop_s_m']-front
            near(row['reference_state'],reference_state);near(row['target_speed_mps'], target)
            command, control_state = controller.advance(projection['speed_mps'], target, dt)
            heading = target_heading_deg(projection['s_m'], projection['lateral_m'], projection['s_m'] + 6., 0., initial['road_yaw_deg'])
            command['steer'] = vehicle_control(projection['speed_mps'], target, row['state']['rotation_deg'][2], heading)['steer']
            near(row['issued_control'], command); near(row['controller_state'], control_state)
            near({k: row['applied_control'][k] for k in previous}, previous, 1e-5)
            receipt(row['control_delivery'], actor_id); assert row['action_applies_from_frame'] == row['frame'] + 1
            previous = command
        drain = rows[-1]['final_contact_drain']; assert drain['world_ticks_requested'] == 0 and not any(drain['events'].values())
        cleaning = read(folder / 'cleanup_receipt.json'); near(cleaning, summary['resource_cleanup'])
        assert cleaning['status'] == 'passed' and cleaning['requested_world_tick'] is False and not cleaning['errors']
        assert set(cleaning['owned_actor_ids']) == {actor_id, initial['camera_actor_id'], initial['collision_sensor_id']}
        assert {r['requested_actor_id'] for r in cleaning['responses']} | set(cleaning['already_absent_actor_ids']) == set(cleaning['owned_actor_ids'])
        near(summary['metrics'], summarize(rows, p, profile))
        from PIL import Image
        for step in [0, round(p['target_step_down_s']/dt), round(p['duration_s']/dt)-1]:
            with Image.open(folder / ('rgb_step_' + str(step) + '.png')) as im: assert list(im.size) == p['image_size']
        assert (folder / 'rgb.mp4').stat().st_size > 1000
        reports.append({'episode_id': proof['episode_id'], 'controller': summary['controller'], 'profile_id': summary['profile_id'], 'target_speed_mps': summary['target_speed_mps'],
                        'frames_sha256': sha(folder / 'frames.jsonl'), 'physics_sha256': sha(folder / 'vehicle_physics.json'),
                        'applied_gear_values': sorted({r['applied_control']['gear'] for r in rows}), **summary['metrics']})
        total += len(rows)
    result = {'status': 'passed', 'run_id': run.name, 'verified_raw_files': len(manifest), 'raw_manifest_sha256': sha(manifest_path),
              'source_files': frozen, 'verified_frames': total, 'verified_episodes': len(reports),
              'checks': ['whole_raw_manifest', 'frozen_sources', 'GPU4_renderer', 'all_eight_cases_and_IDM_references', 'identical_initial_physics',
                         'warmup', 'physical_and_sensor_clocks', 'controller_reconstruction', 'acknowledged_delivery',
                         'next_frame_applied_control', 'gear_and_acceleration', 'metrics', 'RGB_dimensions', 'bounded_cleanup'],
              'episodes': reports}
    (args.out / 'NPC_tracking_audit.json').write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', 'utf-8')
    columns = ['controller', 'profile_id', 'reference_tracking_MAE_mps', 'steady_reference_MAE_mps', 'steady_speed_mean_mps', 'minimum_stopline_bumper_gap_m', 'stopline_overshoot_m', 'final_speed_mps']
    with (args.out / 'NPC_tracking_metrics.csv').open('w', newline='', encoding='utf-8') as file:
        writer = csv.DictWriter(file, columns, extrasaction='ignore'); writer.writeheader(); writer.writerows(reports)
    print(json.dumps({'status': 'passed', 'episodes': len(reports), 'frames': total, 'raw_files': len(manifest)}))


if __name__ == '__main__': main()
