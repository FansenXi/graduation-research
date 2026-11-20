import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {importPack} from '../../dist/package-io/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/authored-styles.js';
import * as commands from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function ids(){const n=new Map();return kind=>{const next=(n.get(kind)??0)+1;n.set(kind,next);return `copy:${kind}:${next}`;};}
function plan(workspace,selected,targets,citations=[]){
  assert.equal(typeof commands.planSelectedLayerCopy,'function','copy needs a shared preview contract');
  return commands.planSelectedLayerCopy(workspace.views[0],importPack(workspace).editor.snapshot,{selectedNodeDisplayIds:selected,targets,citations},ids());
}
const target={sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'通信副本',visible:true}};

test('copying selected nodes into a new layer keeps shared node identities and creates independent internal relations',()=>{
  const before=structuredClone(fixture),p=plan(fixture,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.conflicts,[]);
  assert.deepEqual(p.nodes.map(item=>[item.sourceDisplayId,item.newDisplayId,item.recordId,item.targetLayerId]),[
    ['node:a:letters','copy:node-display:1','person:a','layer:copy'],
    ['node:b:letters','copy:node-display:2','person:b','layer:copy'],
  ]);
  assert.deepEqual(p.relations.map(item=>[item.sourceRelationId,item.newRelationId]),[['relation:letter','copy:relation:1']]);
  const out=commands.prepareWorkspaceBatch(fixture,p.operations).workspace;
  assert.deepEqual(out.records,fixture.records,'same-project copies refer to the existing nodes');
  assert.deepEqual(out.relations.find(item=>item.id==='relation:letter'),fixture.relations[0]);
  const created=out.relations.find(item=>item.id==='copy:relation:1');
  assert.deepEqual(created.roles,fixture.relations[0].roles);
  assert.deepEqual(created.fields,fixture.relations[0].fields,'source fields must carry across');
  const config=out.views[0].authoredDisplay;
  assert.deepEqual(config.layers.at(-1),target.newLayer);
  assert.deepEqual(config.nodeDisplays.slice(-2).map(item=>[item.id,item.entityId,item.layerId]),[
    ['copy:node-display:1','person:a','layer:copy'],['copy:node-display:2','person:b','layer:copy']]);
  const line=config.relationDisplays.at(-1);
  assert.equal(line.relationId,'copy:relation:1');assert.equal(line.layerId,'layer:copy');
  assert.deepEqual(line.branches.map(branch=>branch.nodeDisplayId),['copy:node-display:1','copy:node-display:2','copy:node-display:1']);
  assert.deepEqual(out.views[1],fixture.views[1]);assert.deepEqual(fixture,before);
});

test('a relation partly outside the selected set is not copied or modified',()=>{
  const p=plan(fixture,['node:a:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.relations,[]);
  assert.deepEqual(p.excludedRelationDisplayIds,['display:letter:letters']);
  const out=commands.prepareWorkspaceBatch(fixture,p.operations).workspace;
  assert.deepEqual(out.relations,fixture.relations);
  assert.equal(out.views[0].authoredDisplay.relationDisplays.length,2);
});

test('citations attached to a copied relation block commit until evidence can be copied safely',()=>{
  const citation={id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'1',range:{start:0,end:4},excerpt:'text'},
    originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'1',range:{start:0,end:4},excerpt:'text'},status:'verified'};
  const p=plan(fixture,['node:a:letters','node:b:letters'],[target],[citation]);
  assert.equal(p.canCommit,false);assert.deepEqual(p.operations,[]);
  assert.deepEqual(p.conflicts,[{kind:'citation-copy-not-supported',relationId:'relation:letter',citationIds:['citation:letter']}]);
});

