"""Package this experiment's source without models, logs, or upstream checkouts."""
import ast
import hashlib
import json
import tarfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
files = sorted(root.glob('*.py')) + sorted((root/'configs').glob('*.json')) + sorted((root/'configs').glob('*.txt'))
files += [root/'AGENTS.md',root/'README.md']
for file in files:
    if file.suffix == '.py':
        ast.parse(file.read_text('utf-8'))
target = root / 'work' / 'smoke-source.tar.gz'
target.parent.mkdir(exist_ok=True)
with tarfile.open(target, 'w:gz') as tar:
    for file in files:
        tar.add(file, arcname=file.relative_to(root))
print(json.dumps({'bytes': target.stat().st_size,
    'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}))
