import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';

// Independent contract checks against the selected candidate's built modules.
const candidate=process.env.MAILUO_CANDIDATE_SW;
if(!candidate)throw Error('MAILUO_CANDIDATE_SW must identify the isolated candidate sw');
const out=resolve(process.env.MAILUO_BROWSER_EVIDENCE||'../../../docs/acceptance/independent-pr88');
await mkdir(out,{recursive:true});
const moduleAt=rel=>import(pathToFileURL(join(candidate,'dist',rel)).href);
const [{importPack},viewEngine,spatial]=await Promise.all([
  moduleAt('package-io/src/index.js'),moduleAt('view-engine/src/index.js'),moduleAt('spatial-engine/src/index.js'),
]);
const input=JSON.parse(await readFile(new URL('../../../docs/acceptance/independent-editor-g1-evidence/b0035fd-v2/fixture.json',import.meta.url),'utf8'));
// A normal string array deliberately contains a nonexistent source-looking ID;
// unlike source_ids, its items must not be interpreted as source references.
input.schema.relationTypes[0].fields.push({id:'tags',dataType:'array'});
input.relations.find(item=>item.id==='relation:review').fields.tags=['source:not-a-reference','普通标签'];
const legacy={...structuredClone(input),formatVersion:'0.5.1'};
const {editor}=importPack(legacy),graph=editor.snapshot,schema=editor.schema;
const view=structuredClone(input.views[0]);
// The oracle explicitly sets one known display after the intended move.
const moved=view.authoredDisplay.nodeDisplays.find(item=>item.id==='node:b:letters');
moved.layerId='layer:manuscript';moved.position={x:240,y:80};moved.fixed=true;
const config=view.authoredDisplay;
const before=structuredClone({view,graph});
const query=(nodeDisplayId,extra={})=>viewEngine.queryCrossLayerRelationCandidates({viewId:'view:layers',config,graph,schema,nodeDisplayId,
  citationIndex:input.citations,sourceVersions:input.sourceVersions,...extra});
const results=[];
async function test(name,fn){
  try{await fn();results.push({name,result:'PASS'});console.log(`PASS ${name}`);}
  catch(error){results.push({name,result:'FAIL',error:String(error.stack||error)});console.error(`FAIL ${name}: ${error}`);}
}
const signature=result=>result.candidates.map(item=>({relation:item.relation.id,display:item.relationDisplayId,
  from:[item.from.nodeDisplayId,item.from.entityId,item.from.layerId,item.from.branches.map(x=>[x.branchId,x.role,x.participantId])],
  to:[item.to.nodeDisplayId,item.to.entityId,item.to.layerId,item.to.branches.map(x=>[x.branchId,x.role,x.participantId])]}));

