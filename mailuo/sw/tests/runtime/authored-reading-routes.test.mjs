import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {importPack,decodeWorkspaceV3} from '../../dist/package-io/src/index.js';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';
import {authoredReadingRoutes} from '../../dist/view-engine/src/index.js';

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

test('duplicate targets merge mapping ids while missing, same-layer and invalid endpoints are ignored',()=>{
  const s=sample();
  s.config.transitions=[
    {id:'first',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:people'},
    {id:'second',upperNodeDisplayId:'node:a:people',lowerNodeDisplayId:'node:a:letters'},
    {id:'same-layer',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:letters'},
    {id:'missing-display',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:missing'},
    {id:'missing-layer',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:people'},
  ];
  s.config.nodeDisplays.find(node=>node.id==='node:b:people').layerId='layer:missing';
  const result=routes(s);
  assert.equal(result.length,1);assert.equal(result[0].node.id,'node:a:people');
  assert.deepEqual(result[0].mappingIds,['first','second']);
  s.config.layers.reverse();
  assert.equal(routes(s)[0].direction,'exit','layer order defines direction, not relation semantics');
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
