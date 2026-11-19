import {readFileSync,writeFileSync} from 'node:fs';

const output=process.argv[2];
if(!output)throw Error('Please provide the output JSON path.');
const base=new URL('../../domain-packs/history-seed/',import.meta.url);
const read=(path)=>readFileSync(new URL(path,base),'utf8');
const json=(path)=>JSON.parse(read(path));
const manifest=json('manifest.json');
const rows=(kind)=>manifest.files.filter(file=>file.kind===kind).flatMap(file=>
  read(file.path).trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)));
const document=json('data/contexts/timekeeping.json');
const view=json(manifest.views[0]);
const semantic=view.semanticProjection;
const sourceIds=new Set(document.context.sourceIds);
const caseIds=new Set([
  ...document.context.focusRecordIds,...document.context.activityRecordIds,...document.context.macroAnchorIds,
  ...document.memberships.filter(member=>member.subject.kind!=='claim').map(member=>member.subject.id),
  ...document.claims.flatMap(claim=>[...claim.subjectIds,...claim.activityIds]),
]);
const records=rows('record').filter(record=>
  caseIds.has(record.id)||semantic.overviewTiers.includes(record.fields[semantic.granularityField]));
const recordIds=new Set(records.map(record=>record.id));
const relations=rows('relation').filter(relation=>Object.values(relation.roles).flat().every(id=>recordIds.has(id)));
for(const relation of relations)for(const id of relation.fields.source_ids??[])sourceIds.add(id);
for(const claim of document.claims)for(const id of claim.evidence.sourceIds)sourceIds.add(id);
const sources=rows('source').filter(source=>sourceIds.has(source.id));

view.positions=Object.fromEntries(Object.entries(view.positions).filter(([id])=>recordIds.has(id)));
semantic.portalLinks=Object.fromEntries(Object.entries(semantic.portalLinks).flatMap(([id,targets])=>{
  const visible=targets.filter(target=>recordIds.has(target));
  return recordIds.has(id)&&visible.length?[[id,visible]]:[];
}));
semantic.detailBundles=semantic.detailBundles.filter(bundle=>bundle.id==='mb04');
view.spatial.groups=view.spatial.groups.filter(group=>group.id==='mb04');
view.crossScaleAnchors=view.crossScaleAnchors.filter(anchor=>
  recordIds.has(anchor.recordId)&&recordIds.has(anchor.macroRecordId));

const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'case:timekeeping',
  schema:json(manifest.schemas[0]),views:[view],records,relations,sources,contexts:[document]};
writeFileSync(output,JSON.stringify(workspace,null,2));
console.log(`Clock workspace with ${records.length} records, ${relations.length} relations and ${sources.length} sources.`);
