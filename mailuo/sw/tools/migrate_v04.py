#!/usr/bin/env python3
"""V0.4 -> normalized, sharded v0.5 knowledge pack. Deterministic and loss-preserving."""
import argparse, hashlib, json, pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--source',default=str(ROOT/'tests/fixtures/v04_atlas_data.json'))
parser.add_argument('--output',default=str(ROOT/'domain-packs/_migration-output/history-of-science'))
parser.add_argument('--overwrite',action='store_true')
args=parser.parse_args()
SRC=pathlib.Path(args.source)
OUT=pathlib.Path(args.output)
def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    if (OUT/'manifest.json').exists() and not args.overwrite:
        raise SystemExit('Output already exists. Use --overwrite only for an explicitly disposable target.')
    src=json.loads(SRC.read_text(encoding='utf-8'))
    assert len({n['id'] for n in src['nodes']}) == len(src['nodes'])
    assert len({e['id'] for e in src['edges']}) == len(src['edges'])
    ids={n['id'] for n in src['nodes']}
    assert all(e['from'] in ids and e['to'] in ids for e in src['edges'])
    # Preserve old ids and every source field, including evidence semantics.
    recs=[]; coords={};
    for n in src['nodes']:
        extra={k:v for k,v in n.items() if k not in ('id','label','type','x','y')}
        recs.append({'id':n['id'],'typeId':'history.'+n.get('type','unknown'),'schemaVersion':1,'fields':{'name':n.get('label',''), **extra},'legacy':n})
        coords[n['id']]={'x':n.get('x',0),'y':n.get('y',0)}
    rels=[]
    for e in src['edges']:
        extra={k:v for k,v in e.items() if k not in ('id','from','to','relation')}
        rels.append({'id':e['id'],'typeId':'history.rel.'+e.get('relation','unknown'),'schemaVersion':1,'roles':{'source':[e['from']],'target':[e['to']]},'fields':extra,'legacy':e})
    # Small shards by topic/tier, efficient enough for authoring. Future compactor can re-shard.
    groups={}
    for n in recs:
        t=n['fields'].get('tier','other'); d=n['fields'].get('domain','other')
        groups.setdefault((str(t),str(d)),[]).append(n)
    files=[]; loc={}
    for (tier,domain), group in sorted(groups.items()):
        name=f'data/records/{tier}-{domain}.jsonl'
        p=OUT/name;p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(''.join(json.dumps(n,ensure_ascii=False,sort_keys=True)+'\n' for n in sorted(group,key=lambda x:x['id'])),encoding='utf-8')
        files.append({'path':name,'kind':'record','count':len(group),'sha256':sha(p)})
        for n in group:loc[n['id']]={'file':name,'typeId':n['typeId']}
    for name,collection,kind in [('data/relations/all.jsonl',rels,'relation'),('data/sources/all.jsonl',src['sources'],'source')]:
        p=OUT/name;p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text(''.join(json.dumps(n,ensure_ascii=False,sort_keys=True)+'\n' for n in sorted(collection,key=lambda x:x['id'])),encoding='utf-8')
        files.append({'path':name,'kind':kind,'count':len(collection),'sha256':sha(p)})
    write(OUT/'meta/record-index.json',loc)
    write(OUT/'views/atlas-overview.json',{'id':'history.atlas-overview','positions':coords,'semanticLevels':[{'id':'overview','tier':'macro'},{'id':'research','tier':'micro'}], 'semanticProjection':{'rules':[{'id':'overview','enterZoom':0,'exitZoom':0,'allowedTiers':['macro']},{'id':'research','enterZoom':1.65,'exitZoom':1.42,'allowedTiers':['macro','micro']}],'portalLinks':{'telescope':['m:auzout','m:oldenburg','m:hooke','m:campani']}},'note':'View coordinates and LOD rules are not historical assertions.'})
    types=sorted({n['typeId'] for n in recs}); rtypes=sorted({e['typeId'] for e in rels})
    write(OUT/'schemas/history-types.json',{'recordTypes':[{'id':x,'version':1,'fields':[{'id':'name','dataType':'string'},{'id':'domain','dataType':'string'},{'id':'date_hint','dataType':'number'},{'id':'tier','dataType':'string'},{'id':'review','dataType':'string'}]} for x in types], 'relationTypes':[{'id':x,'version':1,'roles':{'source':{'min':1,'max':1},'target':{'min':1,'max':1}},'fields':[{'id':'description','dataType':'text'},{'id':'layer','dataType':'string'},{'id':'source_ids','dataType':'array'},{'id':'status','dataType':'string'}]} for x in rtypes]})
    manifest={'format':'mailuo-pack','formatVersion':'0.5.0','id':'history-of-science','version':'0.5.0','title':'数学与物理历史公共骨架及光学细节','sourceVersion':'0.4','files':files,'indexes':{'recordId':'meta/record-index.json'},'schemas':['schemas/history-types.json'],'views':['views/atlas-overview.json']}
    write(OUT/'manifest.json',manifest)
    report={'source':str(SRC),'records':len(recs),'relations':len(rels),'sources':len(src['sources']),'recordFiles':len(groups),'preservedOriginalRecordPayload':True,'preservedOriginalRelationPayload':True,'statusDistribution':{v:sum(e.get('status')==v for e in src['edges']) for v in sorted({e.get('status') for e in src['edges']})},'notes':['No historical claim upgraded by migration','Original payload kept under legacy for lossless round-trip','v0.5 starter pack is an import contract, not completed Vue application']}
    write(OUT/'migration-report.json',report)
    print(json.dumps(report,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
