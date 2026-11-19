// Generic spatial / presentation policy generator for domain packs.
//
// Pack-specific navigation policy (layers, groups, anchors, visual rules, type labels, evidence
// policy, skeleton-edge expansions) lives in `POLICIES`, keyed by pack id. The generator itself is
// pack-agnostic: it reads the manifest/schema/data of the requested pack, validates every policy
// reference against the actual data, and writes only view-layer fields:
//   `spatial`, `crossScaleAnchors`, `visuals`, `presentation`.
// Historical records, relations and sources are never modified.
//
// Run from sw/: node tools/build_spatial_policy.mjs [--check] [--pack=history-of-science]
import fs from 'node:fs';
import path from 'node:path';

const root=path.resolve(import.meta.dirname,'..');
const packsRoot=path.join(root,'domain-packs');

// Curated multi-anchor navigation policy for the 24 micro records of the telescope case.
// Weights and mappingType are view/navigation decisions; `basis` records where the link comes from.
const historyAnchors={
  'm:auzout':[['telescope',.9,'correspondence','view:portal+telescope-correspondence'],['optics',.45,'domain','view:optics-domain']],
  'm:oldenburg':[['telescope',.85,'correspondence','view:portal+telescope-correspondence'],['printing',.5,'publication','view:publication-network']],
  'm:hooke':[['hooke',.8,'person','view:person-identity'],['lens',.75,'instrument','view:instrument-practice'],['telescope',.55,'correspondence','view:telescope-correspondence']],
  'm:campani':[['lens',.8,'instrument','view:instrument-practice'],['telescope',.6,'correspondence','view:telescope-correspondence']],
  'm:campani-lens':[['lens',.85,'practice','view:instrument-practice'],['telescope',.35,'instrument','view:telescope-instrument']],
  'm:grinder':[['lens',.9,'practice','view:instrument-practice'],['telescope',.35,'instrument','view:telescope-instrument']],
  'm:lens':[['lens',1,'instrument','relation:c065:lens->m:lens'],['telescope',.8,'instrument','relation:c066:telescope->m:lens']],
  'm:parabolic':[['lens',.75,'practice','view:instrument-practice'],['telescope',.3,'instrument','view:telescope-instrument']],
  'm:market':[['lens',.5,'economic','view:economic-context'],['telescope',.25,'economic','view:telescope-context']],
  'm:royal':[['printing',.55,'institution','view:publication-network'],['telescope',.3,'institution','view:telescope-context']],
  'm:publication':[['printing',.8,'publication','view:publication-network']],
  'm:jupiter':[['galobs',.9,'observation','relation:c067:galobs->m:jupiter'],['telescope',.3,'observation','view:telescope-observation']],
  'm:l1665':[['telescope',.65,'correspondence','view:telescope-correspondence'],['optics',.45,'domain','view:optics-domain'],['galobs',.3,'observation','view:astronomy-observation']],
  'm:l1666':[['telescope',.65,'correspondence','view:telescope-correspondence'],['optics',.45,'domain','view:optics-domain'],['lens',.35,'instrument','view:instrument-practice']],
  'm:l1666may':[['telescope',.65,'correspondence','view:telescope-correspondence'],['galobs',.45,'observation','view:astronomy-observation'],['optics',.35,'domain','view:optics-domain']],
  'm:oldboyle':[['boyle',.6,'person','view:person-identity'],['telescope',.45,'correspondence','view:telescope-correspondence'],['optics',.3,'domain','view:optics-domain']],
  'm:oldfinch':[['telescope',.5,'correspondence','view:telescope-correspondence'],['lens',.45,'instrument','view:instrument-practice']],
  'm:oldhuy':[['huygens',.6,'person','view:person-identity'],['telescope',.45,'correspondence','view:telescope-correspondence'],['optics',.3,'domain','view:optics-domain']],
  'm:boyle':[['boyle',.85,'person','view:person-identity'],['vacuum',.35,'experiment','view:experiment-context'],['telescope',.25,'correspondence','view:telescope-correspondence']],
  'm:burattini':[['telescope',.45,'correspondence','view:telescope-correspondence'],['lens',.35,'instrument','view:instrument-practice']],
  'm:critique':[['lens',.7,'event','view:instrument-debate'],['telescope',.3,'correspondence','view:telescope-correspondence']],
  'm:exchange':[['optics',.6,'correspondence','view:optics-domain'],['printing',.45,'publication','view:publication-network']],
  'm:finch':[['telescope',.45,'person','view:telescope-correspondence'],['lens',.3,'instrument','view:instrument-practice'],['printing',.25,'publication','view:publication-network']],
  'm:huygens':[['huygens',.75,'person','view:person-identity'],['pendulum',.4,'mechanics','view:mechanics-context'],['telescope',.45,'correspondence','view:telescope-correspondence']],
};

