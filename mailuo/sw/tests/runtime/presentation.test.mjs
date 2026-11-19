import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {loadPackBundle} from '../../dist/data-engine/src/index.js';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';
import {
  DEFAULT_DASHED_STATUSES, DEFAULT_FIELD_ROLES, DEFAULT_REVIEW_WEIGHT, describePresentationIssues,
  isDashedRelationStatus, mergePresentationPolicy, parseConnectionExpansions, parseSchemaPresentation,
  parseViewPresentation, presentationForView, resolveDateNumber, resolveEvidenceStatus,
  resolveEvidenceStatusLabel, resolvePresentation, resolveRecordLabel, resolveRelationStatus,
  resolveReviewWeight, resolveTypeLabel, resolveTypeLabelWithLegacy, validateConnectionExpansions,
} from '../../dist/presentation-engine/src/index.js';
import {composeSpatialProjection, parseAnchors, parseSpatialConfig, parseVisuals} from '../../dist/spatial-engine/src/index.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const scienceDir=path.join(root,'domain-packs/history-of-science');
const seedDir=path.join(root,'domain-packs/history-seed');
const loaderFor=dir=>({text:file=>fs.readFile(path.join(dir,file),'utf8')});
const readJson=file=>fs.readFile(file,'utf8').then(JSON.parse);

const scienceBundle=await loadPackBundle(loaderFor(scienceDir));
const seedBundle=await loadPackBundle(loaderFor(seedDir));
const schema=scienceBundle.schema;
const view=scienceBundle.view;
const presentation=resolvePresentation(schema,view);

const records=new Map();
for(const descriptor of scienceBundle.manifest.files.filter(file=>file.kind==='record')){
  for(const line of (await fs.readFile(path.join(scienceDir,descriptor.path),'utf8')).trim().split('\n')){
    if(line.trim()){const record=JSON.parse(line);records.set(record.id,record);}
  }
}
const relations=[];
for(const descriptor of scienceBundle.manifest.files.filter(file=>file.kind==='relation')){
  for(const line of (await fs.readFile(path.join(scienceDir,descriptor.path),'utf8')).trim().split('\n')){
    if(line.trim())relations.push(JSON.parse(line));
  }
}

let count=0;
const test=(name,run)=>{try{run();count++;console.log('PASS',name);}catch(error){console.error('FAIL',name);throw error;}};
const testAsync=async(name,run)=>{try{await run();count++;console.log('PASS',name);}catch(error){console.error('FAIL',name);throw error;}};

// ---------- pack loading is manifest-driven, not name-driven ----------
test('any pack directory loads through manifest.json',()=>{
  assert.equal(scienceBundle.manifest.id,'history-of-science');
  assert.equal(scienceBundle.schemaPath,'schemas/history-types.json');
  assert.equal(scienceBundle.viewPath,'views/atlas-overview.json');
  assert.equal(seedBundle.manifest.id,'history-seed');
  assert.equal(typeof seedBundle.view.positions,'object');
  assert.equal(seedBundle.view.presentation,undefined);
});
await testAsync('invalid manifests are rejected loudly',async()=>{
  const noSchemaLoader={text:async file=>file==='manifest.json'?'{"format":"mailuo-pack","formatVersion":"0.5.0","files":[],"indexes":{"recordId":"meta/record-index.json"}}':'{}'};
  await assert.rejects(()=>loadPackBundle(noSchemaLoader),/declares no schema/);
  const brokenManifest={text:async()=>'{not json'};
  await assert.rejects(()=>loadPackBundle(brokenManifest),/invalid pack manifest JSON/);
  const badSchemaLoader={text:async file=>file==='manifest.json'?'{"format":"mailuo-pack","formatVersion":"0.5.0","files":[],"indexes":{"recordId":"meta/record-index.json"},"schemas":["s.json"],"views":["v.json"]}':file==='s.json'?'[]':'{"id":"v","positions":{}}'};
  await assert.rejects(()=>loadPackBundle(badSchemaLoader),/invalid schema/);
});

