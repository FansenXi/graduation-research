"""Compare frozen trajectory_game source bytes to a research Git commit."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'src'))
from trajectory_game.cli import _git_snapshot_source


def verify(source_directory: Path, commit: str) -> dict:
    if not re.fullmatch(r'[0-9a-fA-F]{7,64}', commit):
        raise ValueError('A Git commit hash is required')
    source_directory = source_directory.resolve(strict=True)
    files = sorted(source_directory.glob('*.py'))
    if not files or any(path.is_symlink() for path in files):
        raise ValueError('A nonempty directory of regular Python source files is required')
    source_bytes = {path.name: path.read_bytes() for path in files}
    package = _git_snapshot_source(ROOT / 'src' / 'trajectory_game', source_bytes, commit)
    result = {'package': package, 'snapshot_sha256': {name: hashlib.sha256(data).hexdigest() for name, data in source_bytes.items()}}
    entry = source_directory.parent / 'run_core.py'
    if entry.is_file() and not entry.is_symlink():
        entry_bytes = entry.read_bytes()
        result['entry'] = _git_snapshot_source(ROOT / 'tools', {'run_core.py': entry_bytes}, commit, complete=False)
        result['entry']['sha256'] = hashlib.sha256(entry_bytes).hexdigest()
    else:
        result['entry'] = {'status': 'unavailable', 'reason': 'entry not found'}
    if package['status'] == 'matches_commit' and result['entry']['status'] == 'matches_commit':
        result['status'] = 'matches_commit'
    elif 'differs_from_commit' in (package['status'], result['entry']['status']):
        result['status'] = 'differs_from_commit'
    else:
        result['status'] = 'unavailable'
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path, required=True)
    parser.add_argument('--commit', required=True)
    args = parser.parse_args()
    try:
        result = verify(args.source_dir, args.commit)
    except (OSError, ValueError) as exc:
        print(json.dumps({'status': 'invalid', 'reason': str(exc)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(result['status'] != 'matches_commit')


if __name__ == '__main__':
    raise SystemExit(main())