const historyVisuals={
  nodeTypes:{
    'history.knowledge_topic':{tone:'topic',size:1},
    'history.knowledge_infrastructure':{tone:'infrastructure',size:.95},
    'history.instrument_technology':{tone:'instrument',size:.95},
    'history.instrument':{tone:'instrument',size:.82},
    'history.practice':{tone:'practice',size:.82},
    'history.research_practice':{tone:'practice',size:.82},
    'history.person':{tone:'person',size:.78},
    'history.document':{tone:'document',size:.7},
    'history.work':{tone:'work',size:.78},
    'history.event':{tone:'event',size:.85},
    'history.institution':{tone:'institution',size:.88},
    'history.economic':{tone:'economic',size:.74},
  },
  relationTypes:{
    'history.rel.corresponded_with':{directed:true,dynamic:'pulse',tone:'correspondence'},
    'history.rel.addressed_to':{directed:true,dynamic:'pulse',tone:'correspondence'},
    'history.rel.authored':{directed:true,tone:'authorship'},
    'history.rel.mentions':{directed:true,tone:'evidence'},
    'history.rel.mentioned_in':{directed:true,tone:'evidence'},
    'history.rel.discusses':{directed:true,tone:'evidence'},
    'history.rel.documented_by':{directed:true,tone:'evidence'},
    'history.rel.attributed_to':{directed:true,tone:'evidence'},
    'history.rel.drilldown':{directed:true,dynamic:'paint',tone:'drilldown'},
    'history.rel.transmission':{directed:true,dynamic:'pulse',tone:'transmission'},
    'history.rel.enables':{directed:true,tone:'dependency'},
    'history.rel.foundation':{directed:true,tone:'dependency'},
    'history.rel.method':{directed:true,tone:'dependency'},
    'history.rel.instrument':{directed:true,tone:'dependency'},
    'history.rel.feedback':{directed:true,tone:'feedback'},
    'history.rel.publication':{directed:true,tone:'publication'},
    'history.rel.collaboration':{tone:'collaboration'},
    'history.rel.associated_with':{tone:'context'},
    'history.rel.context':{tone:'context'},
    'history.rel.revision':{tone:'revision'},
    'history.rel.experiment':{tone:'experiment'},
    'history.rel.data':{tone:'data'},
    'history.rel.mediated_by':{tone:'context'},
    'history.rel.institutional_context':{tone:'context'},
    'history.rel.economic_context':{tone:'context'},
  },
};

