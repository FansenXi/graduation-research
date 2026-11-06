"""Fetch the published SimLingo inference weights at a frozen Hugging Face revision."""
from __future__ import annotations
import argparse
import hashlib
import json
import time
import traceback
import urllib.request
from pathlib import Path

REVISION = '26c7c89e797d4e25bbf640013317af8da26a5454'
FILES = [
    ('simlingo/.hydra/config.yaml', 2551, None),
    ('simlingo/checkpoints/epoch=013.ckpt/pytorch_model.pt', 2569679322,
     'ec8943723d266ee9f5f56f45d153a163b22616960bfccb741965ea5daa700d28'),
]


def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(8*1024*1024), b''):
            h.update(block)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--endpoint', default='https://hf-mirror.com')
    args = parser.parse_args()
    args.root.mkdir(parents=True, exist_ok=True)
    state = args.root / 'download_status.json'

    def status(**data):
        data.update(updated_unix=time.time(), revision=REVISION,
                    canonical_repository='https://huggingface.co/RenzKa/simlingo')
        temp = state.with_suffix('.tmp')
        temp.write_text(json.dumps(data, indent=2))
        temp.replace(state)

    records = []
    try:
        for rel, expected_bytes, digest in FILES:
            destination = args.root / rel
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.is_file():
                if destination.stat().st_size != expected_bytes or (digest and sha256(destination) != digest):
                    raise RuntimeError('Existing asset failed verification: '+rel)
                records.append({'path': rel, 'bytes': expected_bytes, 'sha256': sha256(destination)})
                continue
            part = destination.with_suffix(destination.suffix+'.part')
            url = args.endpoint.rstrip('/')+'/RenzKa/simlingo/resolve/'+REVISION+'/'+rel
            for attempt in range(1, 4):
                offset = part.stat().st_size if part.exists() else 0
                request = urllib.request.Request(url, headers={
                    'User-Agent': 'Mozilla/5.0', 'Range': f'bytes={offset}-'})
                status(stage='connecting', path=rel, bytes=offset,
                       expected_bytes=expected_bytes, attempt=attempt)
                try:
                    with urllib.request.urlopen(request, timeout=45) as response:
                        resumed = offset and response.status == 206
                        if response.status not in [200, 206]:
                            raise RuntimeError(f'Unexpected HTTP status {response.status}')
                        received = offset if resumed else 0
                        last_report = 0
                        with part.open('ab' if resumed else 'wb') as output:
                            while True:
                                block = response.read(1024*1024)
                                if not block:
                                    break
                                output.write(block)
                                received += len(block)
                                if received > expected_bytes:
                                    raise RuntimeError('Asset exceeds published size')
                                if time.monotonic()-last_report > 5:
                                    output.flush()
                                    status(stage='downloading', path=rel, bytes=received,
                                           expected_bytes=expected_bytes, attempt=attempt)
                                    last_report = time.monotonic()
                    if part.stat().st_size != expected_bytes:
                        raise RuntimeError('Incomplete asset download')
                    break
                except Exception:
                    if attempt == 3:
                        raise
                    time.sleep(3)
            actual = sha256(part)
            if digest and actual != digest:
                raise RuntimeError('Published LFS SHA256 mismatch: '+rel)
            part.replace(destination)
            records.append({'path': rel, 'bytes': expected_bytes, 'sha256': actual})
        (args.root / 'verified_assets.json').write_text(json.dumps({
            'revision': REVISION, 'files': records, 'weights_only': True}, indent=2))
        status(stage='verified', files=records)
    except Exception:
        status(stage='failed', error=traceback.format_exc(), files=records)
        raise


if __name__ == '__main__':
    main()
