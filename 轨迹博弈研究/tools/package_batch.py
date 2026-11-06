"""Package one batch and shared modules; preserve source bytes for the run manifest."""
from pathlib import Path
import argparse
import ast
import hashlib
import json
import tarfile


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--batch',type=Path,required=True);args=parser.parse_args()
    root=Path(__file__).resolve().parents[1];batch=args.batch.resolve();assert batch.is_relative_to(root/'batches')
    shared=root/'src/trajectory_game'
    config=json.loads((batch/'configs/server169.json').read_text('utf-8'))
    primary=set(batch.glob('*.py'))|{batch/name for name in config.get('source_files',[])}
    assert all(p.resolve().is_relative_to(batch) and p.is_file() and not p.is_symlink() for p in primary)
    entries=[(p,p.relative_to(batch).as_posix()) for p in sorted(primary)+sorted((batch/'configs').glob('*.json'))]
    entries += [(p,'trajectory_game/'+p.relative_to(shared).as_posix()) for p in sorted(shared.rglob('*.py'))]
    unique={}
    for path,name in entries:
        if name in unique:assert unique[name].resolve()==path.resolve(),name
        unique[name]=path
    entries=[(path,name) for name,path in sorted(unique.items())]
    for path,_ in entries:
        if path.suffix=='.py':ast.parse(path.read_text('utf-8'))
    target=batch/'work/source.tar.gz';target.parent.mkdir(exist_ok=True)
    with tarfile.open(target,'w:gz') as tar:
        for path,name in entries:tar.add(path,arcname=name)
    receipt={'bytes':target.stat().st_size,'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),
        'files':[{'path':name,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p,name in entries]}
    (batch/'work/source_manifest.json').write_text(json.dumps(receipt,indent=2)+'\n','utf-8')
    print(json.dumps({'path':str(target),'bytes':receipt['bytes'],'sha256':receipt['sha256'],'files':len(entries)}))


if __name__=='__main__':main()