await test('identities roles and reverse focus',()=>{
  const result=query('node:a:letters');
  assert.deepEqual(result.issues,[]);
  assert.deepEqual(signature(result),[
    {relation:'relation:letter',display:'display:letter:letters',
      from:['node:a:letters','person:a','layer:letters',[['sender','sender','person:a'],['author','author','person:a']]],
      to:['node:b:letters','person:b','layer:manuscript',[['recipient','recipient','person:b']]]},
    {relation:'relation:review',display:'display:review:letters',
      from:['node:a:letters','person:a','layer:letters',[['review:sender','sender','person:a']]],
      to:['node:b:letters','person:b','layer:manuscript',[['review:recipient','recipient','person:b'],['review:author','author','person:b']]]},
  ]);
  assert.deepEqual(signature(query('node:b:letters')).map(item=>[item.relation,item.from[0],item.to[0]]),[
    ['relation:letter','node:b:letters','node:a:letters'],['relation:review','node:b:letters','node:a:letters']]);
  assert.deepEqual(query('node:b:people').candidates,[],'another display of the same record has independent branches');
  assert.deepEqual(query('node:a:letters:alternate').candidates,[],'an unbound display cannot inherit a relation');
  const review=result.candidates.find(item=>item.relation.id==='relation:review');
  assert.deepEqual(review.relation.roles,{sender:['person:a'],recipient:['person:b'],author:['person:b']});
  assert.deepEqual(review.relation.fields,{alias:'复核通信',source_id:'source:review',source_ids:['source:review','source:archive'],
    tags:['source:not-a-reference','普通标签']});
  assert.equal(review.evidence.citations[0].reference.id,'citation:review');
  assert.equal(review.evidence.citations[0].locatorCheck.state,'verified');
  assert.deepEqual(viewEngine.authoredLayerDestinations(config,'node:a:letters','enter'),[],
    'a relation candidate must not silently become a navigation mapping');
  assert.deepEqual({view,graph},before,'queries must not mutate the view or graph');
});
await test('visibility and coordinate independence',()=>{
  const hidden=query('node:a:letters',{sessionHiddenLayerIds:new Set(['layer:manuscript'])});
  assert.equal(hidden.candidates.length,2);
  assert.ok(hidden.candidates.every(item=>item.visibility.from&&item.visibility.relationDisplay&&!item.visibility.to));
  const reordered=structuredClone(config);reordered.layers.reverse();
  for(const node of reordered.nodeDisplays)node.position={x:999,y:-999};
  const other=viewEngine.queryCrossLayerRelationCandidates({viewId:'view:layers',config:reordered,graph,schema,nodeDisplayId:'node:a:letters',
    citationIndex:input.citations,sourceVersions:input.sourceVersions});
  assert.deepEqual(signature(other),signature(query('node:a:letters')));
});
await test('missing direct source reference has a reason',()=>{
  const damaged=structuredClone(graph);damaged.sources.delete('source:letter');
  const result=query('node:a:letters',{graph:damaged});
  assert.ok(result.issues.some(item=>item.relationId==='relation:letter'&&item.reason==='relation-invalid'));
  assert.ok(result.candidates.every(item=>item.relation.id!=='relation:letter'));
});
await test('missing source in source_ids is surfaced',async()=>{
  const damaged=structuredClone(graph);damaged.sources.delete('source:archive');
  const result=query('node:a:letters',{graph:damaged});
  await writeFile(join(out,'missing-array-source-result.json'),JSON.stringify(result,null,2));
  const review=result.candidates.find(item=>item.relation.id==='relation:review');
  assert.equal(review,undefined,'the affected relation must not become a candidate');
  assert.ok(result.issues.some(item=>item.relationId==='relation:review'&&item.reason==='relation-invalid'&&
    item.detail?.includes('source_ids')&&item.detail?.includes('source:archive')),'the issue must identify the missing reference');
});
await test('ordinary tags array is not a source list',()=>{
  const result=query('node:a:letters');
  assert.deepEqual(result.issues,[]);
  const review=result.candidates.find(item=>item.relation.id==='relation:review');
  assert.ok(review);
  assert.deepEqual(review.relation.fields.tags,['source:not-a-reference','普通标签']);
  assert.equal(graph.sources.has('source:not-a-reference'),false);
});
await test('malformed and mismatched source array entries are reported',()=>{
  for(const invalid of ['',null,7]){
    const damaged=structuredClone(graph);
    damaged.relations.get('relation:review').fields.source_ids=['source:review',invalid];
    const result=query('node:a:letters',{graph:damaged});
    assert.equal(result.candidates.some(item=>item.relation.id==='relation:review'),false);
    assert.ok(result.issues.some(item=>item.relationId==='relation:review'&&item.reason==='relation-invalid'&&
      item.detail?.includes('source_ids')));
  }
  const damaged=structuredClone(graph);damaged.sources.get('source:archive').id='source:wrong';
  const result=query('node:a:letters',{graph:damaged});
  assert.equal(result.candidates.some(item=>item.relation.id==='relation:review'),false);
  assert.ok(result.issues.some(item=>item.relationId==='relation:review'&&item.reason==='relation-invalid'&&
    item.detail?.includes('source:archive')));
});
await test('explicit layer depths and edge endpoints',async()=>{
  const prepared=await spatial.prepareAuthoredSpatial({view,snapshot:graph});
  const result=spatial.composePreparedAuthoredSpatial(prepared,{layerDepths:new Map([
    ['layer:letters',3],['layer:people',-7],['layer:manuscript',-11],
  ])});
  const nodes=result.projection.nodes;
  const find=id=>nodes.find(node=>node.kind==='record'&&node.nodeDisplayId===id);
  assert.equal(find('node:a:letters').position[2],3);
  assert.equal(find('node:b:letters').position[2],-11);
  assert.equal(find('node:b:people').position[2],-7);
  const hub=nodes.find(node=>node.kind==='aggregate'&&node.displayId==='display:review:letters');
  assert.equal(hub.position[2],3);
  const branch=result.projection.edges.find(edge=>edge.displayId==='display:review:letters'&&edge.branchId==='review:recipient');
  assert.ok(branch.endpointRenderIds.includes(hub.renderId));
  assert.ok(branch.endpointRenderIds.includes(find('node:b:letters').renderId));
  assert.deepEqual({view,graph},before);
  assert.ok(spatial.composePreparedAuthoredSpatial(prepared).projection.layers.every(item=>item.depth===0));
  assert.throws(()=>spatial.composePreparedAuthoredSpatial(prepared,{layerDepths:new Map([['layer:missing',1]])}),/layer depth/i);
});
await writeFile(join(out,'results.json'),JSON.stringify({candidate,results},null,2));
if(results.some(item=>item.result==='FAIL'))process.exitCode=1;
