"""Check the current research documents' local links and record the goal hash."""
from pathlib import Path
import argparse
import datetime
import hashlib
import json
import re
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out', type=Path, default=ROOT / 'progress/local_link_audit.json')
    args = parser.parse_args()
    files = [ROOT / name for name in ['README.md', 'AGENTS.md', 'GOAL.md']]
    for directory in ['governance', 'plans', 'progress', 'references', 'infrastructure']:
        files.extend((ROOT / directory).glob('*.md'))
    files.extend(ROOT.glob('batches/*/*.md'))
    missing = []
    checks = []
    count = 0
    for path in sorted(set(files)):
        text = re.sub(r'```.*?```', '', path.read_text('utf-8'), flags=re.S)
        links = []
        for raw in re.findall(r'\]\(([^\n]+?)\)', text):
            target = raw.strip().strip('<>')
            if urlsplit(target).scheme or target.startswith('#'):
                continue
            target = unquote(target.split('#', 1)[0])
            count += 1
            exists = (path.parent / target).exists()
            links.append({'target': target, 'exists': exists})
            if not exists:
                missing.append({'document': path.relative_to(ROOT).as_posix(), 'target': target})
        checks.append({'path': path.relative_to(ROOT).as_posix(),
                       'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'local_links': links})
    result = {'status': 'passed' if not missing else 'failed',
              'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'documents': len(set(files)), 'local_links': count, 'missing': missing,
              'checks': checks,
              'goal_file_sha256': hashlib.sha256((ROOT / 'GOAL.md').read_bytes()).hexdigest(),
              'analysis_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', 'utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'checks'}, ensure_ascii=False))
    assert not missing, 'Some document links are missing'


if __name__ == '__main__':
    main()
