"""Exact coarse-window threshold sensitivity from full calibration histograms."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import numpy as np


def counts_at(summary, calibration, rule):
    tag = format(rule['motion_speed_window_s'], 'g') + 's'
    speed = np.asarray(calibration['histogram_edges']['speed_mps'])
    angles = np.asarray(calibration['histogram_edges']['angle_deg'])
    transition = summary['joints']['speed_transition_' + tag]
    direction = summary['joints']['direction_by_min_speed_' + tag]
    if transition['out_of_range'] or direction['out_of_range']:
        raise ValueError('Out-of-range observations prevent exact histogram sensitivity')
    for name in ('low_motion_speed_upper_mps', 'moving_speed_lower_mps', 'direction_min_speed_mps'):
        if rule[name] not in speed:
            raise ValueError('Threshold is not aligned to saved speed bins: ' + name)
    for name in ('turn_angle_lower_deg', 'reverse_angle_lower_deg'):
        if rule[name] not in angles:
            raise ValueError('Threshold is not aligned to saved angle bins: ' + name)
    low = speed[:-1] < rule['low_motion_speed_upper_mps']
    high = speed[:-1] >= rule['moving_speed_lower_mps']
    moving = speed[:-1] >= rule['direction_min_speed_mps']
    turn = angles[:-1] >= rule['turn_angle_lower_deg']
    reverse = angles[:-1] >= rule['reverse_angle_lower_deg']
    transition = np.asarray(transition['histogram'], dtype=np.int64)
    direction = np.asarray(direction['histogram'], dtype=np.int64)
    return {'start_windows': int(transition[np.ix_(low, high)].sum()),
            'stop_windows': int(transition[np.ix_(high, low)].sum()),
            'direction_windows': int(direction[np.ix_(moving, turn)].sum()),
            'reverse_windows': int(direction[np.ix_(moving, reverse)].sum())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('summary', 'protocol', 'candidates', 'rules', 'output'):
        parser.add_argument('--' + name, type=Path, required=True)
    args = parser.parse_args()
    summary = json.loads(args.summary.read_text())
    calibration = json.loads(args.protocol.read_text())['config']
    candidates = json.loads(args.candidates.read_text())
    rule = json.loads(args.rules.read_text())
    if summary['status'] != 'COMPLETE' or not summary['accounting_matches'] or summary['held_out_caches_opened']:
        raise ValueError('A complete calibration-only distribution is required')
    args.output.mkdir(parents=True, exist_ok=False)
    base = counts_at(summary, calibration, rule)
    rows = [{'variable': 'baseline', 'value': None, **base}]
    for variable, values in candidates['sensitivity_grid'].items():
        for value in values:
            changed = dict(rule, **{variable: value})
            rows.append({'variable': variable, 'value': value, **counts_at(summary, calibration, changed)})
    output = {'status': 'COMPLETE', 'scope': 'Exact coarse-window counts; cluster and refined-boundary counts are separate',
              'summary_sha256': hashlib.sha256(args.summary.read_bytes()).hexdigest(),
              'candidates_sha256': hashlib.sha256(args.candidates.read_bytes()).hexdigest(),
              'rules_sha256': hashlib.sha256(args.rules.read_bytes()).hexdigest(),
              'base': base, 'rows': rows, 'held_out_caches_opened': 0}
    (args.output / 'sensitivity.json').write_text(json.dumps(output, indent=2) + '\n')
    with (args.output / 'sensitivity.csv').open('w', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader();writer.writerows(rows)
    print(json.dumps({'status': 'COMPLETE', 'base': base, 'comparisons': len(rows) - 1}))


if __name__ == '__main__':
    main()
