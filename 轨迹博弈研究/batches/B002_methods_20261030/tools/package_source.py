"""Package the batch and shared modules without weights, logs or caches."""
from pathlib import Path
import ast
import hashlib
import json
import tarfile

root=Path(__file__).resolve().parents[1]
shared=root.parents[1]/'src/trajectory_game'
entries=[(p,p.relative_to(root).as_posix()) for p in sorted(root.glob('*.py'))+sorted((root/'configs').glob('*.json'))]
entries += [(p,'trajectory_game/'+p.relative_to(shared).as_posix()) for p in sorted(shared.rglob('*.py'))]
for path,_ in entries:
    if path.suffix=='.py':ast.parse(path.read_text('utf-8'))
target=root/'work/method-source.tar.gz';target.parent.mkdir(exist_ok=True)
with tarfile.open(target,'w:gz') as tar:
    for path,name in entries:tar.add(path,arcname=name)
print(json.dumps({'bytes':target.stat().st_size,'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),'files':len(entries)}))
