import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {parseResearchContextDocuments} from '../dist/context-engine/src/index.js';

const root=resolve(import.meta.dirname,'..');
const pack=resolve(root,'domain-packs/history-seed');
const read=path=>JSON.parse(readFileSync(resolve(pack,path),'utf8'));
const manifest=read('manifest.json');
const rows=kind=>manifest.files.filter(file=>file.kind===kind).flatMap(file=>readFileSync(resolve(pack,file.path),'utf8').trim().split('\n').map(line=>JSON.parse(line)));
const records=new Map(rows('record').map(record=>[record.id,record]));
const relations=rows('relation');
const sources=rows('source');
const refs={recordIds:new Set(records.keys()),relationIds:new Set(relations.map(row=>row.id)),sourceIds:new Set(sources.map(row=>row.id))};
const author='脉络项目';
const at='2026-11-18T00:00:00+08:00';
const specs=[
 ['telescope','望远镜、磨镜与观测实践',['lens','telescope','galobs','optics','printing'],['rs-a5','rs-a14','seed:source:mb01'],[
  ['manufacturing','仪器制造与镜片技术',['m:lens','m:grinder','m:campani-lens','m:campani','galilean','keplerian','patent'],[['lens',1],['telescope',.85]]],
  ['letters','磨镜讨论与书信传递',['m:critique','m:l1665','m:l1666','m:l1666may','m:hooke','m:auzout','m:oldenburg','m:huygens'],[['telescope',1],['optics',.8]]],
  ['observation','观测与刊行',['m:jupiter','early-observation','harriot','starry','m:publication'],[['galobs',1],['telescope',.85],['printing',.75]]],
 ]],
 ['timekeeping','摆研究、钟表制造与航海计时',['pendulum','measurement','craft','navigation','galobs'],['seed:source:mb04','source:utrecht-clock-contract','source:coster-fromanteel-contract'],[
  ['pendulum','摆的研究问题',['isochronism','galileo','m:huygens'],[['pendulum',1],['measurement',.85]]],
  ['clocks','摆钟与制造实践',['pendulum-clock','coster','fromanteel','clockmaking','utrecht-clock-contracting','utrecht-tower-clock','utrecht-clock-contract','utrecht-cathedral-chapter'],[['craft',1],['measurement',.85]]],
  ['transmission','作坊协作与技术传播',['john-fromanteel','fromanteel-workshop-contracting','coster-fromanteel-contract','coster','clockmaking'],[['craft',1],['measurement',.8]]],
  ['at-sea','航海应用与使用限制',['sea-trial'],[['navigation',1],['measurement',.9],['galobs',.84]]],
 ]],
 ['tycho-kepler','第谷观测体系与鲁道夫星表',['tycho','measurement','kepler','ephemerides','log'],['seed:source:mb02'],[
  ['observing','仪器、助手与观测工作',['hven','quadrant','assistants','observing'],[['tycho',1],['measurement',.85]]],
  ['reducing','数据整理与数学研究',['reducing','kepler'],[['kepler',1],['tycho',.85]]],
  ['tables','星表与对数计算',['rudolphine','log-computation'],[['log',1],['ephemerides',.9],['kepler',.84]]],
 ]],
];
const activityTypes=new Set(['history.event','history.research_practice','history.practice']);
const questions={
 telescope:['镜片和仪器的制造涉及哪些工艺和人员？','书信怎样记录磨镜技术的讨论？','仪器使用形成了哪些观测和刊行记录？'],
 timekeeping:['摆的研究涉及哪些计时问题？','摆钟的制造怎样连接设计与工匠实践？','作坊合同能说明哪些工匠分工，传播中的哪些环节仍需核查？','船上使用为计时提出了哪些条件？'],
 'tycho-kepler':['大型仪器观测需要哪些人员与工作？','观测资料经过哪些整理环节？','星表的编制利用了哪些计算方法？'],
};
const editorial=note=>({kind:'editorial',note});
const documents=specs.map(([key,label,macroAnchorIds,sourceIds,groups])=>{
 const id='context:'+key;
 const sections=[],memberships=[],anchors=[];
 groups.forEach(([code,title,memberIds,targets],order)=>{
  const sectionId=id+':section:'+code;
  const section={id:sectionId,contextId:id,label:title,order,membershipIds:[]};
  sections.push(section);
  memberIds.forEach((recordId,position)=>{
   const record=records.get(recordId);
   if(!record)throw Error('Missing member: '+recordId);
   const membershipId=sectionId+':'+recordId;
   const kind=activityTypes.has(record.typeId)?'activity':'record';
   section.membershipIds.push(membershipId);
   const reason='供专题读者检索'+title+'相关记录。';
   memberships.push({id:membershipId,contextId:id,sectionId,subject:{id:recordId,kind},role:record.typeId,reason,order:position,status:'proposed',
    provenance:[editorial(reason)],addedBy:author,addedAt:at});
  });
  for(const [macroRecordId,weight] of targets){
   const reason='将「'+title+'」回映到相关骨架区域。';
   anchors.push({id:sectionId+':anchor:'+macroRecordId,contextId:id,subject:{kind:'section',id:sectionId},macroRecordId,weight,
    basis:'researcher_defined',reason,status:'draft',provenance:[editorial(reason)]});
  }
 });
 const claims=[];
 // An existing catalogue attribution supplies a checkable statement without promoting its status.
 if(key==='telescope'){
  const relation=relations.find(row=>row.id==='c070');
  claims.push({id:id+':claim:grinder-letter',contextId:id,subjectIds:Object.values(relation.roles).flat(),activityIds:[],
   statement:relation.fields.description,evidence:{sourceIds:relation.fields.source_ids,relationIds:[relation.id]},reviewStatus:'catalogued',author,createdAt:at,
   provenance:[{kind:'relation',id:relation.id}]});
 }
 if(key==='timekeeping'){
  const relation=relations.find(row=>row.typeId==='history.rel.documented_by'&&row.roles.source.includes('utrecht-clock-contracting'));
  claims.push({id:id+':claim:utrecht-contract-terms',contextId:id,
   subjectIds:['coster','utrecht-cathedral-chapter','utrecht-tower-clock','utrecht-clock-contract'],activityIds:['utrecht-clock-contracting'],
   statement:relation.fields.description,evidence:{sourceIds:relation.fields.source_ids,relationIds:[relation.id],
    note:'附录 III，第 77 页合同正文。文首记 1658 年 4 月 19 日，末尾科斯特署于海牙，记 5 月 1 日。参事会 5 月 3 日批准见编者注。条款本身只支持合同义务。'},
   reviewStatus:'source_claim',author,createdAt:at,provenance:[{kind:'relation',id:relation.id}]});
 }
 if(key==='timekeeping'){
  const relation=relations.find(row=>row.typeId==='history.rel.documented_by'&&row.roles.source.includes('fromanteel-workshop-contracting'));
  claims.push({id:id+':claim:workshop-contract',contextId:id,
   subjectIds:['coster','john-fromanteel','coster-fromanteel-contract'],activityIds:['fromanteel-workshop-contracting'],
   statement:relation.fields.description,evidence:{sourceIds:relation.fields.source_ids,relationIds:[relation.id],
    note:'附录第 21–22 页合同正文。条款支持作坊工作及支付约定；所谓「秘密」的内容和传授方向在编者注中有多种解释，合同本身不足以确定跨国技术传播路径。'},
   reviewStatus:'source_claim',author,createdAt:at,provenance:[{kind:'relation',id:relation.id}]});
 }
 const sectionIds=sections.map(row=>row.id);
 const episodes=sections.map((section,i)=>({id:section.id+':episode',sectionId:section.id,label:section.label,
  question:questions[key][i],membershipIds:section.membershipIds,
  claimIds:key==='telescope'&&i===1?claims.map(claim=>claim.id):claims.filter(claim=>memberships.some(member=>member.sectionId===section.id&&claim.activityIds.includes(member.subject.id))).map(claim=>claim.id)}));
 const paths=[{id:id+':path',contextId:id,label:'专题阅读路径',order:0,steps:sectionIds.map(sectionId=>({sectionId})),
  provenance:[editorial('编排阅读顺序。')]}];
 const views=['topic_overview','activity_view','evidence_view'].map((level,index)=>({id:id+':view:'+level,contextId:id,level,
  label:['专题概览','研究活动','对象及证据'][index],visibleSectionIds:sectionIds}));
 return {format:'mailuo-research-context',formatVersion:'0.1',context:{id,typeId:'research.context',label,
  description:'根据现有科技史种子语料编排的研究语境示例。',focusRecordIds:macroAnchorIds.slice(0,2),macroAnchorIds,sourceIds,
  activityRecordIds:[...new Set(memberships.filter(row=>row.subject.kind==='activity').map(row=>row.subject.id))],
  sectionIds,anchorIds:anchors.map(row=>row.id),pathIds:paths.map(row=>row.id),viewIds:views.map(row=>row.id),claimIds:claims.map(row=>row.id),
  status:'draft',author,version:key==='timekeeping'?3:1,createdAt:at,updatedAt:at,revisionHistory:[{revision:1,at,author,summary:'从种子语料生成研究语境',ops:0},
   ...(key==='timekeeping'?[{revision:2,at,author,summary:'补入塔钟改装及合同出处',ops:5},{revision:3,at,author,summary:'补入作坊合同与技术传播研究单元',ops:4}]:[])],
  coverageGaps:['现有分片仅覆盖选定实例。待补原始文献位置及部分关系的证据核查。']},sections,memberships,anchors,paths,views,claims,episodes};
});
parseResearchContextDocuments(documents,refs);
manifest.contexts=specs.map(([key])=>'data/contexts/'+key+'.json');
const view=read(manifest.views[0]);
view.contextProjection={levels:[
 {id:'skeleton',label:'公共骨架',minScale:0,maxScale:1.05,contextVisible:false,sections:'none',memberships:'none',claims:false},
 {id:'topic',label:'专题概览',minScale:1.05,maxScale:1.65,contextVisible:true,sections:'headers',memberships:'none',claims:false},
 {id:'activities',label:'研究活动',minScale:1.65,maxScale:2.1,contextVisible:true,sections:'all',memberships:'activities',claims:false},
 {id:'evidence',label:'对象及证据',minScale:2.1,maxScale:100,contextVisible:true,sections:'all',memberships:'all',claims:true},
]};
const check=process.argv.includes('--check');
for(const destination of [pack,resolve(root,'apps/web-react/public/packs/history-seed')]){
 for(const [path,data] of [['manifest.json',manifest],[manifest.views[0],view],...manifest.contexts.map((path,index)=>[path,documents[index]])]){
  const file=resolve(destination,path),content=JSON.stringify(data,null,2)+'\n';
  if(check){if(readFileSync(file,'utf8')!==content)throw Error('Regenerate '+file);}
  else {mkdirSync(dirname(file),{recursive:true});writeFileSync(file,content);}
 }
}
console.log({contexts:documents.length,records:records.size,relations:relations.length,sources:sources.length,
 memberships:documents.reduce((sum,doc)=>sum+doc.memberships.length,0)});
