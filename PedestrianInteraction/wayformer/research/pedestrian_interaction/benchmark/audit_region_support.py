"""Measure all calibration region-event quality before freezing environment labels."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import time
import numpy as np
from calibrate_event_features import digest, save
from region_support import region_event_support

POLICY = {}


def inspect_clip(entry):
    row, events = entry;path = Path(row['context_path'])
    if digest(path) != row['context_sha256']:raise ValueError('Geometry context bytes changed')
    with np.load(path, allow_pickle=False) as z:context = {k: z[k] for k in z.files}
    return [dict(event, **region_event_support(context, event, POLICY)) for event in events]


def initialize(policy):POLICY.update(policy)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['calibration', 'policy', 'output']:parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4);args = parser.parse_args()
    summary = json.loads((args.calibration / 'summary.json').read_text());policy = json.loads(args.policy.read_text())
    if summary['status'] != 'COMPLETE' or summary['held_out_caches_opened']:raise ValueError('Calibration-only geometry required')
    events = defaultdict(list)
    for line in (args.calibration / 'region_candidates.jsonl').open():
        event = json.loads(line)
        if event['source_role'] != 'calibration':raise ValueError('Non-calibration event')
        events[event['clip']].append(event)
    entries = [(row, events[row['clip']]) for line in (args.calibration / 'clips.jsonl').open()
               if (row := json.loads(line))['status'] == 'COMPLETE' and row['clip'] in events]
    args.output.mkdir(parents=True, exist_ok=False);counts = Counter();reasons = Counter();widths = defaultdict(list);started = time.time()
    with (args.output / 'events.jsonl').open('x') as out, ProcessPoolExecutor(max_workers=args.workers, initializer=initialize, initargs=(policy,)) as pool:
        for n, batch in enumerate(pool.map(inspect_clip, entries), 1):
            for event in batch:
                key = event['region_family'] + '/' + event['reference_status']
                counts[key + '/' + event['quality_stratum']] += 1
                reasons.update(event['region_family'] + '/' + r for r in event['quality_reasons'])
                widths[key].append((event['event_time_upper_us'] - event['event_time_lower_us']) / 1e6)
                out.write(json.dumps(event, allow_nan=False) + '\n')
            if n % 50 == 0:out.flush();save(args.output / 'status.json', dict(status='RUNNING', clips=n, expected_clips=len(entries), events=sum(counts.values())))
    expected = sum(summary['default_region_candidates'].values())
    if sum(counts.values()) != expected:raise ValueError('Region candidate accounting differs')
    result = dict(status='COMPLETE', events=expected, clips=len(entries), counts=dict(counts), quality_reasons=dict(reasons),
                  boundary_width_quantiles_s={k: np.quantile(v, [0, .25, .5, .75, .9, .95, .99, 1]).tolist() for k, v in widths.items()},
                  held_out_contexts_opened=0, policy=policy, policy_sha256=digest(args.policy),
                  parent_summary_sha256=digest(args.calibration / 'summary.json'),
                  parent_candidates_sha256=digest(args.calibration / 'region_candidates.jsonl'),
                  elapsed_s=time.time() - started)
    save(args.output / 'summary.json', result);save(args.output / 'status.json', result);print(json.dumps(result))


if __name__ == '__main__':main()