// ---------- schema/view presentation parsing ----------
test('schema declares display field roles',()=>{
  const parsed=parseSchemaPresentation(schema);
  assert.deepEqual(parsed.fieldRoles,{label:'name',date:'date_hint',tier:'tier',scope:'domain',evidenceStatus:'review',typeLabel:''});
});
test('view presentation parses field roles, evidence policy, tone colours and expansions',()=>{
  const parsed=parseViewPresentation(view);
  assert.equal(parsed.fieldRoles.date,'date_hint');
  assert.deepEqual(parsed.evidencePolicy.dashedStatuses,['candidate','inference','contested','source_claim']);
  assert.equal(parsed.evidencePolicy.statusLabels.archival_metadata,'档案元数据');
  assert.equal(parsed.toneColors.correspondence,'coolSoft');
  assert.equal(parsed.connectionExpansions.length,2);
  assert.equal(parsed.version,1);
  assert.equal(view.connectionExpansions.length,2,'connection expansions live at the view level');
});
test('seed pack has no presentation block and resolves to legacy defaults',()=>{
  const resolved=resolvePresentation(seedBundle.schema,seedBundle.view);
  assert.deepEqual(resolved.fieldRoles,{...DEFAULT_FIELD_ROLES,tier:'tier',scope:'domain'});
  assert.deepEqual(resolved.evidencePolicy.dashedStatuses,[...DEFAULT_DASHED_STATUSES]);
  assert.equal(resolved.evidencePolicy.defaultReviewWeight,DEFAULT_REVIEW_WEIGHT);
  assert.equal(resolved.toneColors.correspondence,undefined);
});
test('view field roles override schema field roles, schema labels keep type-label priority',()=>{
  const syntheticSchema={recordTypes:[{id:'t.person',version:1,label:'Schema人物',fields:[{id:'title',dataType:'string'}]}],relationTypes:[],presentation:{fieldRoles:{date:'schema_date',tier:'level'}}};
  const syntheticView={id:'v',positions:{},presentation:{fieldRoles:{date:'view_date'},typeLabels:{'t.person':'View人物'},evidencePolicy:{dashedStatuses:['inference']}}};
  const resolved=resolvePresentation(syntheticSchema,syntheticView);
  assert.equal(resolved.fieldRoles.date,'view_date');
  assert.equal(resolved.fieldRoles.tier,'level');
  assert.deepEqual(resolved.typeLabels['t.person'],'Schema人物');
  const record={id:'p1',typeId:'t.person',fields:{title:'标题',view_date:1665}};
  assert.equal(resolveTypeLabel(record,resolved),'Schema人物');
  assert.equal(resolveDateNumber(record,resolved),1665);
  assert.deepEqual(resolved.evidencePolicy.dashedStatuses,['inference']);
});
test('contract-doc field role aliases resolve to the implementation names',()=>{
  const docStyle={id:'v',positions:{},presentation:{fieldRoles:{granularity:'level',recordEvidenceStatus:'review_status',relationEvidenceStatus:'rel_status'}}};
  const resolved=resolvePresentation(undefined,docStyle);
  assert.equal(resolved.fieldRoles.tier,'level');
  assert.equal(resolved.fieldRoles.evidenceStatus,'review_status');
  assert.equal(resolved.evidencePolicy.relationStatusField,'rel_status');
  const record={id:'x',typeId:'t',fields:{level:'macro',review_status:'candidate'}};
  assert.equal(resolveEvidenceStatus(record,resolved),'candidate');
});
test('missing view presentation falls back to legacy renderer behaviour',()=>{
  const legacyView={id:'legacy',positions:{},semanticProjection:{granularityField:'tier',detailScopeField:'domain'}};
  const resolved=resolvePresentation(undefined,legacyView);
  assert.equal(resolved.fieldRoles.label,'name');
  assert.equal(resolved.fieldRoles.date,'date_hint');
  assert.equal(resolved.fieldRoles.tier,'tier');
  assert.equal(resolved.fieldRoles.scope,'domain');
  assert.equal(resolved.fieldRoles.evidenceStatus,'review');
  assert.deepEqual(resolved.evidencePolicy.reviewWeightByStatus,{candidate:.55,archival_metadata:.8,catalogued:1,verified:1});
  assert.deepEqual(resolved.toneColors,{});
  assert.deepEqual(resolved.connectionExpansions,[]);
  const projector=new SemanticProjector({overviewTiers:['macro'],rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['macro']},{id:'research',enterZoom:1.65,exitZoom:1.42,allowedTiers:['macro','micro']}],portalLinks:{},fieldRoles:{tier:'tier',scope:'domain'}});
  assert.equal(projector.config.detailScopeField,'domain');
});

