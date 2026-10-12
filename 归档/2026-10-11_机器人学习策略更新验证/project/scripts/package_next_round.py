"""Archive completed first-batch evidence and training methods, never model weights."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import tarfile


def sha(path):
    h=hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda:f.read(8*1024*1024),b''):
            h.update(block)
    return h.hexdigest()


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root',default='/root/autodl-tmp/graduation-research')
    a=p.parse_args();root=Path(a.root)
    plan=json.loads((root/'src/experiments/next_round/execution-plan.json').read_text())
    jobs=[job for job in plan['jobs'] if job['batch']==1]
    for job in jobs:
        progress=json.loads((Path(job['output'])/'progress.json').read_text())
        if progress.get('completed') is not True or progress.get('stage')!='complete':
            raise ValueError('First batch incomplete; do not package as completed')
    files=[]
    for directory in ('src','results','logs','runs'):
        for path in (root/directory).rglob('*'):
            if not path.is_file() or path.is_symlink() or any(part in ('.git','__pycache__') for part in path.parts):
                continue
            if path.suffix in ('.safetensors','.pt','.pth','.bin','.vladelta','.pyc','.partial'):
                continue
            files.append(path)
    files.extend(path for path in root.glob('*.py') if path.is_file() and not path.is_symlink())
    for relative in ('data/export-full/manifest.json','environment-freeze.txt','install_env.sh','keep-torch.txt'):
        path=root/relative
        if path.is_file():files.append(path)
    files=sorted(set(files))
    stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    destination=root/'results-backup';destination.mkdir(exist_ok=True)
    manifest={'created_at_utc':stamp,'files':[{'path':str(path.relative_to(root)),'bytes':path.stat().st_size,'sha256':sha(path)} for path in files],
              'weights_included':False,'scope':'Training source/configuration, data manifests, logs, predictions and completed experimental evidence. All model tensors and delta weight archives remain remote.'}
    manifest_path=destination/f'next-round-manifest-{stamp}.json'
    manifest_path.write_text(json.dumps(manifest,indent=2))
    archive=destination/f'next-round-evidence-{stamp}.tar.gz'
    with tarfile.open(archive,'x:gz',compresslevel=1) as tar:
        for path in files:tar.add(path,arcname=str(path.relative_to(root)),recursive=False)
        tar.add(manifest_path,arcname='archive-manifest.json',recursive=False)
    receipt={'archive':str(archive),'bytes':archive.stat().st_size,'sha256':sha(archive),'file_count':len(files),'weights_included':False}
    receipt_path=destination/f'next-round-receipt-{stamp}.json'
    receipt_path.write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
