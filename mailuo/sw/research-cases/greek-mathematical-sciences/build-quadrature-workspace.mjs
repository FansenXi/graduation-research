import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {layeredLayout} from '../../dist/layout-engine/src/local-layout.js';

const root=new URL('../../domain-packs/history-seed/',import.meta.url);
const read=(file)=>readFileSync(new URL(file,root),'utf8');
const json=(file)=>JSON.parse(read(file));
const manifest=json('manifest.json');
const rows=(kind)=>manifest.files.filter(file=>file.kind===kind).flatMap(file=>
  read(file.path).trim().split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)));
const pilot=JSON.parse(readFileSync(new URL('quadrature-parabola-pilot.json',import.meta.url),'utf8'));
const schema=json(manifest.schemas[0]);
const views=manifest.views.map(json);
const contextId='context:quadrature-pilot';
const builtAt='2026-11-19T00:00:00Z';
const author='脉络 · 抛物线求积试读';
const field=(id,label,dataType)=>({id,label,dataType});
const recordType='pilot.quadrature.record';
const relationType=(kind)=>'pilot.quadrature.'+kind.replaceAll('_','-');
const historicalStatus=(claim)=>claim.reviewStatus==='inference_pending_review'||claim.claimKind==='scholarly_interpretation'
  ?'inference':'source_claim';
const cited=(item)=>(item.evidence??[]).map(citation=>({kind:'source',id:citation.sourceId,note:citation.locator}));
const editorial=(note)=>[{kind:'editorial',note}];

schema.recordTypes.push({id:recordType,version:1,label:'抛物线求积试读记录',
  fields:[field('name','名称','string'),field('description','材料说明','text'),
    field('tier','粒度','string'),field('kind','对象类别','string')]});
for(const kind of new Set(pilot.relations.map(relation=>relation.kind))){
  schema.relationTypes.push({id:relationType(kind),version:1,label:kind,roles:{source:{min:1},target:{min:1}},
    fields:[field('status','核查状态','string'),field('source_ids','出处 ID','array'),
      field('evidence','对应原文定位','array'),field('claim_kind','主张性质','string'),
      field('pilot_review','试读复核状态','string')]});
}
const newRecords=pilot.records.map(record=>({id:record.id,typeId:recordType,schemaVersion:1,
  fields:{name:record.label,description:record.summary,tier:'micro',kind:record.kind}}));
const newRelations=pilot.relations.map(relation=>({id:relation.id,typeId:relationType(relation.kind),
  schemaVersion:1,roles:relation.roles,fields:{status:historicalStatus(relation),
    source_ids:[...new Set(cited(relation).map(reference=>reference.id))],evidence:relation.evidence,
    claim_kind:relation.claimKind??relation.kind,pilot_review:relation.reviewStatus}}));
const newSources=pilot.sources.map(source=>({id:source.id,title:source.title??source.label??source.id,
  url:source.mirrorUrl??source.url,catalogue_url:source.url,evidence_group:source.evidenceGroup,
  note:[source.edition,source.locator,source.note].filter(value=>typeof value==='string').join(' · ')}));

const memberships=[];
const sections=pilot.sections.map((section,order)=>{
  const id=section.id;
  const members=section.recordIds.map((recordId,index)=>({id:id+':member:'+index,contextId,sectionId:id,
    subject:{kind:'record',id:recordId},role:'试读材料',reason:'材料按专题试读任务组织。',
    order:index,status:'proposed',provenance:editorial('试读材料安排。'),addedBy:author,addedAt:builtAt}));
  memberships.push(...members);
  return {id,contextId,label:section.label,description:section.description,order,membershipIds:members.map(member=>member.id)};
});
const paths=sections.map((section,order)=>({id:contextId+':path:'+order,contextId,label:section.label+' · 阅读路径',
  steps:section.membershipIds.map(membershipId=>({membershipId})),order,provenance:editorial('作者推荐的阅读顺序。')}));
