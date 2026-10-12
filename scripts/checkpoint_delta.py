"""Lossless, hash-verified XOR archive against an immutable local base file.

No training reconstruction or numerical approximation is used. pack keeps the
source unless --retire-source is explicitly set; retirement follows a complete
streaming reconstruction check. restore refuses to overwrite any file.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import uuid
import zlib

MAGIC = b'VLADELTA1\n'
CHUNK = 4 * 1024 * 1024


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda: f.read(CHUNK), b''):
            h.update(block)
    return h.hexdigest()


def xor(a, b):
    b = b[:len(a)].ljust(len(a), b'\0')
    return (int.from_bytes(a, 'little') ^ int.from_bytes(b, 'little')).to_bytes(len(a), 'little')


def sync_directory(path):
    descriptor = os.open(Path(path), os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def signature(path):
    s = Path(path).stat()
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def reconstruct(archive, base, destination=None):
    """Verify base and reconstructed bytes. Write only if destination supplied."""
    base = Path(base)
    before = signature(base)
    with Path(archive).open('rb') as stream:
        if stream.read(len(MAGIC)) != MAGIC:
            raise ValueError('Invalid delta archive magic')
        header_line = stream.readline(65537)
        if len(header_line) > 65536 or not header_line.endswith(b'\n'):
            raise ValueError('Invalid archive header length')
        header = json.loads(header_line)
        if header['chunk_bytes'] != CHUNK or header['source_bytes'] < 0:
            raise ValueError('Invalid archive dimensions')
        if sha(base) != header['base_sha256']:
            raise ValueError('Base hash mismatch; do not substitute another checkpoint')
        total, digest = 0, hashlib.sha256()
        with base.open('rb') as reference:
            while total < header['source_bytes']:
                length_raw = stream.read(4)
                if len(length_raw) != 4:
                    raise ValueError('Truncated chunk header')
                length = struct.unpack('>I', length_raw)[0]
                if not 0 < length <= CHUNK + 65536:
                    raise ValueError('Invalid compressed chunk size')
                compressed = stream.read(length)
                if len(compressed) != length:
                    raise ValueError('Truncated compressed chunk')
                expected = min(CHUNK, header['source_bytes'] - total)
                decoder = zlib.decompressobj()
                delta = decoder.decompress(compressed, expected + 1)
                if len(delta) != expected or not decoder.eof or decoder.unused_data or decoder.unconsumed_tail:
                    raise ValueError('Invalid decompressed chunk')
                block = xor(delta, reference.read(expected))
                digest.update(block)
                if destination is not None:
                    destination.write(block)
                total += len(block)
        if stream.read(1):
            raise ValueError('Trailing archive data')
        if digest.hexdigest() != header['source_sha256']:
            raise ValueError('Reconstructed source hash mismatch')
        if signature(base) != before:
            raise ValueError('Base changed during verification')
    return {**header, 'reconstruction_verified': True, 'archive_sha256': sha(archive)}


def pack(source, base, archive, retire_source=False):
    source, base, archive = map(Path, (source, base, archive))
    if source.is_symlink() or source.resolve() == base.resolve():
        raise ValueError('Source must be a regular independent file, never the base or a symlink')
    if archive.exists() or archive.resolve() in (source.resolve(), base.resolve()):
        raise ValueError('Archive must be a new independent path')
    initial_source, initial_base = signature(source), signature(base)
    header = {'format': 'xor-zlib-v1', 'source_name': source.name,
              'source_bytes': source.stat().st_size, 'source_sha256': sha(source),
              'base_path': str(base.resolve()), 'base_sha256': sha(base), 'chunk_bytes': CHUNK}
    partial = archive.with_name(archive.name + '.' + uuid.uuid4().hex + '.partial')
    try:
        with source.open('rb') as inp, base.open('rb') as reference, partial.open('xb') as out:
            out.write(MAGIC)
            out.write(json.dumps(header, sort_keys=True).encode() + b'\n')
            for block in iter(lambda: inp.read(CHUNK), b''):
                encoded = zlib.compress(xor(block, reference.read(len(block))), level=1)
                out.write(struct.pack('>I', len(encoded)))
                out.write(encoded)
            out.flush()
            os.fsync(out.fileno())
        receipt = reconstruct(partial, base)
        if signature(source) != initial_source or signature(base) != initial_base:
            raise ValueError('Source or base changed; original retained')
        # Atomic no-clobber publication. The checked partial remains until linked.
        os.link(partial, archive)
        partial.unlink()
        sync_directory(archive.parent)
        receipt.update(archive=str(archive.resolve()), archive_bytes=archive.stat().st_size,
                       source=str(source.resolve()), source_retired=False)
        receipt_directory = archive.parent / '.delta-receipts'
        receipt_directory.mkdir(exist_ok=True)
        sync_directory(archive.parent)
        receipt_path = receipt_directory / (archive.name + '.receipt.json')
        with receipt_path.open('x') as out:
            json.dump(receipt, out, indent=2)
            out.flush()
            os.fsync(out.fileno())
        sync_directory(receipt_directory)
        if retire_source:
            if signature(source) != initial_source or signature(base) != initial_base:
                raise ValueError('Source or base changed before retirement; original retained')
            source.unlink()
            sync_directory(source.parent)
            receipt['source_retired'] = True
            temporary = receipt_path.with_name(receipt_path.name + '.tmp')
            with temporary.open('x') as out:
                json.dump(receipt, out, indent=2)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temporary, receipt_path)
            sync_directory(receipt_directory)
        return receipt
    finally:
        if partial.exists():
            partial.unlink()


def restore(archive, base, output):
    output = Path(output)
    if output.exists():
        raise ValueError('Restore refuses to overwrite')
    temporary = output.with_name(output.name + '.' + uuid.uuid4().hex + '.partial')
    try:
        with temporary.open('xb') as stream:
            receipt = reconstruct(archive, base, stream)
            stream.flush()
            os.fsync(stream.fileno())
        os.link(temporary, output)
        sync_directory(output.parent)
        return receipt
    finally:
        if temporary.exists():
            temporary.unlink()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('operation', choices=['pack', 'verify', 'restore'])
    p.add_argument('--base', required=True)
    p.add_argument('--archive', required=True)
    p.add_argument('--source')
    p.add_argument('--output')
    p.add_argument('--retire-source', action='store_true')
    a = p.parse_args()
    if a.operation == 'pack':
        if not a.source:
            p.error('pack requires --source')
        result = pack(a.source, a.base, a.archive, a.retire_source)
    elif a.operation == 'restore':
        if not a.output or a.retire_source:
            p.error('restore requires --output and cannot retire source')
        result = restore(a.archive, a.base, a.output)
    else:
        if a.retire_source:
            p.error('verify cannot retire source')
        result = reconstruct(a.archive, a.base)
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