// Pack policies: everything that is pack-specific about the 3D/presentation policy. A new pack only
// needs its own entry here; the generator, validation and contract stay shared.
const POLICIES={
  'history-of-science':{
    spatial:{
      version:1,
      unitScale:.01,
      // Three explicit stacked semantic planes; camera depth movement passes through them in order.
      layers:[
        {id:'overview',label:'宏观知识层',semanticLevel:'overview',depth:0,localScale:1},
        {id:'meso',label:'专题与技术层',semanticLevel:'meso',depth:-2.2,localScale:.75},
        {id:'research',label:'研究活动与文献层',semanticLevel:'research',depth:-4.4,localScale:.5,strata:[
          {id:'practice',label:'仪器与实践',types:['history.instrument','history.instrument_technology','history.practice','history.research_practice'],offsetY:1.8},
          {id:'event',label:'事件与争论',types:['history.event'],offsetY:.6},
          {id:'document',label:'书信与文献',types:['history.document','history.work'],offsetY:-.7},
          {id:'people',label:'人物与机构',types:['history.person','history.institution','history.economic'],offsetY:-2},
        ]},
      ],
      // Mid-scale groups are view-only aggregations (never historical records); each one links several
      // macro objects to the micro records that belong to it.
      groups:[
        {id:'optics-instruments',label:'光学仪器与制造实践',macroIds:['lens','telescope','optics'],offsetX:-3.2,
          memberIds:['m:lens','m:campani-lens','m:grinder','m:parabolic','m:market','m:campani','m:critique','m:exchange']},
        {id:'observation-correspondence',label:'天文观测与学术通信',macroIds:['galobs','telescope','printing'],offsetX:0,
          memberIds:['m:jupiter','m:l1665','m:l1666','m:l1666may','m:auzout','m:oldenburg','m:finch','m:oldfinch','m:burattini','m:royal']},
        {id:'people-institutions',label:'人物、机构与出版',macroIds:['huygens','boyle','hooke','printing'],offsetX:3.2,
          memberIds:['m:boyle','m:oldboyle','m:huygens','m:oldhuy','m:hooke','m:publication']},
      ],
      layerBands:{mesoStart:1.05,mesoFull:1.35},
      anchorEmphasis:.85,
      contextOpacity:.3,
    },
    anchors:historyAnchors,
    visuals:historyVisuals,
    presentation:{
      organizationView:{lineageIds:['lineage:telescope-events'],planeDepth:-.2,skeletonEmphasis:.55,anchorLineOpacity:.42},
      fieldRoles:{label:'name',date:'date_hint',tier:'tier',scope:'domain',evidenceStatus:'review',typeLabel:''},
      evidencePolicy:{
        relationStatusField:'status',
        reviewWeightByStatus:{candidate:.55,archival_metadata:.8,catalogued:1,verified:1},
        defaultReviewWeight:.7,
        dashedStatuses:['candidate','inference','contested','source_claim'],
        statusLabels:{archival_metadata:'档案元数据'},
      },
      typeLabels:{
        'history.knowledge_topic':'知识主题',
        'history.knowledge_infrastructure':'知识基础设施',
        'history.instrument_technology':'仪器技术',
        'history.instrument':'仪器',
        'history.practice':'实践',
        'history.research_practice':'研究实践',
        'history.person':'人物',
        'history.document':'文献',
        'history.work':'著作',
        'history.event':'事件',
        'history.institution':'机构',
        'history.economic':'经济',
      },
    },
    // Presentation-only skeleton expansions: the direct macro relation A—B can later be rendered
    // as A—a—B through real detail relations. Parsed/validated only in this increment; not rendered.
    connectionExpansions:[
      {
        id:'cx:lens-telescope-through-m-lens',
        label:'透镜加工 → 望远镜（经 m:lens 档案）',
        baseRelationId:'base:c026',
        entryRecordId:'lens',
        exitRecordId:'telescope',
        detailRelationIds:['c065','c066'],
        spineRecordIds:['m:lens'],
        enterScale:1.65,
        exitScale:1.42,
        provenance:'view:spatial-expansion; base:c026 enables; c065/c066 drilldown',
        coverageGaps:['微观链仅有 1 条档案记录（m:lens），没有更多中间文献'],
      },
      {
        id:'cx:telescope-lens-through-m-lens',
        label:'望远镜需求 → 镜片工艺（经 m:lens 档案）',
        baseRelationId:'base:c049',
        entryRecordId:'telescope',
        exitRecordId:'lens',
        detailRelationIds:['c066','c065'],
        spineRecordIds:['m:lens'],
        enterScale:1.65,
        exitScale:1.42,
        provenance:'view:spatial-expansion; base:c049 feedback; c066/c065 drilldown',
        coverageGaps:['微观链仅有 1 条档案记录（m:lens），没有更多中间文献'],
      },
    ],
  },
};

// Visual tone -> shared visual token. The web renderer resolves token paths against its token table;
// a token only names an existing colour, it does not invent a new visual language.
const NODE_TONE_TOKENS={
  topic:'node.topic',infrastructure:'node.infrastructure',instrument:'node.instrument',practice:'node.practice',
  person:'node.person',document:'node.document',work:'node.work',event:'node.event',institution:'node.institution',
  economic:'node.economic',unknown:'node.unknown',
};
const EDGE_TONE_TOKENS={correspondence:'coolSoft',drilldown:'edge.drilldown',dependency:'warmFaint',context:'edge.base'};

