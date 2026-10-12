"""Verify every member of a local manifest-bearing tar without extracting paths."""
import argparse
import hashlib
import json
from pathlib import Path
import tarfile


def verify(path, manifest_name='archive-manifest.json'):
    actual, manifest = {}, None
    with tarfile.open(path, 'r:*') as tar:
        for member in tar:
            if not member.isfile():
                raise ValueError('Unexpected non-file member')
            stream = tar.extractfile(member)
            if member.name == manifest_name:
                if manifest is not None:
                    raise ValueError('Duplicate manifest')
                manifest = json.load(stream)
                continue
            if member.name in actual:
                raise ValueError('Duplicate archive member')
            h, size = hashlib.sha256(), 0
            for block in iter(lambda: stream.read(8*1024*1024), b''):
                h.update(block);size += len(block)
            actual[member.name] = {'bytes':size,'sha256':h.hexdigest()}
    if manifest is None:
        raise ValueError('Missing archive manifest')
    expected = {row['path']:{'bytes':row['bytes'],'sha256':row['sha256']} for row in manifest['files']}
    if len(expected) != len(manifest['files']) or actual != expected:
        raise ValueError('Archive file set, size or SHA256 mismatch')
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda:stream.read(8*1024*1024),b''):
            h.update(block)
    return {'verified':True,'archive':str(Path(path).resolve()),'archive_bytes':Path(path).stat().st_size,
            'archive_sha256':h.hexdigest(),'verified_files':len(actual),
            'logical_checkpoint_sha256':manifest.get('logical_checkpoint_sha256')}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('archive');p.add_argument('--manifest-name',default='archive-manifest.json')
    p.add_argument('--output',required=True)
    a=p.parse_args()
    result=verify(a.archive,a.manifest_name)
    with Path(a.output).open('x') as f:
        json.dump(result,f,indent=2)
    print(json.dumps(result))


if __name__=='__main__':main()
