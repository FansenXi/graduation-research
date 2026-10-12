"""Archive verified parent screening plus frozen-task comparison, without weights."""
import argparse
from datetime import datetime,timezone
import json
from pathlib import Path
import tarfile
from package_next_round import sha
from verify_artifact_archive import verify
from report_screen_comparison import report


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--root',required=True);args=parser.parse_args();root=Path(args.root)
    checked=report(root/'runs/task-comparison-20261011')
    files=[]
    for folder in (root/'src',root/'runs/task-screen-20261011',root/'runs/task-comparison-20261011'):
        for p in folder.rglob('*'):
            if not p.is_file() or p.is_symlink() or any(part in ('.git','__pycache__','models','checkpoints') for part in p.relative_to(root).parts):continue
            if p.suffix in ('.safetensors','.pt','.pth','.bin','.vladelta','.pyc','.partial'):continue
            files.append(p)
    for pattern in ('task-screen-20261011*','task-comparison-20261011*'):files.extend((root/'logs').glob(pattern))
    for relative in ('environment-freeze.txt','install_env.sh','keep-torch.txt'):
        p=root/relative
        if p.is_file():files.append(p)
    files=sorted(set(files));dest=root/'results-backup';dest.mkdir(exist_ok=True);stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    manifest={'created_at_utc':stamp,'weights_included':False,'verified_comparison_rollouts':checked['verified_episode_records'],
              'files':[{'path':str(p.relative_to(root)),'bytes':p.stat().st_size,'sha256':sha(p)} for p in files]}
    path=dest/f'task-study-manifest-{stamp}.json';path.write_text(json.dumps(manifest,indent=2))
    archive=dest/f'task-study-evidence-{stamp}.tar.gz'
    with tarfile.open(archive,'x:gz',compresslevel=1) as tar:
        for p in files:tar.add(p,arcname=str(p.relative_to(root)),recursive=False)
        tar.add(path,arcname='archive-manifest.json',recursive=False)
    checked=verify(archive);receipt={'archive':str(archive),'bytes':archive.stat().st_size,'sha256':checked['archive_sha256'],
                                    'verified_files':checked['verified_files'],'archive_verified':True,'weights_included':False}
    (dest/f'task-study-receipt-{stamp}.json').write_text(json.dumps(receipt,indent=2));print(json.dumps(receipt))


if __name__=='__main__':main()