function parseArgs(argv){
  const options={check:false,pack:'history-of-science'};
  for(const arg of argv){
    if(arg==='--check')options.check=true;
    else if(arg.startsWith('--pack='))options.pack=arg.slice('--pack='.length);
    else throw Error(`unknown argument ${arg}`);
  }
  return options;
}
function loadJson(file){return JSON.parse(fs.readFileSync(file,'utf8'));}
function readPack(packDir){
  const manifest=loadJson(path.join(packDir,'manifest.json'));
  if(!manifest.schemas?.[0])throw Error('pack manifest declares no schema');
  if(!manifest.views?.[0])throw Error('pack manifest declares no view');
  const schema=loadJson(path.join(packDir,manifest.schemas[0]));
  const view=loadJson(path.join(packDir,manifest.views[0]));
  const records=new Map();
  for(const descriptor of manifest.files.filter(file=>file.kind==='record')){
    for(const line of fs.readFileSync(path.join(packDir,descriptor.path),'utf8').trim().split('\n')){
      if(!line.trim())continue;
      const record=JSON.parse(line);
      records.set(record.id,record);
    }
  }
  const relations=new Map();
  for(const descriptor of manifest.files.filter(file=>file.kind==='relation')){
    for(const line of fs.readFileSync(path.join(packDir,descriptor.path),'utf8').trim().split('\n')){
      if(!line.trim())continue;
      const relation=JSON.parse(line);
      relations.set(relation.id,relation);
    }
  }
  return {manifest,schema,view,records,relations,viewPath:path.join(packDir,manifest.views[0])};
}

