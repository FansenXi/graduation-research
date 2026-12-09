import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {importPack,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {authoredLayerDestinations,authoredReadingRoutes} from '../../dist/view-engine/src/index.js';

const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/preview-reading.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {planPreviewReading}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function sample(){
  const workspace=structuredClone(fixture),view=workspace.views[0],config=view.authoredDisplay;
  config.transitions=[];
  const {editor}=importPack(workspace);
  return {workspace,view,config,graph:editor.snapshot,schema:editor.schema};
}
function routes(s,nodeDisplayId='node:a:letters'){
  return authoredReadingRoutes({viewId:s.view.id,config:s.config,graph:s.graph,schema:s.schema,nodeDisplayId});
}

test('ordinary relations never supply a reading route on their own',()=>{
  const s=sample(),before=structuredClone(s.workspace),result=routes(s);
  assert.deepEqual(result,[],'two in-layer relation displays are not cross-layer navigation');
  const plan=planPreviewReading({viewId:s.view.id,config:s.config,selectedDisplayId:'node:a:letters',routes:result});
  assert.deepEqual(plan.targetDisplayIds,[]);assert.equal(plan.mappingRenderIds.size,0);
  assert.deepEqual(s.workspace,before);
});

test('an explicit transition supplies a route without any ordinary relation and keeps mapping ids',()=>{
  const s=sample();
  s.config.transitions.push({id:'transition:a-people',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'});
  const first=routes(s);
  assert.equal(first.length,1);assert.equal(first[0].node.id,'node:a:people');assert.equal(first[0].direction,'enter');
  assert.deepEqual(first[0].mappingIds,['transition:a-people']);
  assert.equal('relations' in first[0],false,'a reading route no longer carries relation inference');
  const back=routes(s,'node:a:people');
  assert.equal(back.length,1);assert.equal(back[0].node.id,'node:a:letters');assert.equal(back[0].direction,'exit');
  // Different records may be connected by navigation, and the route does not depend on a relation.
  s.config.transitions.push({id:'transition:a-b',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'});
  assert.deepEqual(routes(s).map(route=>route.node.id),['node:a:people','node:b:people']);
  assert.equal(routes(s)[1].node.entityId,'person:b');
  s.graph.relations.clear();s.config.relationDisplays=[];
  assert.deepEqual(routes(s).map(route=>route.node.id),['node:a:people','node:b:people'],'relations cannot cancel explicit navigation');
});

test('duplicate endpoint pairs never merge; same-layer, missing and invalid endpoints are ignored',()=>{
  const s=sample();
  s.config.transitions=[
    {id:'first',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'second',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'same-layer',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:letters'},
    {id:'missing-display',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:missing'},
    {id:'missing-layer',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'},
  ];
  s.config.nodeDisplays.find(node=>node.id==='node:b:people').layerId='layer:missing';
  assert.equal(routes(s).length,0,'an unordered endpoint pair may appear only once and never yields a direction');
  s.config.transitions=s.config.transitions.filter(route=>route.id!=='second');
  const result=routes(s);
  assert.equal(result.length,1);assert.equal(result[0].node.id,'node:a:people');
  assert.deepEqual(result[0].mappingIds,['first']);
  s.config.layers.reverse();
  for(const layer of s.config.layers) layer.name=`renamed:${layer.name}`;
  assert.equal(routes(s)[0].direction,'enter','layer order and labels never define direction');
  const back=routes(s,'node:a:people');
  assert.equal(back.length,1);assert.equal(back[0].direction,'exit');
  assert.deepEqual(back[0].mappingIds,['first']);
});

test('T-DIR-01 direction is the transition endpoint role and destinations agree',()=>{
  const s=sample();
  s.config.layers.push({id:'layer:detail',name:'细节',visible:true});
  s.config.nodeDisplays.push({id:'node:b:detail',entityId:'person:b',layerId:'layer:detail',position:{x:0,y:0}});
  s.config.transitions=[
    {id:'ab',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'ac',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:detail'},
    {id:'da',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:a:letters'},
  ];
  const fromA=routes(s);
  assert.deepEqual(fromA.map(route=>[route.node.id,route.direction]),
    [['node:a:people','enter'],['node:b:detail','enter'],['node:b:people','exit']]);
  const enter=authoredLayerDestinations(s.config,'node:a:letters','enter');
  assert.deepEqual(enter.map(item=>item.node.id),['node:a:people','node:b:detail']);
  assert.deepEqual(enter.map(item=>item.route.id),['ab','ac']);
  const exit=authoredLayerDestinations(s.config,'node:a:letters','exit');
  assert.deepEqual(exit.map(item=>item.node.id),['node:b:people']);
  assert.deepEqual(exit.map(item=>item.route.id),['da']);
  const fromPeople=routes(s,'node:a:people');
  assert.deepEqual(fromPeople.map(route=>[route.node.id,route.direction]),[['node:a:letters','exit']]);
  assert.deepEqual(fromPeople[0].mappingIds,['ab']);
  assert.deepEqual(authoredLayerDestinations(s.config,'node:a:people','enter'),[]);
});

test('T-DIR-02 array order, identifier order and screen position never flip direction',()=>{
  const s=sample();
  s.config.transitions=[{id:'route',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'}];
  const direct=routes(s)[0];
  s.config.layers.reverse();
  s.config.nodeDisplays.find(node=>node.id==='node:a:letters').position={x:999,y:999};
  s.config.nodeDisplays.find(node=>node.id==='node:a:people').position={x:-999,y:-999};
  s.config.transitions[0]={id:'route',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'};
  const after=routes(s)[0];
  assert.equal(after.direction,'enter');
  assert.deepEqual(after.mappingIds,direct.mappingIds);
  assert.equal(routes(s,'node:a:people')[0].direction,'exit');
  assert.deepEqual(authoredLayerDestinations(s.config,'node:a:letters','enter').map(item=>item.node.id),['node:a:people']);
});

test('T-DIR-03 multiple candidates keep independent directions and reachable returns',()=>{
  const s=sample();
  s.config.transitions=[
    {id:'to-people',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'to-b-people',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'},
  ];
  assert.deepEqual(routes(s).map(route=>[route.node.id,route.direction]),
    [['node:a:people','enter'],['node:b:people','enter']]);
  const backA=routes(s,'node:a:people');
  assert.deepEqual(backA.map(route=>[route.node.id,route.direction]),[['node:a:letters','exit']]);
  assert.deepEqual(backA[0].mappingIds,['to-people']);
  const backB=routes(s,'node:b:people');
  assert.deepEqual(backB.map(route=>[route.node.id,route.direction]),[['node:a:letters','exit']]);
  assert.deepEqual(backB[0].mappingIds,['to-b-people']);
});

test('T-DIR-04 destinations and reading routes agree on every mapping ID and direction',()=>{
  const s=sample();
  s.config.transitions=[
    {id:'enter-one',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'exit-one',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:a:letters'},
  ];
  const ns=routes(s);
  const buckets={enter:authoredLayerDestinations(s.config,'node:a:letters','enter'),
    exit:authoredLayerDestinations(s.config,'node:a:letters','exit')};
  for(const route of ns){
    const own=new Set(buckets[route.direction].map(item=>item.route.id));
    const opposite=new Set(buckets[route.direction==='enter'?'exit':'enter'].map(item=>item.route.id));
    for(const id of route.mappingIds){
      assert.ok(own.has(id),`${id} must be in the ${route.direction} destination bucket`);
      assert.equal(opposite.has(id),false,`${id} must not appear in both directions`);
    }
    assert.ok(buckets[route.direction].some(item=>item.node.id===route.node.id));
  }
  assert.deepEqual(ns.map(route=>[route.node.id,route.direction]),
    [['node:a:people','enter'],['node:b:people','exit']]);
});

test('Newton example reaches the shared target through explicit transitions only',async()=>{
  const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const project=await decodeProject(await readFile(file));
  const decoded=await decodeWorkspaceV3(JSON.stringify(project.workspace));
  const view=decoded.views[0],config=view.authoredDisplay,graph=decoded.editor.snapshot;
  const input={viewId:view.id,config,graph,schema:decoded.editor.schema,allowIncompleteRelations:true};
  const result=authoredReadingRoutes({...input,nodeDisplayId:'four:people:r-halley'});
  const target=result.find(route=>route.node.id==='four:works:r-principia');
  assert.ok(target,'the saved transition from Halley to the Principia display supplies the route');
  assert.equal(target.mappingIds.length>0,true);
  assert.equal('relations' in target,false);
  assert.equal(result.filter(route=>route.node.id===target.node.id).length,1);
});