// ---------- config drift diagnostics ----------
test('presentation field roles and type labels are checked against the schema',()=>{
  assert.deepEqual(describePresentationIssues(schema,presentation),[]);
  const syntheticSchema={recordTypes:[{id:'t.a',version:1,fields:[{id:'name',dataType:'string'}]}],relationTypes:[]};
  const drifted={...presentation,fieldRoles:{...presentation.fieldRoles,date:'missing_date'},typeLabels:{'t.unknown':'X'}};
  const issues=describePresentationIssues(syntheticSchema,drifted);
  assert.ok(issues.some(issue=>issue.includes('missing_date')));
  assert.ok(issues.some(issue=>issue.includes('t.unknown')));
});

// ---------- resolved-value helpers ----------
test('record label, date, type label and evidence helpers come from field roles',()=>{
  const record=records.get('m:lens');
  assert.equal(resolveRecordLabel(record,presentation),'望远镜物镜');
  assert.equal(resolveDateNumber(record,presentation),1665);
  assert.equal(resolveTypeLabel(record,presentation),'仪器');
  assert.equal(resolveEvidenceStatus(record,presentation),'archival_metadata');
  assert.equal(resolveEvidenceStatusLabel(record,presentation),'档案元数据');
  assert.equal(resolveReviewWeight(record,presentation),.8);
  assert.equal(resolveReviewWeight(records.get('telescope'),presentation),.55);
  const typeLabelPresentation={...presentation,fieldRoles:{...presentation.fieldRoles,typeLabel:'kind'}};
  assert.equal(resolveTypeLabel({typeId:'unmapped.type',fields:{kind:'自定义类别'}},typeLabelPresentation),'自定义类别');
  assert.equal(resolveDateNumber({id:'x',typeId:'t',fields:{date_hint:'1665-06'}},presentation),1665);
  assert.equal(resolveDateNumber({id:'x',typeId:'t',fields:{date_hint:'unknown'}},presentation),undefined);
});
test('legacy packs keep the pre-contract 3D type label fallback',()=>{
  const legacyPresentationForSeed=resolvePresentation(seedBundle.schema,seedBundle.view);
  const seedRecord={id:'seed:x',typeId:'history.instrument_technology',fields:{name:'某仪器'}};
  assert.equal(resolveTypeLabel(seedRecord,legacyPresentationForSeed),undefined,'no configured label in an old view');
  assert.equal(resolveTypeLabelWithLegacy(seedRecord,legacyPresentationForSeed),'仪器技术','legacy renderer label preserved');
  assert.equal(resolveTypeLabelWithLegacy({id:'x',typeId:'unknown.custom',fields:{}} ,legacyPresentationForSeed),undefined);
  assert.equal(resolveTypeLabelWithLegacy(records.get('m:lens'),presentation),'仪器','configured view labels win over the legacy table');
});
test('relation evidence status drives the dashed-line set',()=>{
  const candidate=relations.find(relation=>relation.id==='base:c026');
  assert.equal(resolveRelationStatus(candidate,presentation),'candidate');
  assert.equal(isDashedRelationStatus(candidate,presentation),true);
  const catalogued=relations.find(relation=>relation.id==='c094');
  assert.equal(isDashedRelationStatus(catalogued,presentation),false);
  const interpretive=relations.find(relation=>relation.id==='c088');
  assert.equal(isDashedRelationStatus(interpretive,presentation),false);
  const custom={...presentation,evidencePolicy:{...presentation.evidencePolicy,dashedStatuses:['interpretive']}};
  assert.equal(isDashedRelationStatus(interpretive,custom),true);
  assert.equal(isDashedRelationStatus(candidate,custom),false);
});

