"""Verify and archive finished task-screen records and methods without weights."""
import argparse
from datetime import datetime,timezone
import json
from pathlib import Path
import tarfile
from package_next_round import sha
from verify_artifact_archive import verify
from report_task_screen import inspect


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True);a=p.parse_args();root=Path(a.root)
    session=root/'runs/task-screen-20261011'
    checked=inspect(session,json.loads((session/'design.json').read_text()))
    files=[]
    for folder in (root/'src',session):
        for path in folder.rglob('*'):
            if not path.is_file() or path.is_symlink() or any(part in ('.git','__pycache__','models','checkpoints') for part in path.relative_to(root).parts):continue
            if path.suffix in ('.safetensors','.pt','.pth','.bin','.vladelta','.pyc','.partial'):continue
            files.append(path)
    files.extend((root/'logs').glob('task-screen-20261011*'))
    for relative in ('environment-freeze.txt','install_env.sh','keep-torch.txt'):
        path=root/relative
        if path.is_file():files.append(path)
    files=sorted(set(files));dest=root/'results-backup';dest.mkdir(exist_ok=True)
    stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    manifest={'created_at_utc':stamp,'weights_included':False,'verified_rollouts':checked['verified_rollouts'],
              'files':[{'path':str(path.relative_to(root)),'bytes':path.stat().st_size,'sha256':sha(path)} for path in files]}
    m=dest/f'task-screen-manifest-{stamp}.json';m.write_text(json.dumps(manifest,indent=2))
    archive=dest/f'task-screen-evidence-{stamp}.tar.gz'
    with tarfile.open(archive,'x:gz',compresslevel=1) as tar:
        for path in files:tar.add(path,arcname=str(path.relative_to(root)),recursive=False)
        tar.add(m,arcname='archive-manifest.json',recursive=False)
    verification=verify(archive)
    receipt={'archive':str(archive),'bytes':archive.stat().st_size,'sha256':verification['archive_sha256'],
             'verified_files':verification['verified_files'],'verified_rollouts':checked['verified_rollouts'],'weights_included':False,'archive_verified':True}
    (dest/f'task-screen-receipt-{stamp}.json').write_text(json.dumps(receipt,indent=2));print(json.dumps(receipt))


if __name__=='__main__':main()
