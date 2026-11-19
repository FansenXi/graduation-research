#!/usr/bin/env python3
"""Explicit V0.4 migration to a new v0.5 pack with a source and ID audit trail."""
import argparse
import hashlib
import json
import os
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURE = ROOT / 'tests/fixtures/v04_atlas_data.json'
DEFAULT_OUTPUT = ROOT / 'domain-packs/_migration-output/history-of-science'
SOURCE_ATTACHMENT = 'migration/source-v04.json'
ID_MAP_ATTACHMENT = 'migration/id-map.json'


def digest(payload):
    return hashlib.sha256(payload).hexdigest()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n').encode('utf-8')


def parse_source(payload):
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f'duplicate JSON key: {key}')
            result[key] = value
        return result

    def invalid_constant(value):
        raise ValueError(f'invalid JSON number: {value}')

    return json.loads(payload.decode('utf-8'), object_pairs_hook=unique_pairs, parse_constant=invalid_constant)


def identities(items, label):
    if not isinstance(items, list):
        raise ValueError(f'{label} must be an array')
    ids = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not item['id'].strip():
            raise ValueError(f'{label}[{index}].id must be a non-empty string')
        if item['id'] in ids:
            raise ValueError(f'duplicate {label} ID: {item["id"]}')
        ids.add(item['id'])
    return ids


def safe_segment(value, label):
    # Segment names become filenames and must remain safe on both Windows and POSIX.
    if (not isinstance(value, str) or not value or value in ('.', '..')
            or value[-1] in (' ', '.') or any(ord(ch) < 32 or ch in '/\\:*?"<>|' for ch in value)):
        raise ValueError(f'unsafe {label} path segment: {value!r}')
    stem = value.split('.')[0].upper()
    if stem in {'CON', 'PRN', 'AUX', 'NUL'} or re.fullmatch(r'(COM|LPT)[1-9]', stem):
        raise ValueError(f'unsafe {label} path segment: {value!r}')
    return value


def validate_source(src):
    if not isinstance(src, dict):
        raise ValueError('source must be a JSON object')
    version = src.get('version')
    if not isinstance(version, str) or not re.fullmatch(r'0\.4(?:\.\d+)?', version):
        raise ValueError(f'unsupported source version: {version!r}')
    nodes, edges, sources = src.get('nodes'), src.get('edges'), src.get('sources')
    node_ids = identities(nodes, 'node')
    identities(edges, 'edge')
    source_ids = identities(sources, 'source')
    paths = {}
    for node in nodes:
        tier = safe_segment(node.get('tier', 'other'), f'node {node["id"]} tier')
        domain = safe_segment(node.get('domain', 'other'), f'node {node["id"]} domain')
        name = f'{tier}-{domain}.jsonl'
        normalized = unicodedata.normalize('NFC', name).casefold()
        previous = paths.get(normalized)
        if previous is not None and previous != (tier, domain):
            raise ValueError(f'shard path collision: {previous!r} and {(tier, domain)!r}')
        paths[normalized] = (tier, domain)
    for edge in edges:
        for role in ('from', 'to'):
            target = edge.get(role)
            if not isinstance(target, str) or target not in node_ids:
                raise ValueError(f'edge {edge["id"]} has dangling {role}: {target!r}')
    for label, items in (('node', nodes), ('edge', edges)):
        for item in items:
            refs = item.get('source_ids')
            if refs is None:
                continue
            if not isinstance(refs, list):
                raise ValueError(f'{label} {item["id"]} source_ids must be an array')
            for source_id in refs:
                if not isinstance(source_id, str) or source_id not in source_ids:
                    raise ValueError(f'{label} {item["id"]} has dangling source_id: {source_id!r}')