// ---------- tone colour policy ----------
test('every visual tone in the pack has a presentation tone colour',()=>{
  assert.deepEqual(presentation.toneColors,view.presentation.toneColors);
  assert.equal(presentation.toneColors.topic,'node.topic');
  assert.equal(presentation.toneColors.correspondence,'coolSoft');
  assert.equal(presentation.toneColors.drilldown,'edge.drilldown');
  assert.equal(presentation.toneColors.dependency,'warmFaint');
  assert.equal(presentation.toneColors.evidence,'edge.base');
  const tones=new Set([...Object.values(view.visuals.nodeTypes),...Object.values(view.visuals.relationTypes)].map(rule=>rule.tone));
  assert.equal(tones.size,23);
  for(const tone of tones)assert.ok(presentation.toneColors[tone],`missing tone colour ${tone}`);
});

// ---------- parse/validation failures (structural) ----------
test('invalid presentation values fail loudly',()=>{
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:[]}),/view\.presentation must be an object/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:{fieldRoles:{date:3}}}),/fieldRoles\.date/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:{evidencePolicy:{dashedStatuses:'candidate'}}}),/dashedStatuses/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:{evidencePolicy:{reviewWeightByStatus:{candidate:2}}}}),/reviewWeightByStatus\.candidate/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:{toneColors:{correspondence:'red;drop table'}}}),/toneColors\.correspondence/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},connectionExpansions:[{id:'x'}]}),/baseRelationId/);
  assert.throws(()=>parseViewPresentation({id:'v',positions:{},presentation:{connectionExpansions:[{id:'x'}]}}),/baseRelationId/,'nested early-adopter spelling is still validated');
});
test('structurally invalid connection expansions fail loudly',()=>{
  const base={id:'e1',baseRelationId:'rAB',entryRecordId:'A',exitRecordId:'B',detailRelationIds:['rAa','rab','rbB'],spineRecordIds:['a','b'],enterScale:2,exitScale:1.5};
  assert.throws(()=>parseConnectionExpansions([{...base,exitScale:2}]),/exitScale must be smaller/);
  assert.throws(()=>parseConnectionExpansions([{...base,detailRelationIds:['rAa']}]),/spineRecordIds\.length \+ 1/);
  assert.throws(()=>parseConnectionExpansions([{...base,spineRecordIds:['A']}]),/must not repeat entry\/exit/);
  assert.throws(()=>parseConnectionExpansions([base,{...base}]),/duplicate id/);
  assert.equal(parseConnectionExpansions([base]).length,1);
});

