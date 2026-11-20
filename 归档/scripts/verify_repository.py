"""Validate the archive relocation and current local documentation links."""
import hashlib
import json
from pathlib import Path
import re
import tarfile

ARCHIVE_DIR = Path(__file__).resolve().parents[1]
ROOT = ARCHIVE_DIR.parent
ARCHIVE = ARCHIVE_DIR / '2026-10-11_机器人学习策略更新验证'

def digest(data):
    return hashlib.sha256(data).hexdigest()

manifest = json.loads((ARCHIVE / 'manifest.json').read_text(encoding='utf-8'))
with tarfile.open(ARCHIVE / 'snapshot.tar.gz') as snapshot:
    for item in manifest['included_files']:
        data = snapshot.extractfile('project/' + item['path']).read()
        assert len(data) == item['bytes'], item['path']
        assert digest(data) == item['sha256'], item['path']
for line in (ARCHIVE / 'SHA256SUMS').read_text(encoding='utf-8').splitlines():
    expected, name = line.split('  ', 1)
    data = (ARCHIVE / name).read_bytes()
    if name != 'snapshot.tar.gz':
        data = data.replace(b'\r\n', b'\n')
    assert digest(data) == expected, name
relocation = json.loads((ARCHIVE / '整理清单_2026-10-12.json').read_text(encoding='utf-8'))
for item in relocation['files']:
    data = (ARCHIVE / item['archived_path']).read_bytes()
    assert digest(data.replace(b'\r\n', b'\n')) == item['normalized_sha256'], item['archived_path']
documents = [ROOT / 'README.md', ARCHIVE_DIR / '原仓库说明.md']
documents.extend((ARCHIVE_DIR / '执行反馈适应').glob('*.md'))
for file in documents:
    for link in re.findall(r'\]\(([^)]+)\)', file.read_text(encoding='utf-8')):
        if '://' in link or link.startswith('#'):
            continue
        target = link.split('#', 1)[0]
        assert (file.parent / target).exists(), f'{file}: {link}'
assert not (ROOT / 'policy_verification').exists()
assert not (ROOT / 'pyproject.toml').exists()
print(f'PASS: {len(manifest["included_files"])} snapshot files, {len(relocation["files"])} relocated files, current document links')