def prepare(source_path, payload, src):
    """Build all output bytes before creating the destination directory."""
    validate_source(src)
    recs, coords = [], {}
    for node in src['nodes']:
        extra = {k: v for k, v in node.items() if k not in ('id', 'label', 'type', 'x', 'y')}
        recs.append({'id': node['id'], 'typeId': 'history.' + node.get('type', 'unknown'),
                     'schemaVersion': 1, 'fields': {'name': node.get('label', ''), **extra}, 'legacy': node})
        coords[node['id']] = {'x': node.get('x', 0), 'y': node.get('y', 0)}
    rels = []
    for edge in src['edges']:
        extra = {k: v for k, v in edge.items() if k not in ('id', 'from', 'to', 'relation')}
        rels.append({'id': edge['id'], 'typeId': 'history.rel.' + edge.get('relation', 'unknown'),
                     'schemaVersion': 1, 'roles': {'source': [edge['from']], 'target': [edge['to']]},
                     'fields': extra, 'legacy': edge})

    artifacts, files, loc, groups = {}, [], {}, {}
    for record in recs:
        tier, domain = record['fields'].get('tier', 'other'), record['fields'].get('domain', 'other')
        groups.setdefault((tier, domain), []).append(record)

    def shard(path, values, kind):
        content = ''.join(json.dumps(item, ensure_ascii=False, sort_keys=True, allow_nan=False) + '\n'
                          for item in sorted(values, key=lambda item: item['id'])).encode('utf-8')
        artifacts[path] = content
        files.append({'path': path, 'kind': kind, 'count': len(values), 'sha256': digest(content)})

    for (tier, domain), group in sorted(groups.items()):
        path = f'data/records/{tier}-{domain}.jsonl'
        shard(path, group, 'record')
        for record in group:
            loc[record['id']] = {'file': path, 'typeId': record['typeId']}
    shard('data/relations/all.jsonl', rels, 'relation')
    shard('data/sources/all.jsonl', src['sources'], 'source')
    artifacts['meta/record-index.json'] = json_bytes(loc)
    artifacts['views/atlas-overview.json'] = json_bytes({
        'id': 'history.atlas-overview', 'positions': coords,
        'semanticLevels': [{'id': 'overview', 'tier': 'macro'}, {'id': 'research', 'tier': 'micro'}],
        'semanticProjection': {'rules': [{'id': 'overview', 'enterZoom': 0, 'exitZoom': 0, 'allowedTiers': ['macro']},
                                         {'id': 'research', 'enterZoom': 1.65, 'exitZoom': 1.42, 'allowedTiers': ['macro', 'micro']}],
                               'portalLinks': {'telescope': ['m:auzout', 'm:oldenburg', 'm:hooke', 'm:campani']}},
        'note': 'View coordinates and LOD rules are not historical assertions.'})
    types, rtypes = sorted({item['typeId'] for item in recs}), sorted({item['typeId'] for item in rels})
    artifacts['schemas/history-types.json'] = json_bytes({
        'recordTypes': [{'id': item, 'version': 1, 'fields': [
            {'id': 'name', 'dataType': 'string'}, {'id': 'domain', 'dataType': 'string'},
            {'id': 'date_hint', 'dataType': 'number'}, {'id': 'tier', 'dataType': 'string'},
            {'id': 'review', 'dataType': 'string'}]} for item in types],
        'relationTypes': [{'id': item, 'version': 1,
                           'roles': {'source': {'min': 1, 'max': 1}, 'target': {'min': 1, 'max': 1}},
                           'fields': [{'id': 'description', 'dataType': 'text'}, {'id': 'layer', 'dataType': 'string'},
                                      {'id': 'source_ids', 'dataType': 'array'}, {'id': 'status', 'dataType': 'string'}]}
                          for item in rtypes]})
    artifacts['manifest.json'] = json_bytes({
        'format': 'mailuo-pack', 'formatVersion': '0.5.0', 'id': 'history-of-science', 'version': '0.5.0',
        'title': '数学与物理历史公共骨架及光学细节', 'sourceVersion': '0.4', 'files': files,
        'indexes': {'recordId': 'meta/record-index.json'}, 'schemas': ['schemas/history-types.json'],
        'views': ['views/atlas-overview.json']})

    source_sha = digest(payload)
    id_map = {'sourceSha256': source_sha,
              'records': [{'sourceId': item['id'], 'targetId': item['id'], 'sourceIndex': i,
                           'targetFile': loc[item['id']]['file']} for i, item in enumerate(src['nodes'])],
              'relations': [{'sourceId': item['id'], 'targetId': item['id'], 'sourceIndex': i,
                             'targetFile': 'data/relations/all.jsonl'} for i, item in enumerate(src['edges'])],
              'sources': [{'sourceId': item['id'], 'targetId': item['id'], 'sourceIndex': i,
                           'targetFile': 'data/sources/all.jsonl'} for i, item in enumerate(src['sources'])]}
    artifacts[SOURCE_ATTACHMENT] = payload
    artifacts[ID_MAP_ATTACHMENT] = json_bytes(id_map)
    fixture_sha = digest(FIXTURE.read_bytes()) if FIXTURE.is_file() else None
    is_fixture = source_sha == fixture_sha
    statuses = {}
    for edge in src['edges']:
        status = edge.get('status')
        key = status if isinstance(status, str) else '<missing>'
        statuses[key] = statuses.get(key, 0) + 1
    report = {
        'source': str(source_path), 'sourceVersion': src['version'], 'sourceSha256': source_sha,
        'sourceProvenance': 'repository-fixture' if is_fixture else 'provided-file',
        'productionOriginVerified': False,
        'provenanceNotice': ('The repository V0.4 sample has not been independently verified as an original production snapshot.'
                             if is_fixture else 'The production origin of the provided source has not been independently verified.'),
        'attachments': {'originalSource': SOURCE_ATTACHMENT, 'idMap': ID_MAP_ATTACHMENT,
                        'idMapSha256': digest(artifacts[ID_MAP_ATTACHMENT])},
        'records': len(recs), 'relations': len(rels), 'sources': len(src['sources']), 'recordFiles': len(groups),
        'preservedOriginalRecordPayload': True, 'preservedOriginalRelationPayload': True,
        'statusDistribution': dict(sorted(statuses.items())),
        'notes': ['No historical claim upgraded by migration.',
                  'The source attachment preserves original bytes, source metadata and source order.',
                  'Migration attachments are not declared by the existing pack manifest or preserved by legacy exporters.']}
    artifacts['migration-report.json'] = json_bytes(report)
    return artifacts, report