// ---------- connection expansions: reference validation ----------
const syntheticRecords=new Map([
  ['A',{id:'A',typeId:'t.macro',fields:{tier:'macro'}}],
  ['B',{id:'B',typeId:'t.macro',fields:{tier:'macro'}}],
  ['a',{id:'a',typeId:'t.detail',fields:{tier:'micro'}}],
  ['b',{id:'b',typeId:'t.detail',fields:{tier:'micro'}}],
]);
const syntheticRelations=[
  {id:'rAB',typeId:'t.rel',roles:{source:['A'],target:['B']},fields:{status:'candidate'}},
  {id:'rAB2',typeId:'t.rel',roles:{source:['B'],target:['A']},fields:{status:'candidate'}},
  {id:'rAa',typeId:'t.rel',roles:{source:['A'],target:['a']},fields:{}},
  {id:'rab',typeId:'t.rel',roles:{source:['a'],target:['b']},fields:{}},
  {id:'rbB',typeId:'t.rel',roles:{source:['b'],target:['B']},fields:{}},
];
const tiers={granularityField:'tier',overviewTiers:['macro'],detailTiers:['micro']};
const validExpansion={id:'e1',baseRelationId:'rAB',entryRecordId:'A',exitRecordId:'B',detailRelationIds:['rAa','rab','rbB'],spineRecordIds:['a','b'],enterScale:2,exitScale:1.5};
test('valid connection expansion walks entry -> spine -> exit',()=>{
  const validated=validateConnectionExpansions(parseConnectionExpansions([validExpansion]),{records:syntheticRecords,relations:syntheticRelations,tiers});
  assert.equal(validated.length,1);
  // Several relations may connect the same macro pair; baseRelationId selects the skeleton relation.
  assert.equal(validated[0].baseRelationId,'rAB');
});
test('invalid connection expansion references fail loudly',()=>{
  const missingRecord={...validExpansion,spineRecordIds:['missing']};
  assert.throws(()=>validateConnectionExpansions([missingRecord],{records:syntheticRecords,relations:syntheticRelations,tiers}),/spine record missing does not exist/);
  const wrongBase={...validExpansion,baseRelationId:'rAa'};
  assert.throws(()=>validateConnectionExpansions([wrongBase],{records:syntheticRecords,relations:syntheticRelations,tiers}),/does not connect A and B/);
  const brokenPath={...validExpansion,detailRelationIds:['rAa','rbB','rab']};
  assert.throws(()=>validateConnectionExpansions([brokenPath],{records:syntheticRecords,relations:syntheticRelations,tiers}),/does not connect/);
  const wrongTierRecords=new Map(syntheticRecords);
  wrongTierRecords.set('A',{...syntheticRecords.get('A'),fields:{tier:'micro'}});
  assert.throws(()=>validateConnectionExpansions([validExpansion],{records:wrongTierRecords,relations:syntheticRelations,tiers}),/must be an overview-tier record/);
});
test('the view declares validated skeleton-edge expansions for the lens/telescope relation',()=>{
  const validated=validateConnectionExpansions(presentation.connectionExpansions,{records,relations,tiers:{granularityField:'tier',overviewTiers:['macro'],detailTiers:['micro']}});
  assert.equal(validated.length,2);
  const forward=validated.find(expansion=>expansion.id==='cx:lens-telescope-through-m-lens');
  assert.ok(forward);
  assert.equal(forward.entryRecordId,'lens');
  assert.equal(forward.exitRecordId,'telescope');
  assert.equal(forward.baseRelationId,'base:c026');
  assert.deepEqual(forward.spineRecordIds,['m:lens']);
  assert.ok(forward.exitScale<forward.enterScale);
});

// ---------- schema registry keeps schema presentation ----------
test('schema presentation survives SchemaRegistry serialization',()=>{
  const registry=new SchemaRegistry(schema);
  const roundtrip=registry.toJSON();
  assert.deepEqual(roundtrip.presentation,schema.presentation);
  assert.equal(roundtrip.presentation.fieldRoles.date,'date_hint');
  assert.deepEqual(new SchemaRegistry(roundtrip).toJSON().presentation,schema.presentation);
  const editorSchema=new SchemaRegistry(registry.toJSON()).toJSON();
  assert.deepEqual(editorSchema.presentation.fieldRoles,{label:'name',date:'date_hint',tier:'tier',scope:'domain',evidenceStatus:'review',typeLabel:''});
});

// ---------- cached workspace policy merge ----------
test('cached workspace presentation is upgraded with fresh policy fields',()=>{
  const fresh={version:1,fieldRoles:{label:'name',date:'date_hint',tier:'tier',scope:'domain',evidenceStatus:'review',typeLabel:''},evidencePolicy:{dashedStatuses:['candidate']},typeLabels:{'t.x':'X'},toneColors:{topic:'node.topic'},connectionExpansions:[]};
  const added=mergePresentationPolicy(undefined,fresh);
  assert.equal(added.changed,true);
  assert.deepEqual(added.value,fresh);
  const partial=mergePresentationPolicy({fieldRoles:{label:'title'}},fresh);
  assert.equal(partial.changed,true);
  assert.equal(partial.value.fieldRoles.label,'title');
  assert.equal(partial.value.fieldRoles.date,'date_hint');
  assert.deepEqual(partial.value.evidencePolicy,fresh.evidencePolicy);
  const same=mergePresentationPolicy(JSON.parse(JSON.stringify(fresh)),fresh);
  assert.equal(same.changed,false);
});

