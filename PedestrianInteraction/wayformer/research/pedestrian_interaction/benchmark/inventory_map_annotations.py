"""Count all calibration map annotation fields before assigning missing region types."""
import argparse
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
import hashlib
import json
from pathlib import Path
import time
import traceback
from calibrate_event_features import digest, save


def inspect_map(entry):
    try:
        raw = Path(entry['map_path']).read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry['map_sha256']:raise ValueError('Source map changed')
        annotation = json.loads(raw)['annotation'];types, items, nonempty, schemas = Counter(), Counter(), Counter(), Counter()
        for field, value in annotation.items():
            types[field + '/' + type(value).__name__] += 1
            if isinstance(value, (list, dict)):
                items[field] += len(value);nonempty[field] += int(bool(value))
            if isinstance(value, list):
                for item in value:
                    signature = ','.join(sorted(item)) if isinstance(item, dict) else type(item).__name__
                    schemas[field + '/' + signature] += 1
        return {'clip': entry['clip'], 'status': 'COMPLETE', 'field_types': dict(types), 'items': dict(items),
                'nonempty_clips': dict(nonempty), 'item_key_schemas': dict(schemas)}
    except Exception:return {'clip': entry['clip'], 'status': 'FAILED', 'error': traceback.format_exc()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--calibration', type=Path, required=True);parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--workers', type=int, default=4);args = parser.parse_args()
    parent = json.loads((args.calibration / 'summary.json').read_text())
    if parent['status'] != 'COMPLETE' or parent['held_out_caches_opened']:raise ValueError('Complete calibration-only parent required')
    entries = []
    for line in (args.calibration / 'clips.jsonl').open():
        row = json.loads(line)
        if row['status'] == 'COMPLETE':entries.append({'clip': row['clip'], 'map_path': row['map_path'], 'map_sha256': row['source_hashes']['map']})
    args.output.mkdir(parents=True, exist_ok=False)
    counts = {name: Counter() for name in ['field_types', 'items', 'nonempty_clips', 'item_key_schemas']};statuses = Counter();started = time.time()
    with (args.output / 'clips.jsonl').open('x') as log, ProcessPoolExecutor(max_workers=args.workers) as pool:
        for n, row in enumerate(pool.map(inspect_map, entries, chunksize=1), 1):
            statuses[row['status']] += 1
            if row['status'] == 'COMPLETE':
                for key in counts:counts[key].update(row[key])
            log.write(json.dumps(row) + '\n')
            if n % 100 == 0 or n == len(entries):
                log.flush();save(args.output / 'status.json', {'status': 'RUNNING', 'completed_clips': n,
                    'expected_clips': len(entries), 'statuses': dict(statuses), 'elapsed_s': time.time() - started})
    complete = statuses['COMPLETE'] == len(entries) == parent['statuses']['COMPLETE'] and not statuses['FAILED']
    result = {'status': 'COMPLETE' if complete else 'FAILED', 'maps': len(entries), 'statuses': dict(statuses),
              **{key: dict(value) for key, value in counts.items()}, 'held_out_maps_opened': 0,
              'parent_summary_sha256': digest(args.calibration / 'summary.json'),
              'parent_clip_index_sha256': digest(args.calibration / 'clips.jsonl'), 'elapsed_s': time.time() - started}
    save(args.output / 'summary.json', result);save(args.output / 'status.json', {'status': result['status'], 'maps': len(entries)})
    if not complete:raise RuntimeError('Map annotation inventory failed')
    print(json.dumps({'status': 'COMPLETE', 'maps': len(entries), 'items': dict(counts['items'])}))


if __name__ == '__main__':main()
