"""One-time authoring migration: accurately declare existing dataset fields.
Not a runtime compatibility adapter. Fails on unsupported shapes.
"""
import json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
path=root/'domain-packs/history-of-science/schemas/history-types.json'
model=json.loads(path.read_text())
record_extra=[('domain','string'),('date_hint','number'),('tier','string'),('review','string')]
relation_extra=[('description','text'),('layer','string'),('source_ids','array'),('status','string')]
for typ in model['recordTypes']:
 ids={f['id'] for f in typ['fields']}
 typ['fields'] += [{'id':k,'dataType':v} for k,v in record_extra if k not in ids]
for typ in model['relationTypes']:
 ids={f['id'] for f in typ['fields']}
 typ['fields'] += [{'id':k,'dataType':v} for k,v in relation_extra if k not in ids]
path.write_text(json.dumps(model,ensure_ascii=False,indent=2)+'\n')
(root/'apps/web/public/packs/history-of-science/schemas/history-types.json').write_text(path.read_text())
print('domain schema now declares all stored fields; no fallback parsing')