const claims=pilot.claims.map(claim=>({id:claim.id,contextId,subjectIds:[claim.subjectId],activityIds:[],
  statement:claim.statement,evidence:{sourceIds:[...new Set(cited(claim).map(reference=>reference.id))],
    relationIds:[],note:cited(claim).map(reference=>reference.note).filter(Boolean).join('；')},
  interpretation:[claim.assertedBy,claim.claimKind,claim.reviewStatus,claim.notes].filter(Boolean).join(' · '),author:author,
  createdAt:builtAt,reviewStatus:historicalStatus(claim),provenance:cited(claim)}));
const anchors=pilot.anchors.map(anchor=>({id:anchor.id,contextId,
  subject:{kind:'section',id:anchor.subjectId},macroRecordId:anchor.macroRecordId,
  basis:'researcher_defined',status:'draft',reason:anchor.reason??'用于在公共骨架进入试读。',
  provenance:editorial('试读导航。')}));
const context={id:contextId,typeId:'research.context',label:'阿基米德《抛物线求积》试读',
  description:'阅读同一面积结论的两条论证，并检查序言里的学术交流。',
  focusRecordIds:['qp:result:four-thirds'],activityRecordIds:[],claimIds:claims.map(claim=>claim.id),
  sourceIds:newSources.map(source=>source.id),sectionIds:sections.map(section=>section.id),
  pathIds:paths.map(path=>path.id),anchorIds:anchors.map(anchor=>anchor.id),viewIds:[],
  macroAnchorIds:[...new Set(anchors.map(anchor=>anchor.macroRecordId))],
  author,status:'draft',version:1,createdAt:builtAt,updatedAt:builtAt,revisionHistory:[]};
const view=views[0];
// Keep the common navigation skeleton and install only the Greek project as detailed content.
const macroRecords=rows('record').filter(record=>
  view.semanticProjection.overviewTiers.includes(record.fields[view.semanticProjection.granularityField]));
const macroIds=new Set(macroRecords.map(record=>record.id));
const macroRelations=rows('relation').filter(relation=>Object.values(relation.roles).flat().every(id=>macroIds.has(id)));
const macroSourceIds=new Set(macroRelations.flatMap(relation=>relation.fields.source_ids??[]));
const macroSources=rows('source').filter(source=>macroSourceIds.has(source.id));
view.positions=Object.fromEntries(Object.entries(view.positions).filter(([id])=>macroIds.has(id)));
view.semanticProjection={...view.semanticProjection,portalLinks:{},detailBundles:[]};
view.spatial={...view.spatial,groups:[]};
view.crossScaleAnchors=[];
const anchorPositions=context.macroAnchorIds.map(id=>view.positions[id]);
const center=anchorPositions.reduce((sum,point)=>({
  x:sum.x+point.x/anchorPositions.length,y:sum.y+point.y/anchorPositions.length,
}),{x:0,y:0});
const layout=await layeredLayout.layout({
  nodes:newRecords.map(record=>record.id),
  edges:newRelations.filter(relation=>relation.fields.status!=='inference')
    .map(relation=>({source:relation.roles.source[0],target:relation.roles.target[0]})),
  constraints:[{kind:'preference',position:center}],
});
if(layout.conflicts.length)throw Error(layout.conflicts.join('；'));
view.contextLayouts={...view.contextLayouts,[contextId]:{algorithm:layeredLayout.id,positions:layout.positions,fixed:{}}};
const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'pilot:quadrature',schema,views,
  records:[...macroRecords,...newRecords],relations:[...macroRelations,...newRelations],
  sources:[...macroSources,...newSources],contexts:[
    {format:'mailuo-research-context',formatVersion:'0.1',context,sections,memberships,paths,claims,anchors,views:[]}]};

const output=process.argv[2];
if(!output)throw Error('Please provide the output JSON path.');
writeFileSync(resolve(output),JSON.stringify(workspace,null,2));
console.log(`Added ${newRecords.length} records, ${newRelations.length} relations, ${claims.length} claims and ${paths.length} reading paths.`);
