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
  config.layers.push({id:'layer:target',name:'目标',visible:true});
  config.nodeDisplays.find(node=>node.id==='node:b:letters').layerId='layer:target';
  const {editor}=importPack(workspace);
  return {workspace,view,config,graph:editor.snapshot,schema:editor.schema};
}
function routes(s,nodeDisplayId='node:a:letters'){
  return authoredReadingRoutes({viewId:s.view.id,config:s.config,graph:s.graph,schema:s.schema,nodeDisplayId});
}

test('a real relation alone supplies reading targets and preserves distinct role evidence',()=>{
  const s=sample(),before=structuredClone(s.workspace),first=routes(s);
  assert.equal(first.length,1);
  assert.equal(first[0].node.id,'node:b:letters');
  assert.deepEqual(first[0].relations[0].from.branches.map(branch=>branch.role),['sender','author']);
  assert.equal(first[0].relations[0].to.branches[0].role,'recipient');
  assert.equal(first[0].relations[0].relation.fields.source_id,'source:letter');
  const plan=planPreviewReading({viewId:s.view.id,config:s.config,selectedDisplayId:'node:a:letters',routes:first});
  assert.deepEqual(plan.targetDisplayIds,['node:b:letters']);
  assert.equal(plan.mappingRenderIds.size,0,'a real relation is drawn through its relation display');
  assert.deepEqual(s.workspace,before);
  assert.equal(routes(s,'node:b:letters')[0].node.id,'node:a:letters');
});

test('same target merges real relations while stale branches and ungrounded mappings do not create paths',()=>{
  const s=sample(),config=s.config,original=s.graph.relations.get('relation:letter');
  s.graph.relations.set('relation:second',{...structuredClone(original),id:'relation:second'});
  config.relationDisplays.push({...structuredClone(config.relationDisplays[0]),id:'display:second',relationId:'relation:second'});
  config.transitions=[{id:'preference',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:b:letters'}];
  const first=routes(s);
  assert.equal(first.length,1);
  assert.deepEqual(first[0].mappingIds,['preference']);
  assert.deepEqual(first[0].relations.map(relation=>relation.relation.id),['relation:letter','relation:second']);
  s.graph.relations.delete('relation:letter');
  assert.deepEqual(routes(s)[0].relations.map(relation=>relation.relation.id),['relation:second']);
  s.graph.relations.delete('relation:second');
  assert.deepEqual(routes(s),[],'a cross-object preference is not a relationship');
  config.nodeDisplays.push({id:'node:a:target',entityId:'person:a',layerId:'layer:target'});
  config.transitions.push({id:'identity',upperNodeDisplayId:'node:a:letters',lowerNodeDisplayId:'node:a:target'});
  assert.equal(routes(s)[0].node.id,'node:a:target','explicit identity correspondence needs no relation');
  config.layers.reverse();
  assert.equal(routes(s)[0].direction,'exit','current author layer order defines direction');
});

test('moving a display into and out of the source layer preserves relation identity',()=>{
  const s=sample(),display=s.config.nodeDisplays.find(node=>node.id==='node:b:letters');
  const first=routes(s);
  assert.equal(first[0].relations[0].relation.id,'relation:letter');
  display.layerId='layer:letters';
  assert.deepEqual(routes(s),[]);
  display.layerId='layer:target';
  assert.equal(routes(s)[0].relations[0].relation.id,'relation:letter');
  s.config.relationDisplays[0].branches.find(branch=>branch.id==='recipient').role='sender';
  assert.deepEqual(routes(s),[],'an invalid endpoint cannot remain a route');
});

test('Newton example preserves the five actual relation identities for the shared target',async()=>{
  const file=new URL('../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const project=await decodeProject(await readFile(file));
  const decoded=await decodeWorkspaceV3(JSON.stringify(project.workspace));
  const view=decoded.views[0],config=view.authoredDisplay,graph=decoded.editor.snapshot;
  const input={viewId:view.id,config,graph,schema:decoded.editor.schema,allowIncompleteRelations:true};
  const result=authoredReadingRoutes({...input,nodeDisplayId:'four:people:r-halley'});
  const target=result.find(route=>route.node.id==='four:works:r-principia');
  assert.ok(target);
  assert.equal(target.mappingIds.includes('four-route:halley-principia'),true);
  assert.equal(target.relations.length,5);
  assert.equal(new Set(target.relations.map(item=>item.relation.id)).size,5);
  assert.equal(result.filter(route=>route.node.id===target.node.id).length,1);
});