def write_new_file(path, payload, created_files):
    with path.open('xb') as handle:
        created_files.append(path)
        handle.write(payload)


def publish_new_directory(output, artifacts):
    """Claim the target exclusively; on failure remove only entries created by this call."""
    if os.path.lexists(output):
        raise FileExistsError(f'output already exists: {output}')
    created_files, created_dirs = [], []
    try:
        missing_parents = []
        parent = output.parent
        while not parent.exists():
            if os.path.lexists(parent):
                raise NotADirectoryError(f'output parent is not a directory: {parent}')
            missing_parents.append(parent)
            if parent == parent.parent:
                raise FileNotFoundError(f'no existing output parent: {output.parent}')
            parent = parent.parent
        if not parent.is_dir():
            raise NotADirectoryError(f'output parent is not a directory: {parent}')
        for parent in reversed(missing_parents):
            try:
                parent.mkdir()
                created_dirs.append(parent)
            except FileExistsError:
                if not parent.is_dir():
                    raise
        output.mkdir()  # No exist_ok: prevents replacing an existing or concurrent target.
        created_dirs.append(output)
        for relative, content in artifacts.items():
            path = output.joinpath(*relative.split('/'))
            current = output
            for component in relative.split('/')[:-1]:
                current = current / component
                if current not in created_dirs:
                    current.mkdir()
                    created_dirs.append(current)
            write_new_file(path, content, created_files)
    except Exception as error:
        cleanup_errors = []
        for path in reversed(created_files):
            try:
                path.unlink()
            except OSError as cleanup_error:
                cleanup_errors.append(f'{path}: {cleanup_error}')
        for path in reversed(created_dirs):
            try:
                path.rmdir()
            except OSError as cleanup_error:
                cleanup_errors.append(f'{path}: {cleanup_error}')
        if cleanup_errors:
            raise RuntimeError(f'{error}; could not remove owned partial output: {cleanup_errors}') from error
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', default=str(FIXTURE))
    parser.add_argument('--output', default=str(DEFAULT_OUTPUT))
    parser.add_argument('--overwrite', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.overwrite:
        raise ValueError('--overwrite is not supported; choose a new output directory')
    source = pathlib.Path(args.source).resolve(strict=True)
    requested = pathlib.Path(os.path.abspath(args.output))
    output = requested.parent.resolve() / requested.name
    if os.path.lexists(output):
        raise FileExistsError(f'output already exists: {output}')
    payload = source.read_bytes()
    src = parse_source(payload)
    artifacts, report = prepare(source, payload, src)
    publish_new_directory(output, artifacts)
    # Emit UTF-8 regardless of the Windows console code page.
    sys.stdout.buffer.write(json_bytes(report))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
        print(f'migration failed: {error}', file=sys.stderr)
        sys.exit(1)