function validatePolicy(pack,policy){
  const {schema,view,records,relations}=pack;
  const recordTypes=new Map(schema.recordTypes.map(type=>[type.id,type]));
  const relationTypes=new Map(schema.relationTypes.map(type=>[type.id,type]));
  const declaredFields=new Set(schema.recordTypes.flatMap(type=>type.fields.map(field=>field.id)));
  const semantic=view.semanticProjection??{};
  const granularityField=typeof semantic.granularityField==='string'?semantic.granularityField:'tier';
  const tierOf=id=>records.get(id)?.fields[granularityField];
  const overviewTiers=new Set(semantic.overviewTiers??[]);
  const detailTiers=new Set((semantic.rules??[]).flatMap(rule=>rule.allowedTiers??[]).filter(tier=>!overviewTiers.has(tier)));
  const requireRecord=(id,label)=>{if(!records.has(id))throw Error(`${label} refers to missing record ${id}`);};
  const requireRelation=(id,label)=>{if(!relations.has(id))throw Error(`${label} refers to missing relation ${id}`);};

  for(const id of Object.keys(view.positions??{}))requireRecord(id,'view position');
  // Layer/group references.
  const layerIds=new Set();
  for(const layer of policy.spatial.layers){
    if(layerIds.has(layer.id))throw Error(`duplicate spatial layer ${layer.id}`);
    layerIds.add(layer.id);
    for(const stratum of layer.strata??[])for(const typeId of stratum.types)if(!recordTypes.has(typeId))throw Error(`stratum ${stratum.id} refers to unknown record type ${typeId}`);
  }
  const groupIds=new Set();
  for(const group of policy.spatial.groups??[]){
    if(groupIds.has(group.id))throw Error(`duplicate spatial group ${group.id}`);
    groupIds.add(group.id);
    for(const id of group.macroIds){requireRecord(id,`group ${group.id} macroIds`);if(!overviewTiers.has(String(tierOf(id))))throw Error(`group ${group.id} macro ${id} is not an overview-tier record`);}
    for(const id of group.memberIds??[])requireRecord(id,`group ${group.id} memberIds`);
  }
  // Visual rules.
  for(const typeId of Object.keys(policy.visuals.nodeTypes??{}))if(!recordTypes.has(typeId))throw Error(`visual nodeTypes refers to unknown record type ${typeId}`);
  for(const typeId of Object.keys(policy.visuals.relationTypes??{}))if(!relationTypes.has(typeId))throw Error(`visual relationTypes refers to unknown relation type ${typeId}`);
  // Presentation declarations must reference declared schema fields and types.
  for(const [role,field] of Object.entries(policy.presentation.fieldRoles??{}))if(field&&!declaredFields.has(field))throw Error(`presentation.fieldRoles.${role} refers to undeclared field ${field}`);
  for(const typeId of Object.keys(policy.presentation.typeLabels??{}))if(!recordTypes.has(typeId))throw Error(`presentation.typeLabels refers to unknown record type ${typeId}`);
  // Anchors: derived links must exist and every detail record must be anchored.
  const anchors=[];
  for(const [recordId,entries] of Object.entries(policy.anchors)){
    requireRecord(recordId,'anchor source');
    if(!detailTiers.has(String(tierOf(recordId))))throw Error(`anchor source ${recordId} is not a detail-tier record`);
    for(const [macroRecordId,weight,mappingType,basis] of entries){
      requireRecord(macroRecordId,`anchor target (from ${recordId})`);
      if(!overviewTiers.has(String(tierOf(macroRecordId))))throw Error(`anchor target ${macroRecordId} is not macro tier`);
      if(typeof weight!=='number'||weight<0||weight>1)throw Error(`anchor ${recordId}->${macroRecordId} weight must be within 0..1`);
      anchors.push({recordId,macroRecordId,weight,mappingType,basis});
    }
  }
  for(const [id,record] of records)if(detailTiers.has(String(tierOf(id)))&&!anchors.some(anchor=>anchor.recordId===id))throw Error(`detail record without anchor: ${id}`);
  // Connection expansions: ids must exist, base relation must connect entry/exit, detail relations must
  // walk entry -> spine -> exit, and zoom thresholds must be ordered (exitScale < enterScale).
  const seenExpansions=new Set();
  for(const expansion of policy.connectionExpansions??[]){
    if(seenExpansions.has(expansion.id))throw Error(`duplicate connection expansion ${expansion.id}`);
    seenExpansions.add(expansion.id);
    requireRelation(expansion.baseRelationId,`expansion ${expansion.id} baseRelationId`);
    requireRecord(expansion.entryRecordId,`expansion ${expansion.id} entryRecordId`);
    requireRecord(expansion.exitRecordId,`expansion ${expansion.id} exitRecordId`);
    for(const id of expansion.spineRecordIds)requireRecord(id,`expansion ${expansion.id} spineRecordIds`);
    if(expansion.detailRelationIds.length!==expansion.spineRecordIds.length+1)throw Error(`expansion ${expansion.id}: detailRelationIds must contain spineRecordIds.length + 1 relations`);
    if(!(expansion.exitScale<expansion.enterScale))throw Error(`expansion ${expansion.id}: exitScale must be smaller than enterScale`);
    const base=relations.get(expansion.baseRelationId);
    const baseParticipants=new Set(Object.values(base.roles).flat());
    if(!baseParticipants.has(expansion.entryRecordId)||!baseParticipants.has(expansion.exitRecordId))throw Error(`expansion ${expansion.id}: base relation does not connect ${expansion.entryRecordId} and ${expansion.exitRecordId}`);
    const path=[expansion.entryRecordId,...expansion.spineRecordIds,expansion.exitRecordId];
    for(const [index,relationId] of expansion.detailRelationIds.entries()){
      requireRelation(relationId,`expansion ${expansion.id} detailRelationIds[${index}]`);
      const relation=relations.get(relationId);
      const participants=new Set(Object.values(relation.roles).flat());
      const from=path[index],to=path[index+1];
      if(!participants.has(from)||!participants.has(to))throw Error(`expansion ${expansion.id}: detail relation ${relationId} does not connect ${from} and ${to}`);
    }
    if(!overviewTiers.has(String(tierOf(expansion.entryRecordId))))throw Error(`expansion ${expansion.id}: entry record must be overview tier`);
    if(!overviewTiers.has(String(tierOf(expansion.exitRecordId))))throw Error(`expansion ${expansion.id}: exit record must be overview tier`);
    for(const id of expansion.spineRecordIds)if(!detailTiers.has(String(tierOf(id))))throw Error(`expansion ${expansion.id}: spine record ${id} must be detail tier`);
  }
  return {anchors,tierOf,overviewTiers,detailTiers,recordTypes,relationTypes,declaredFields};
}

