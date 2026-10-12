"""Read-only development status; partial counts are not completed results."""
import argparse
import json
from pathlib import Path
import shutil


def read(path):
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def status(root):
    root = Path(root)
    plan = read(root / 'src/experiments/next_round/execution-plan.json')
    if plan is None:
        raise ValueError('Missing or incomplete execution plan')
    branches = []
    for job in plan['jobs']:
        output = Path(job['output'])
        progress = read(output / 'progress.json')
        if progress is None:
            continue
        item = {'branch': job['branch_id'], 'stage': progress['stage'],
                'completed': progress['completed'], 'error': progress.get('error'),
                'training_receipts': [], 'evaluations': {}}
        for path in sorted((output/'checkpoints').glob('*/pilot_receipt.json')):
            receipt = read(path)
            if receipt is not None:
                item['training_receipts'].append({'checkpoint': path.parent.name,
                    'optimizer_updates': receipt.get('optimizer_updates'),
                    'task_sample_counts': receipt.get('task_sample_counts')})
        training_log = output / 'logs/train-500.log'
        if training_log.exists():
            with training_log.open('rb') as stream:
                stream.seek(max(0, training_log.stat().st_size-5000))
                lines = stream.read().decode(errors='replace').replace('\r', '\n').splitlines()
            item['training_tail'] = [line for line in lines if '/500' in line][-1:]
        for path in sorted((output/'evaluations').glob('*/episodes.jsonl')):
            data = []
            for line in path.read_text().splitlines():
                try:
                    data.append(json.loads(line))
                except json.JSONDecodeError:
                    break  # An actively written final row is not yet a completed record.
            receipt = read(path.parent/'run.json') or {}
            item['evaluations'][path.parent.name] = {
                'recorded_episodes': len(data), 'successes': sum(r.get('success') is True for r in data),
                'technical_errors': sum(r.get('status') == 'error' for r in data),
                'completed': receipt.get('completed', False)}
        branches.append(item)
    compaction = read(root/'results/completed-pilot-compaction.json') or []
    return {'branches': branches, 'data_disk_free_bytes': shutil.disk_usage(root).free,
            'prior_compaction_verified_shards': len(compaction),
            'prior_compaction_saved_bytes': sum(r['source_bytes']-r['archive_bytes'] for r in compaction if r['source_retired']),
            'scope': 'Operational status only; do not score partial evaluations as final outcomes'}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', default='/root/autodl-tmp/graduation-research')
    p.add_argument('--compact', action='store_true')
    args = p.parse_args()
    result = status(args.root)
    if args.compact:
        for branch in result['branches']:
            branch.pop('training_receipts', None)
        print(json.dumps(result, ensure_ascii=False))
    else:
        print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
