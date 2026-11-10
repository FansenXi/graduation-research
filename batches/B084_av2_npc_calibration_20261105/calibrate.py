"""Compare a source-derived NPC speed profile on fixed AV2 scenarios."""

import argparse
import csv
from hashlib import sha256
import io
import json
from pathlib import Path
import sys

import numpy as np
from pyarrow.parquet import read_table

BATCH = Path(__file__).resolve().parent
ROOT = BATCH.parents[1]


def read(path):
    return json.loads(path.read_bytes())


def causal_speed(cache, record, source, fit_window_s, dt_s):
    data = (cache / record['relative_path']).read_bytes()
    if sha256(data).hexdigest() != record['sha256']:
        raise ValueError('AV2 track bytes differ from the acquisition receipt')
    table = read_table(io.BytesIO(data), columns=['track_id', 'timestep', 'position_x', 'position_y']).to_pandas()
    last = source['source_frame']
    first = last - round(fit_window_s/dt_s)
    track = table[(table['track_id'] == source['npc_track_id']) &
                  (table['timestep'].between(first, last))].sort_values('timestep')
    if track['timestep'].tolist() != list(range(first, last+1)):
        return None
    time = (track['timestep'].to_numpy() - (first+last)/2) * dt_s
    position = track[['position_x', 'position_y']].to_numpy()
    velocity = time @ (position - position.mean(axis=0)) / (time @ time)
    return float(np.linalg.norm(velocity))


def tune(aggregate, protocol, kind, speed, base, limit):
    if speed is None:
        return {'status': 'insufficient_av2_history', 'selected_speed_mps': base}
    edges = np.asarray(aggregate['config']['speed_edges_mps'])
    centers = (edges[:-1] + edges[1:]) * 0.5
    index = int(np.clip(np.searchsorted(edges, speed, side='right')-1, 0, len(centers)-1))
    hist = np.asarray(aggregate['joint_histograms'][f'fit/{kind}']).reshape(aggregate['hist_shape'])
    counts = hist[index].sum(axis=(0, 2))
    allowed = (centers >= protocol['moving_min_mps']) & (centers <= limit)
    support = int(counts[allowed].sum())
    result = {'causal_av2_speed_mps': round(speed, 4), 'source_speed_bin_mps': edges[index:index+2].tolist(),
              'supported_transitions': support, 'original_speed_mps': base, 'speed_limit_mps': limit}
    if support < protocol['min_support']:
        return dict(result, status='insufficient_fit_support', selected_speed_mps=base)
    median = float(centers[allowed][np.searchsorted(np.cumsum(counts[allowed]), support/2)])
    weight = protocol['internal_weight']
    return dict(result, status='calibrated', internal_median_bin_center_mps=median,
                selected_speed_mps=round((1-weight)*base+weight*median, 4))


def event_reference(path):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        return [{key: row[key] for key in ('kind', 'metric', 'n', 'q10', 'q50', 'q90')}
                for row in csv.DictReader(stream)
                if row['stratum'] == 'multi_frame_supported'
                and row['metric'] in ('future/robust_speed_mps', 'comparison/net_heading_change_deg')]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--run-dir', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    if args.out.exists():
        parser.error('Use a new result path')
    protocol = read(BATCH / 'configs/protocol.json')
    base = ROOT / 'batches' / protocol['av2_batch']
    sys.path.insert(0, str(base))
    from acquire import write_json
    from prepare_cases import make_pair, run_pair, scene_kind

    point = read(base / protocol['point_result'])
    manifest = read(base / protocol['av2_manifest'])
    records = {item['scenario_id']: item['files']['tracks'] for item in manifest['scenarios']}
    original_protocol = read(base / 'configs/protocol.json')
    aggregate_path, event_path = (ROOT / protocol[key] for key in ('internal_aggregate', 'internal_events'))
    aggregate = read(aggregate_path)
    if aggregate['source_states_exported'] is not False:
        raise ValueError('NPC calibration requires an aggregate-only source')
    args.run_dir.mkdir(parents=True, exist_ok=False)
    results = []
    for item in point['cases']:
        source, case = item['source'], item['case_id']
        kind = scene_kind(source)
        pair = make_pair(source, original_protocol, f'{case}_calibrated')
        motion = pair['hold']['scene']['actors'][1]['motion']
        current = causal_speed(args.cache, records[source['scenario_id']], source,
                               aggregate['config']['fit_velocity_window_s'], original_protocol['dt_s'])
        profile = tune(aggregate, protocol, kind, current, motion['desired_speed_mps'], motion['max_speed_mps'])
        for cfg in pair.values():
            npc = cfg['scene']['actors'][1]
            npc['motion']['desired_speed_mps'] = profile['selected_speed_mps']
            npc['behavior']['candidate_speeds_mps'] = [profile['selected_speed_mps']]
            cfg['source_manifest']['motion_calibration'] = profile
        results.append({'case_id': case, 'profile': profile, 'baseline': item['arms'],
                        'baseline_order_changed': item['center_pass_order_changed'],
                        'baseline_npc_response_m': item['npc_max_position_delta_in_action_window_m'],
                        'calibrated': run_pair(pair, args.run_dir)})
    write_json(args.out, {'backend': 'point', 'cases': results, 'episodes': len(results)*2,
                          'event_reference': event_reference(event_path),
                          'source_sha256': {path.relative_to(ROOT).as_posix(): sha256(path.read_bytes()).hexdigest()
                                            for path in (aggregate_path, event_path, base / protocol['point_result'],
                                                         BATCH / 'configs/protocol.json')}})


if __name__ == '__main__':
    main()
