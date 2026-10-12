"""Stream a completed checkpoint archive, preserving its original logical identity.

Archived shards are checked against reconstruction receipts; original tensor
SHA256 values stand in for retired materialisations. stdout is a tar stream.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile

from checkpoint_delta import MAGIC, sha


def write_archive(directory, expected_identity, stream):
    directory = Path(directory)
    files = sorted(p for p in directory.rglob('*') if p.is_file())
    if any(p.is_symlink() or p.name.endswith('.partial') for p in files):
        raise ValueError('Checkpoint contains a symlink or unfinished file')
    hashes = {p:sha(p) for p in files}
    logical = {}
    for p in directory.iterdir():
        if p.is_file() and p.suffix in ('.safetensors','.pt','.json','.model') and p.name not in ('config.json','generation_config.json'):
            logical[p.name] = hashes[p]
    for p in directory.glob('*.safetensors.vladelta'):
        with p.open('rb') as f:
            if f.read(len(MAGIC)) != MAGIC:
                raise ValueError('Bad delta magic')
            header = json.loads(f.readline(65537))
        receipt_path = directory/'.delta-receipts'/(p.name+'.receipt.json')
        receipt = json.loads(receipt_path.read_text())
        if (receipt.get('reconstruction_verified') is not True
                or receipt['archive_sha256'] != hashes[p]
                or receipt['source_sha256'] != header['source_sha256']):
            raise ValueError('Delta has no matching reconstruction verification')
        if header['source_name'] in logical and logical[header['source_name']] != header['source_sha256']:
            raise ValueError('Restored shard differs from archive')
        logical[header['source_name']] = header['source_sha256']
    identity = hashlib.sha256(json.dumps(logical,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    if identity != expected_identity:
        raise ValueError(f'Logical checkpoint identity mismatch: {identity} != {expected_identity}')
    manifest = {'logical_checkpoint_sha256':identity,
                'files':[{'path':str(p.relative_to(directory)), 'bytes':p.stat().st_size, 'sha256':hashes[p]} for p in files],
                'scope':'Lossless checkpoint archive. Delta shards require their pinned base to restore.'}
    with tarfile.open(fileobj=stream,mode='w|') as tar:
        for p in files:
            tar.add(p,arcname=str(p.relative_to(directory)),recursive=False)
        payload=json.dumps(manifest,indent=2).encode()
        member=tarfile.TarInfo('archive-manifest.json');member.size=len(payload)
        tar.addfile(member,io.BytesIO(payload))


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--checkpoint',required=True)
    p.add_argument('--expected-identity',required=True)
    a=p.parse_args()
    write_archive(a.checkpoint,a.expected_identity,sys.stdout.buffer)


if __name__=='__main__':
    main()
