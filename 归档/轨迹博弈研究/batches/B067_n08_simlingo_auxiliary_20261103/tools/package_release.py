"""Freeze only the declared B067 release files into a deterministic tarball."""
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import tarfile

BATCH=Path(__file__).resolve().parents[1]
RELEASE=BATCH/'release'


def main():
    cfg=json.loads((RELEASE/'configs/server169_b067.json').read_text(encoding='utf-8'))
    names=cfg['source_files']+[p.relative_to(RELEASE).as_posix() for p in (RELEASE/'trajectory_game').rglob('*.py')]
    if len(names)!=len(set(names)):raise ValueError('Duplicate source file in run snapshot')
    names=sorted(names);manifest=[];buffer=io.BytesIO()
    with tarfile.open(fileobj=buffer,mode='w',format=tarfile.PAX_FORMAT) as tar:
        for name in names:
            p=PurePosixPath(name)
            if p.is_absolute() or '..' in p.parts:raise ValueError('Unsafe source path')
            source=RELEASE/name
            if not source.is_file():raise ValueError('Missing source: '+name)
            data=source.read_bytes();info=tarfile.TarInfo(name);info.size=len(data);info.mode=0o644;info.mtime=0
            info.uid=info.gid=0;info.uname=info.gname='';tar.addfile(info,io.BytesIO(data))
            manifest.append({'path':name,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
    data=gzip.compress(buffer.getvalue(),compresslevel=9,mtime=0)
    out=BATCH/'artifacts/release.tar.gz';out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data)
    result={'status':'passed','architecture_commit':'06cb06f','archive':'artifacts/release.tar.gz',
            'sha256':hashlib.sha256(data).hexdigest(),'bytes':len(data),'file_count':len(manifest),'files':manifest}
    (BATCH/'records/release_manifest.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:result[k] for k in ('status','archive','sha256','bytes','file_count','architecture_commit')}))


if __name__=='__main__':main()
