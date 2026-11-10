"""Freeze the batch source and protocol files for remote deployment."""
from pathlib import Path
import ast
import hashlib
import json
import tarfile
root=Path(__file__).resolve().parents[1]
files=sorted(root.glob('*.py'))+sorted((root/'configs').glob('*.json'))
for p in files:
    if p.suffix=='.py':ast.parse(p.read_text('utf-8'))
target=root/'work/response-source.tar.gz';target.parent.mkdir(exist_ok=True)
with tarfile.open(target,'w:gz') as tar:
    for p in files:tar.add(p,arcname=p.relative_to(root))
print(json.dumps({'bytes':target.stat().st_size,'sha256':hashlib.sha256(target.read_bytes()).hexdigest()}))