// ---------- spatial layout reads the same policy ----------
const spatial=parseSpatialConfig(view);
const anchors=parseAnchors(view,records,relations,{granularityField:'tier',overviewTiers:['macro'],detailTiers:['micro']}).anchors;
const visuals=parseVisuals(view);
const projector=new SemanticProjector(view.semanticProjection);
const detailGraph=projector.project(records,relations,{zoom:2.2,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1440,height:900},filters:{}});
const buildInput={graph:detailGraph,records,relations,view,spatial,anchors,visuals,tiers:{granularityField:'tier',overviewTiers:['macro'],detailTiers:['micro']},presentation,level:'research',focusIds:['telescope'],selectedId:'telescope',semanticZoom:2.2};
test('spatial layout reads evidence weights and dashed statuses from the presentation contract',()=>{
  const projection=composeSpatialProjection(buildInput);
  const nodeWeight=id=>projection.nodes.find(node=>node.entityId===id)?.reviewWeight;
  assert.equal(nodeWeight('telescope'),.55);
  assert.equal(nodeWeight('m:lens'),.8);
  const relationById=new Map(relations.map(relation=>[relation.id,relation]));
  for(const edge of projection.edges){
    const relation=relationById.get(edge.relationId);
    if(!relation)continue;
    const expected=presentation.evidencePolicy.dashedStatuses.includes(String(relation.fields.status));
    if(edge.line!=='dashed'&&edge.line!=='solid')continue;
    // Relation-type rules can override the evidence line style; without overrides the status decides.
    if(!visuals.relationTypes?.[relation.typeId]?.line)assert.equal(edge.line,expected?'dashed':'solid',relation.id);
  }
});
test('spatial layout falls back to legacy evidence behaviour without presentation config',()=>{
  const legacyView={...view,presentation:undefined};
  const legacyProjection=composeSpatialProjection({...buildInput,view:legacyView,presentation:undefined});
  const configured=composeSpatialProjection(buildInput);
  const weightsOf=projection=>Object.fromEntries(projection.nodes.filter(node=>node.entityId).map(node=>[node.entityId,node.reviewWeight]));
  assert.deepEqual(weightsOf(legacyProjection),weightsOf(configured));
  const dashedOf=projection=>projection.edges.filter(edge=>edge.line==='dashed').map(edge=>edge.relationId).sort();
  assert.deepEqual(dashedOf(legacyProjection),dashedOf(configured));
  assert.ok(dashedOf(legacyProjection).length>0);
});
test('semantic projector accepts field roles as scope fallback',()=>{
  const roleProjector=new SemanticProjector({overviewTiers:['macro'],rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['macro']},{id:'research',enterZoom:1.65,exitZoom:1.42,allowedTiers:['macro','micro']}],portalLinks:{},fieldRoles:{tier:'tier',scope:'domain'}});
  const graph=roleProjector.project(records,relations,{zoom:2.2,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1440,height:900},filters:{}});
  assert.ok(graph.nodes.some(node=>node.entityId==='m:jupiter'),'scope role reveals the focused domain detail records');
  const noScopeProjector=new SemanticProjector({overviewTiers:['macro'],rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['macro']},{id:'research',enterZoom:1.65,exitZoom:1.42,allowedTiers:['macro','micro']}],portalLinks:{},fieldRoles:{tier:'tier'}});
  const plain=noScopeProjector.project(records,relations,{zoom:2.2,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1440,height:900},filters:{}});
  assert.ok(!plain.nodes.some(node=>node.entityId==='m:jupiter'),'without a scope role only adjacent detail records are revealed');
});

console.log(JSON.stringify({passed:count}));
await import('./authored-styles.test.mjs');
