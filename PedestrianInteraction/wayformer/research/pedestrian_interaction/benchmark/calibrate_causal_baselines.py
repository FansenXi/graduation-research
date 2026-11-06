"""Measure every complete two-second causal history in calibration source context."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from causal_baselines import position_history_statistics

WORKER = {}
FIELDS = ['speed', 'early_speed', 'parallel_acceleration', 'turn_rate_radps', 'robust_velocity_disagreement_mps']


def valid_position_histories(times, xy, point_flags, edge_flags, dt_s=.1, tolerance_s=.005):
    n = len(times)
    if n < 21:return np.empty((0, 21, 2)), np.empty(0, dtype=np.int64)
    windows = np.lib.stride_tricks.sliding_window_view(np.asarray(xy), 21, axis=0).transpose(0, 2, 1)
    times = np.asarray(times, dtype=np.int64)
    stamps = np.lib.stride_tricks.sliding_window_view(times, 21)
    wanted = times[20:, None] + np.arange(-20, 1, dtype=np.int64)[None] * round(dt_s * 1e6)
    valid = (np.abs(stamps - wanted) <= round(tolerance_s * 1e6)).all(axis=1) & np.isfinite(windows).all(axis=(1, 2))
    point = np.r_[0, np.cumsum(np.asarray(point_flags) != 0)];edge = np.r_[0, np.cumsum(np.asarray(edge_flags) != 0)]
    last = np.arange(20, n);first = last - 20
    valid &= ((point[last + 1] - point[first]) == 0) & ((edge[last + 1] - edge[first + 1]) == 0)
    return windows[valid], last[valid]


def inspect_clip(entry):
    path = Path(entry['context_path'])
    if digest(path) != entry['context_sha256']:raise ValueError('Calibration context changed')
    with np.load(path, allow_pickle=False) as z:
        ids, t, xy, point, edge = (z[k] for k in ['track_id', 'timestamp_us', 'world_xy', 'point_flags', 'edge_flags'])
    starts = np.r_[0, np.flatnonzero(ids[1:] != ids[:-1]) + 1] if len(ids) else np.empty(0, dtype=np.int64)
    values = [];observations = 0
    for first, last in zip(starts, np.r_[starts[1:], len(ids)]):
        histories, indexes = valid_position_histories(t[first:last], xy[first:last], point[first:last], edge[first:last])
        if not len(indexes):continue
        stats = position_history_statistics(histories)
        values.append(np.column_stack([stats[k] for k in FIELDS]));observations += len(indexes)
    values = np.concatenate(values).astype(np.float32) if values else np.empty((0, len(FIELDS)), dtype=np.float32)
    output = WORKER['output'] / 'statistics' / (entry['clip'].replace('/', '__') + '.npz')
    np.savez_compressed(output, values=values, field_names=np.asarray(FIELDS))
    return dict(clip=entry['clip'], source_role=entry['role'], status='COMPLETE', source_observations=len(t),
                valid_causal_histories=observations, statistics_path=str(output), statistics_sha256=digest(output))


def initialize(output):WORKER['output'] = Path(output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['geometry', 'config', 'output']:parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4);args = parser.parse_args();started = time.time()
    config = json.loads(args.config.read_text());entries = []
    if json.loads((args.geometry / 'summary.json').read_text())['status'] != 'COMPLETE':raise ValueError('Complete geometry required')
    for line in (args.geometry / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] == 'COMPLETE' and row['role'] == 'calibration':entries.append(row)
    args.output.mkdir(parents=True, exist_ok=False);(args.output / 'statistics').mkdir();counts = Counter();shards = []
    with (args.output / 'clips.jsonl').open('x') as log, ProcessPoolExecutor(max_workers=args.workers, initializer=initialize, initargs=(str(args.output),)) as pool:
        for n, row in enumerate(pool.map(inspect_clip, entries, chunksize=1), 1):
            counts.update(source_observations=row['source_observations'], valid_causal_histories=row['valid_causal_histories']);shards.append(row)
            log.write(json.dumps(row) + '\n')
            if n % 50 == 0 or n == len(entries):log.flush();save(args.output / 'status.json', dict(status='RUNNING', completed_clips=n, expected_clips=len(entries), counts=dict(counts)))
    values = []
    for row in shards:
        if digest(Path(row['statistics_path'])) != row['statistics_sha256']:raise ValueError('Causal statistics changed')
        with np.load(row['statistics_path'], allow_pickle=False) as z:values.append(z['values'])
    values = np.concatenate(values);moving = (values[:, 0] >= config['state_rule']['direction_min_speed_mps']) & (values[:, 1] >= config['state_rule']['direction_min_speed_mps'])
    quantiles = [0, .25, .5, .75, .9, .95, .99, 1.]
    calibration = dict(status='FROZEN_FOR_BENCHMARK', version='causal_state_limits_v1_20261030',
        acceleration_limit_mps2=float(np.quantile(np.abs(values[moving, 2]), config['state_rule']['limit_quantile'])),
        turn_rate_limit_radps=float(np.quantile(np.abs(values[moving, 3]), config['state_rule']['limit_quantile'])),
        parameter_scope='All complete quality-checked 2s past windows in calibration source, including source observations outside emitted NPZ anchors',
        complete_histories=len(values), moving_pairs=int(moving.sum()), held_out_contexts_opened=0,
        config_sha256=digest(args.config), geometry_summary_sha256=digest(args.geometry / 'summary.json'))
    if not np.isfinite([calibration['acceleration_limit_mps2'], calibration['turn_rate_limit_radps']]).all():raise ValueError('Invalid full-source rule calibration')
    result = dict(status='COMPLETE', counts=dict(counts), clips=len(shards), moving_pairs=int(moving.sum()),
        field_quantiles={k: np.quantile(values[:, i], quantiles).tolist() for i, k in enumerate(FIELDS)},
        moving_absolute_quantiles={k: np.quantile(np.abs(values[moving, i]), quantiles).tolist() for i, k in enumerate(FIELDS)},
        calibration=calibration, held_out_contexts_opened=0, elapsed_s=time.time() - started)
    save(args.output / 'calibration.json', calibration);save(args.output / 'summary.json', result);save(args.output / 'status.json', result);print(json.dumps(result))


if __name__ == '__main__':main()
