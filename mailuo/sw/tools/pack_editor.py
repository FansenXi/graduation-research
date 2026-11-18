#!/usr/bin/env python3
"""Maintain human-authored JSONL shards without editing monolithic manifest files.

Examples:
 python3 tools/pack_editor.py audit --pack domain-packs/history-of-science
 python3 tools/pack_editor.py add-record --pack domain-packs/history-of-science --topic medieval-math --input new-record.json
 python3 tools/pack_editor.py add-relation --pack domain-packs/history-of-science --topic medieval-math --input new-relation.json

No fuzzy names, automatic causal links, or implicit schema coercion.
"""
import argparse, hashlib, json, re
from pathlib import Path

def data(path):return json.loads(Path(path).read_text(encoding='utf-8'))
def sha(payload):return hashlib.sha256(payload).hexdigest()
def read_jsonl(path):
    return [json.loads(x) for x in path.read_text(encoding='utf-8').splitlines() if x.strip()] if path.exists() else []
def canonical(records):return ''.join(json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n' for x in records).encode('utf8')
def validate(pack):
    manifest=data(pack/'manifest.json')
    assert manifest['format']=='mailuo-pack', 'unsupported manifest'
    schema=data(pack/manifest['schemas'][0]);record_types={t['id']:t for t in schema['recordTypes']};rel_types={t['id']:t for t in schema['relationTypes']}
    records={};relations={};sources={};actual=[]
    for desc in manifest['files']:
        f=pack/desc['path'];payload=f.read_bytes()
        assert sha(payload)==desc['sha256'], f'checksum mismatch {desc["path"]}'
        rows=read_jsonl(f);assert len(rows)==desc['count'],f'row count mismatch {f}'
        dest={'record':records,'relation':relations,'source':sources}[desc['kind']]
        for row in rows:
            assert row['id'] not in dest,f'duplicate ID {row["id"]}'
            dest[row['id']]=row
        actual.append((desc['path'],desc['count']))
    for r in records.values():
        typ=record_types.get(r['typeId']);assert typ is not None,f'unknown type {r["typeId"]}'
        assert r['schemaVersion']==typ['version'],f'schema version mismatch {r["id"]}'
        fields={f['id']:f for f in typ['fields']};assert not (set(r['fields'])-set(fields)),f'undeclared fields {r["id"]}'
        for f in fields.values():assert not(f.get('required') and r['fields'].get(f['id']) in (None,'')),f'missing required field {r["id"]}:{f["id"]}'
    for r in relations.values():
        typ=rel_types.get(r['typeId']);assert typ is not None,f'unknown relation {r["typeId"]}'
        assert r['schemaVersion']==typ['version'],f'schema version mismatch {r["id"]}'
        assert set(r['roles'])<=set(typ['roles']),f'undeclared roles {r["id"]}'
        for name,rule in typ['roles'].items():
            ids=r['roles'].get(name,[]);assert isinstance(ids,list),f'role must be array {r["id"]}'
            assert len(ids)>=rule['min'] and ('max' not in rule or len(ids)<=rule['max']),f'role cardinality {r["id"]}'
            assert all(i in records for i in ids),f'dangling role target {r["id"]}'
            assert all(not rule.get('allowedTypes') or records[i]['typeId'] in rule['allowedTypes'] for i in ids),f'endpoint type {r["id"]}'
        fields={f['id'] for f in typ.get('fields',[])};assert set(r['fields'])<=fields,f'undeclared relation fields {r["id"]}'
    index=data(pack/manifest['indexes']['recordId'])
    assert set(index)==set(records),'record index out of sync'
    for id,location in index.items():assert location['file'] in [x[0] for x in actual],f'invalid record index {id}'
    return {'records':len(records),'relations':len(relations),'sources':len(sources),'shards':len(actual)}

def write_increment(pack,topic,input_path,kind):
    if not re.fullmatch(r'[a-z][a-z0-9-]{1,50}',topic):raise ValueError('topic must use lowercase slug')
    root={'record':'records','relation':'relations','source':'sources'}[kind]
    path=f'data/{root}/{topic}.jsonl';p=pack/path
    source=data(input_path)
    if not isinstance(source,dict) or not isinstance(source.get('id'),str):raise ValueError('input must be a single identified record')
    manifest=data(pack/'manifest.json')
    ids=set()
    for desc in manifest['files']:
        for row in read_jsonl(pack/desc['path']):ids.add(row['id'])
    if source['id'] in ids:raise ValueError(f'ID already exists: {source["id"]}; use explicit revision workflow')
    existing=read_jsonl(p);existing.append(source)
    manifest_path = pack / 'manifest.json'
    index_path = pack / manifest['indexes']['recordId']
    old = p.read_bytes() if p.exists() else None
    original_manifest = manifest_path.read_bytes()
    original_index = index_path.read_bytes() if kind == 'record' else None
    index = json.loads(original_index) if original_index is not None else None
    try:
        p.parent.mkdir(parents=True,exist_ok=True);payload=canonical(existing);p.write_bytes(payload)
        entry=next((e for e in manifest['files'] if e['path']==path),None)
        if entry is None:entry={'path':path,'kind':kind};manifest['files'].append(entry)
        entry.update(count=len(existing),sha256=sha(payload))
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8', newline='\n')
        if index is not None:
            index[source['id']]={'file':path,'typeId':source['typeId']}
            index_path.write_text(json.dumps(index, ensure_ascii=False, indent=2)+'\n', encoding='utf-8', newline='\n')
        print('validation:',validate(pack))
    except Exception:
        if old is None:p.unlink(missing_ok=True)
        else:p.write_bytes(old)
        manifest_path.write_bytes(original_manifest)
        if original_index is not None:
            index_path.write_bytes(original_index)
        raise

def main():
    arg=argparse.ArgumentParser();arg.add_argument('command',choices=['audit','add-record','add-relation','add-source']);arg.add_argument('--pack',required=True);arg.add_argument('--topic');arg.add_argument('--input');args=arg.parse_args()
    pack=Path(args.pack)
    if args.command=='audit':print(json.dumps(validate(pack),ensure_ascii=False));return
    if not args.topic or not args.input:arg.error('add operations require --topic and --input')
    write_increment(pack,args.topic,args.input,args.command.split('-')[1])
if __name__=='__main__':main()
