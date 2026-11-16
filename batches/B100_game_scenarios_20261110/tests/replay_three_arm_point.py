"""Replay proposed three-arm timing with frozen code and a synthetic point simulator."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile


BATCH = Path(__file__).resolve().parents[1]
ROOT = BATCH.parents[1]


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def different(left, right, tolerance):
    if set(left) != set(right):
        return True
    for key, value in left.items():
        other = right[key]
        if type(value) is bool or type(other) is bool:
            if type(value) is not type(other) or value != other:
                return True
        elif isinstance(value, (int, float)) and isinstance(other, (int, float)):
            if abs(value - other) > tolerance:
                return True
        elif value != other:
            return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    manifest_path = BATCH / 'configs/preapproach_calibration_manifest_v3.json'
    manifest_raw = manifest_path.read_bytes()
    manifest = json.loads(manifest_raw)
    selected = next(item for item in manifest['runs'] if item['offset_m'] == -3 and item['repeat'] == 1)
    config_path = BATCH / selected['config']
    config_raw = config_path.read_bytes()
    if sha(config_raw) != selected['config_sha256']:
        raise ValueError('calibration input config differs from manifest')
    original = json.loads(config_raw)
    runs_root = BATCH / 'runs'
    runs_root.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='three_arm_point_', dir=runs_root) as temp:
        temp = Path(temp)
        source = temp / 'source/trajectory_game'
        source.mkdir(parents=True)
        for name, expected in manifest['runtime_source']['files'].items():
            raw = subprocess.check_output(['git', 'show', manifest['runtime_source']['commit'] +
                                           ':src/trajectory_game/' + name], cwd=ROOT)
            if sha(raw) != expected:
                raise ValueError('frozen source differs: ' + name)
            (source / name).write_bytes(raw)
        sys.path.insert(0, str(source.parent))
        from trajectory_game.configuration import load_run_spec_bytes, assemble
        from trajectory_game.runtime import EpisodeRunner

        arms, traces = {}, {}
        for arm, target in (('hold', 4.2205), ('slow', 1.5), ('stop', 0.)):
            config = json.loads(json.dumps(original))
            config['resources'].update(backend='point', capture_initial_actor_geometry=False,
                                       output=str(temp / arm))
            config['scene'].update(timeout_frames=800, tail_frames=20, warmup_frames=0)
            config['episodes'] = [{'episode_id': 'point_three_' + arm, 'seed': 1001}]
            ego, ped = config['scene']['actors']
            if ego['actor_id'] != 'ego' or ped['actor_id'] != 'ped_01':
                raise ValueError('unexpected participant layout')
            ego['ego_segments'] = [
                {'from_frame': 0, 'until_frame': 77, 'target_speed_mps': 4.2205},
                {'from_frame': 77, 'until_frame': 237, 'target_speed_mps': target},
                {'from_frame': 237, 'until_frame': 820, 'target_speed_mps': 4.2205}]
            ped['behavior']['decision_start_frame'] = 799
            config_bytes = json.dumps(config, ensure_ascii=False, allow_nan=False).encode('utf-8')
            spec = load_run_spec_bytes(config_bytes, config_path=config_path)
            summary = EpisodeRunner().run(spec, assemble(spec))
            trace_raw = (temp / arm / 'steps.jsonl').read_bytes()
            rows = [json.loads(line) for line in trace_raw.splitlines()]
            traces[arm] = rows
            pedestrians = [row['world_frame']['actors']['ped_01'] for row in rows]
            ego_states = [row['world_frame']['actors']['ego'] for row in rows]
            window = ego_states[67:78]
            b = ego_states[77]
            speed_min = min(row['velocity_sl_m'][0] for row in window)
            speed_max = max(row['velocity_sl_m'][0] for row in window)
            arms[arm] = {
                'task_outcome': summary.task_outcome, 'fault': summary.fault, 'frame_count': summary.frame_count,
                'ped_active_actions': sorted({row['active_intents']['ped_01']['intent']['action'] for row in rows}),
                'ped_max_drift_m': max(math.dist(row['position_sl_m'], pedestrians[0]['position_sl_m'])
                                        for row in pedestrians),
                'branch_s_m': b['position_sl_m'][0], 'branch_velocity_s_mps': b['velocity_sl_m'][0],
                'window_speed_min_mps': speed_min, 'window_speed_max_mps': speed_max,
                'position_window_passed': abs(b['position_sl_m'][0] - 1.5745) <= .5,
                'speed_window_passed': speed_min >= 4.0205 and speed_max <= 4.4205,
                'ego_s_at_237_m': ego_states[237]['position_sl_m'][0] if len(rows) > 237 else None,
                'ego_max_s_m': max(row['position_sl_m'][0] for row in ego_states),
                'first_over_s40_frame': next((row['world_frame']['frame'] for row in rows
                                              if row['world_frame']['actors']['ego']['position_sl_m'][0] > 40), None),
                'trace_sha256': sha(trace_raw)}

        def command(row):
            return next(item for item in row['issued_commands'] if item['actor_id'] == 'ego')['control_values']

        def readback(row):
            return row['world_frame']['feedback']['ego']['control_readback']

        pairs = {}
        for left, right in (('hold', 'slow'), ('hold', 'stop'), ('slow', 'stop')):
            first, second = traces[left], traces[right]
            last = min(len(first), len(second))
            result = {}
            for tolerance in (1e-6, 1e-5):
                result[str(tolerance)] = {
                    'first_command_frame': next((frame for frame in range(77, last - 1)
                        if different(command(first[frame]), command(second[frame]), tolerance)), None),
                    'first_readback_frame': next((frame for frame in range(78, last)
                        if different(readback(first[frame]), readback(second[frame]), tolerance)), None)}
            pairs[left + '_vs_' + right] = result

    report = {'schema_version': 'b100.three_arm_point_timing.v2',
              'scope': 'Synthetic point simulator; fixed rule pedestrian; no CARLA, GPU, model or training.',
              'source_commit': manifest['runtime_source']['commit'],
              'runtime_source_manifest_sha256': manifest['runtime_source']['manifest_sha256'],
              'calibration_manifest_sha256': sha(manifest_raw), 'input_config_sha256': sha(config_raw),
              'initial_s_m': selected['initial_s_m'], 'branch_frame': 77, 'timeout_frames': 800,
              'tail_frames': 20, 'decision_start_frame': 799, 'arms': arms, 'pairwise_differences': pairs,
              'physical_samples': 0, 'gpu_jobs': 0, 'training_jobs': 0}
    with args.out.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(report, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    print(json.dumps({'arms': arms, 'pairwise_differences': pairs}, ensure_ascii=False))


if __name__ == '__main__':
    main()