function deriveToneColors(policy,validation){
  const colors={};
  const nodeTones=new Set(Object.values(policy.visuals.nodeTypes??{}).map(rule=>rule.tone).filter(Boolean));
  const edgeTones=new Set(Object.values(policy.visuals.relationTypes??{}).map(rule=>rule.tone).filter(Boolean));
  for(const tone of nodeTones){
    if(!NODE_TONE_TOKENS[tone])throw Error(`node tone ${tone} has no shared visual token`);
    colors[tone]=NODE_TONE_TOKENS[tone];
  }
  for(const tone of edgeTones){
    if(colors[tone])throw Error(`tone ${tone} is used by both node and edge visuals; give it a distinct tone name or an explicit toneColors entry`);
    colors[tone]=EDGE_TONE_TOKENS[tone]??'edge.base';
  }
  return {...colors,...policy.presentation.toneColors};
}

const contextProjectionLevels=[
  {id:'skeleton',label:'公共骨架',minScale:0,maxScale:1.2,contextVisible:false,sections:'none',memberships:'none',claims:false},
  {id:'topic_overview',label:'专题概览',minScale:1.2,maxScale:1.6,contextVisible:true,sections:'headers',memberships:'none',claims:false},
  {id:'activity_view',label:'研究活动',minScale:1.6,maxScale:1.9,contextVisible:true,sections:'all',memberships:'activities',claims:false},
  {id:'evidence_view',label:'对象与证据',minScale:1.9,maxScale:3,contextVisible:true,sections:'all',memberships:'all',claims:true},
];

function buildView(pack,policy){
  const validation=validatePolicy(pack,policy);
  const toneColors=deriveToneColors(policy,validation);
  const presentation={version:1,...policy.presentation,toneColors};
  const note='Positions and zoom rules are view-only data. The research level opens the micro layer of the focused object\'s domain (detailScopeField); portalLinks list cross-domain drill-down entry points. Spatial layers, cross-scale anchors, visual rules, the presentation contract (field roles, evidence policy, tone/type labels) and skeleton-edge expansions are navigation/rendering policy, not historical claims.';
  // Legacy view-only prototype fields are superseded by data-level organization + presentation.organizationView.
  const {eventPrototype:_legacyEventPrototype,...baseView}=pack.view;
  return {...baseView,note,spatial:policy.spatial,crossScaleAnchors:validation.anchors,visuals:policy.visuals,presentation,connectionExpansions:policy.connectionExpansions??[],contextProjection:{levels:contextProjectionLevels}};
}

function main(){
  const options=parseArgs(process.argv.slice(2));
  const packDir=path.isAbsolute(options.pack)||options.pack.includes('/')?path.resolve(root,options.pack):path.join(packsRoot,options.pack);
  const pack=readPack(packDir);
  const policy=POLICIES[pack.manifest.id];
  if(!policy)throw Error(`no spatial/presentation policy registered for pack ${pack.manifest.id}`);
  const next=buildView(pack,policy);
  const serialized=JSON.stringify(next,null,2)+'\n';
  if(options.check){
    const current=fs.readFileSync(pack.viewPath,'utf8');
    if(current!==serialized){console.error('spatial/presentation policy is out of date; rerun without --check');process.exit(1);}
    console.log('spatial/presentation policy up to date',{pack:pack.manifest.id,anchors:next.crossScaleAnchors.length,layers:next.spatial.layers.length,expansions:next.connectionExpansions.length});
    return;
  }
  fs.writeFileSync(pack.viewPath,serialized,'utf8');
  console.log('wrote spatial/presentation policy',{view:pack.viewPath,pack:pack.manifest.id,anchors:next.crossScaleAnchors.length,layers:next.spatial.layers.length,nodeTypes:Object.keys(policy.visuals.nodeTypes).length,relationTypes:Object.keys(policy.visuals.relationTypes).length,toneColors:Object.keys(next.presentation.toneColors).length,expansions:next.connectionExpansions.length});
}

main();