test('cross-layer selection copies mappings only when both ends are selected',()=>{
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredDisplay.transitions=[{id:'transition:a',upperNodeDisplayId:'node:a:people',lowerNodeDisplayId:'node:a:letters'},
    {id:'transition:b',upperNodeDisplayId:'node:b:people',lowerNodeDisplayId:'node:b:letters'}];
  const p=plan(workspace,['node:a:people','node:a:letters'],[
    {sourceLayerId:'layer:people',newLayer:{id:'layer:people-copy',name:'人物副本',visible:true}},target]);
  assert.equal(p.canCommit,true);
  const out=commands.prepareWorkspaceBatch(workspace,p.operations).workspace;
  const routes=out.views[0].authoredDisplay.transitions;
  assert.equal(routes.length,3);assert.deepEqual(routes.slice(0,2),workspace.views[0].authoredDisplay.transitions);
  assert.deepEqual(routes[2],{id:'copy:transition:1',upperNodeDisplayId:'copy:node-display:1',lowerNodeDisplayId:'copy:node-display:2'});
});

test('a mismatched branch or colliding target is rejected before a copy can be committed',()=>{
  const workspace=structuredClone(fixture),config=workspace.views[0].authoredDisplay;
  config.relationDisplays[0].branches[1].nodeDisplayId='node:a:letters';
  assert.throws(()=>plan(workspace,['node:a:letters','node:b:letters'],[target]),/participant|branch/i);
  assert.throws(()=>plan(fixture,['node:a:letters','node:b:letters'],[
    {sourceLayerId:'layer:letters',newLayer:{id:'layer:people',name:'重复',visible:true}}]),/target/i);
});

test('customized styles follow copied node and relation displays while original styles remain unchanged',()=>{
  const workspace=structuredClone(fixture);
  workspace.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{layers:[{layerId:'layer:letters',style:{fill:'#445566'}}],rules:[
      {id:'rule:letters',priority:2,match:{layerId:'layer:letters'},style:{stroke:'#123456'}},
      {id:'rule:global',priority:2,match:{},style:{fill:'#778899'}},
    ],displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square',fill:'#112233'}}]},
    edge:{layers:[{layerId:'layer:letters',style:{widthPx:2}}],displays:[{
      displayId:'display:letter:letters',style:{color:'#778899'},branches:[{branchId:'sender',style:{line:'dashed'}}],
    }]}};
  const before=structuredClone(workspace.views[0].authoredStyles);
  const p=plan(workspace,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,true);assert.deepEqual(p.conflicts,[]);
  const result=commands.prepareWorkspaceBatch(workspace,p.operations).workspace,out=result.views[0].authoredStyles;
  assert.deepEqual(out.node.layers,[...before.node.layers,{layerId:'layer:copy',style:{fill:'#445566'}}]);
  assert.deepEqual(out.node.rules.map(rule=>[rule.id,rule.match.layerId??null]),[
    ['rule:letters','layer:letters'],['copy:node-style-rule:1','layer:copy'],['rule:global',null]]);
  assert.deepEqual(out.node.displays,[...before.node.displays,{nodeDisplayId:'copy:node-display:1',style:{shape:'square',fill:'#112233'}}]);
  assert.deepEqual(out.edge.layers,[...before.edge.layers,{layerId:'layer:copy',style:{widthPx:2}}]);
  assert.deepEqual(out.edge.displays,[...before.edge.displays,{displayId:'copy:relation-display:1',style:{color:'#778899'},
    branches:[{branchId:'copy:branch:1',style:{line:'dashed'}}]}]);
  const resolved=prepareAuthoredStyles(result.views[0],importPack(result).editor.snapshot);
  assert.equal(resolved.status,'ready');
  assert.deepEqual(resolved.resolveNode({nodeDisplayId:'copy:node-display:1',stage:'overview'}).style,
    {fill:'#112233',stroke:'#123456',shape:'square'});
  assert.deepEqual(resolved.resolveEdge({displayId:'copy:relation-display:1',branchId:'copy:branch:1'}).style,
    {widthPx:2,color:'#778899',line:'dashed'});
  assert.deepEqual(workspace.views[0].authoredStyles,before);
});

test('an unknown style format prevents copying until its contents can be preserved',()=>{
  const workspace=structuredClone(fixture);workspace.views[0].authoredStyles={format:'unknown',version:9,custom:{keep:true}};
  const p=plan(workspace,['node:a:letters','node:b:letters'],[target]);
  assert.equal(p.canCommit,false);assert.deepEqual(p.operations,[]);
  assert.deepEqual(p.conflicts,[{kind:'style-copy-not-supported'}]);
});
