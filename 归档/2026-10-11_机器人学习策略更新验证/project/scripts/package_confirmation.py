"""Package a finished repeatability session and reproducible source, without weights."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import tarfile
from package_next_round import sha
from verify_artifact_archive import verify


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True)
    parser.add_argument('--session',default='confirmation-20261011')
    args=parser.parse_args();root=Path(args.root)
    session=root/'runs'/args.session
    state=json.loads((session/'session.json').read_text())
    if state.get('completed') is not True or state.get('stage')!='complete':
        raise ValueError('Session must complete and pass final integrity before packaging')
    files=[]
    for folder in (root/'src',session):
        for path in folder.rglob('*'):
            if not path.is_file() or path.is_symlink():continue
            if any(part in ('.git','__pycache__','checkpoints','models') for part in path.relative_to(root).parts):continue
            if path.suffix in ('.safetensors','.pt','.pth','.bin','.vladelta','.pyc','.partial'):continue
            files.append(path)
    branch=root/'runs/dev-r0p5-lr5e-05-s1702'
    for name in ('parent-explore','child500-explore'):
        files.append(branch/'evaluations'/name/'episodes.jsonl')
    files.extend((root/'logs').glob(args.session+'*'))
    for relative in ('data/export-full/manifest.json','environment-freeze.txt','install_env.sh','keep-torch.txt'):
        path=root/relative
        if path.is_file():files.append(path)
    files=sorted(set(files))
    if not all(p.is_file() and not p.is_symlink() for p in files):raise ValueError('Missing source evidence')
    destination=root/'results-backup';destination.mkdir(exist_ok=True)
    stamp=datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    manifest={'created_at_utc':stamp,'weights_included':False,'session':state,
              'scope':'Completed session, raw paired episodes and calibration traces, historical reference, source/configuration and environment. No model tensors.',
              'files':[{'path':str(p.relative_to(root)),'bytes':p.stat().st_size,'sha256':sha(p)} for p in files]}
    manifest_path=destination/f'{args.session}-manifest-{stamp}.json'
    manifest_path.write_text(json.dumps(manifest,indent=2,allow_nan=False))
    archive=destination/f'{args.session}-evidence-{stamp}.tar.gz'
    with tarfile.open(archive,'x:gz',compresslevel=1) as tar:
        for path in files:tar.add(path,arcname=str(path.relative_to(root)),recursive=False)
        tar.add(manifest_path,arcname='archive-manifest.json',recursive=False)
    verification=verify(archive)
    receipt={'archive':str(archive),'bytes':archive.stat().st_size,'sha256':sha(archive),
             'file_count':len(files),'weights_included':False,'session_completed':True,
             'archive_verified':verification['verified'],'verified_files':verification['verified_files']}
    receipt_path=destination/f'{args.session}-receipt-{stamp}.json'
    receipt_path.write_text(json.dumps(receipt,indent=2))
    print(json.dumps(receipt))


if __name__=='__main__':main()
