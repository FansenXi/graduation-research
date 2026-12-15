import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareAuthoredStyles,resolvePresentation} from '../../dist/presentation-engine/src/index.js';
import {projectAuthoredView} from '../../dist/projection-engine/src/index.js';
import {resolveAuthoredLayoutLabels} from '../../dist/spatial-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
function input(){
 const data=structuredClone(fixture),view=data.views[0];
 const byId=items=>new Map(items.map(item=>[item.id,item]));
 const snapshot={records:byId(data.records),relations:byId(data.relations),sources:byId(data.sources)};
 data.schema.recordTypes[0].fields.push({id:'source',dataType:'source-reference'},{id:'shelf',dataType:'string'});
 snapshot.records.get('person:a').fields.source='source:letter';
 view.authoredStyles={format:'mailuo-authored-styles',version:1,
  node:{defaults:{labels:{overview:{fields:[{fieldId:'name'},{fieldId:'source'}],separator:' / '},
   detail:{fields:[{fieldId:'shelf',fallback:'缺少编号'}],separator:'・'}}},
   layers:[{layerId:'layer:letters',style:{labels:{overview:{fields:[{fieldId:'name'},{fieldId:'shelf',fallback:'缺少编号'}],separator:'，'}}}}],
   rules:[{id:'type-rule',priority:1,match:{typeId:data.records[0].typeId},style:{labels:{selected:{fields:[{fieldId:'name'}]}}}}],
   displays:[{nodeDisplayId:'node:a:letters',style:{labels:{overview:{fields:[{fieldId:'source'}]}}}}]},
  edge:{defaults:{name:'通信',roleLabels:true},
   layers:[{layerId:'layer:people',style:{name:'讨论'}}],
   displays:[{displayId:'display:letter:letters',branches:[{branchId:'sender',style:{name:'寄出',roleLabels:false}},{branchId:'author',style:{name:''}}]}]}};
 return {view,snapshot,schema:data.schema};
}
function prepared(x){const result=prepareAuthoredStyles(x.view,x.snapshot,{schema:x.schema});assert.equal(result.status,'ready');return result;}
function expectedNode(resolver,target){const x=resolver.resolveNode(target);return x.status==='resolved'&&x.label?
 {fields:x.label.fields,separator:x.style.labels?.[x.label.sourceStage]?.separator??' · '}:undefined;}
function expectedEdge(resolver,target){const x=resolver.resolveEdge(target);return x.status==='resolved'?{name:x.style.name,roleLabels:x.style.roleLabels}:undefined;}

test('layout label readers share full style precedence, fallback and target diagnostics',()=>{
 const x=input(),resolver=prepared(x);
 for(const node of x.view.authoredDisplay.nodeDisplays)for(const stage of ['overview','detail','selected']){
  const target={nodeDisplayId:node.id,stage};
  assert.deepEqual(resolver.layoutNodeLabel(target),expectedNode(resolver,target));
 }
 for(const display of x.view.authoredDisplay.relationDisplays)for(const branch of display.branches){
  const target={displayId:display.id,branchId:branch.id};
  assert.deepEqual(resolver.layoutEdgeLabel(target),expectedEdge(resolver,target));
 }
 const missingNode={nodeDisplayId:'missing',stage:'overview'},missingBranch={displayId:'display:letter:letters',branchId:'missing'};
 assert.equal(resolver.layoutNodeLabel(missingNode),undefined);assert.equal(resolver.layoutEdgeLabel(missingBranch),undefined);
 assert.throws(()=>resolver.layoutNodeLabel({nodeDisplayId:'',stage:'overview'}),/invalid node/);
 assert.throws(()=>resolver.layoutEdgeLabel({displayId:''}),/invalid edge/);
 const broken=input();broken.snapshot.relations.get('relation:letter').roles.sender=[];
 const invalid=prepared(broken),target={displayId:'display:letter:letters',branchId:'sender'};
 assert.equal(invalid.resolveEdge(target).status,'invalid-target');assert.equal(invalid.layoutEdgeLabel(target),undefined);
});

test('unresolved layout and paint share private diagnostics, inspector reads stay independent',()=>{
 const x=input(),node=x.view.authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:letters');
 node.layerId='missing';
 const edge={displayId:'display:letter:letters',branchId:'sender'};
 const target={nodeDisplayId:node.id,stage:'overview'},resolver=prepared(x);
 node.layerId='layer:letters';
 const clone=globalThis.structuredClone;
 let copies=0;
 globalThis.structuredClone=(value,options)=>{copies++;return clone(value,options);};
 try{
  assert.equal(resolver.layoutEdgeLabel(edge),undefined);
  assert.equal(resolver.nodePaint(target),undefined);
  assert.equal(resolver.edgePaint(edge),undefined);
  assert.equal(resolver.layoutNodeLabel(target),undefined);
 }finally{globalThis.structuredClone=clone;}
 const first=resolver.resolveEdge(edge);
 assert.equal(first.status,'invalid-target');
 const original=structuredClone(first);
 assert.ok(original.issues.some(issue=>issue.reason==='node-layer-missing'));
 first.issues[0].reason='tampered';
 first.issues.length=0;
 assert.deepEqual(resolver.resolveEdge(edge),original);
 assert.equal(resolver.resolveNode(target).issues[0].reason,'layer-missing');
 assert.equal(copies,0);
});

test('layout label output is detached and a fresh resolver observes edits',()=>{
 const x=input(),resolver=prepared(x),node={nodeDisplayId:'node:a:letters',stage:'overview'},edge={displayId:'display:letter:letters',branchId:'sender'};
 const original=resolver.layoutNodeLabel(node),edgeOriginal=resolver.layoutEdgeLabel(edge);
 resolver.layoutNodeLabel(node).fields[0].value='改写返回值';resolver.layoutEdgeLabel(edge).name='改写返回值';
 assert.deepEqual(resolver.layoutNodeLabel(node),original);assert.deepEqual(resolver.layoutEdgeLabel(edge),edgeOriginal);
 x.view.authoredStyles.edge.displays[0].branches[0].style.name='已修改';
 x.snapshot.records.get('person:a').fields.source='missing';
 assert.deepEqual(resolver.layoutNodeLabel(node),original);assert.deepEqual(resolver.layoutEdgeLabel(edge),edgeOriginal);
 const updated=prepared(x);
 assert.equal(updated.layoutNodeLabel(node).fields[0].value,'missing');
 assert.equal(updated.layoutEdgeLabel(edge).name,'已修改');
});

test('full and compact style results produce identical node and relation label footprints',()=>{
 const x=input(),resolver=prepared(x),full=projectAuthoredView(x.view,x.snapshot,{includeHiddenLayers:true,includeCollapsedTopics:true});
 assert.equal(full.status,'authored');
 const oldPath={...resolver,layoutNodeLabel:target=>expectedNode(resolver,target),layoutEdgeLabel:target=>expectedEdge(resolver,target)};
 const labels=style=>resolveAuthoredLayoutLabels(full.config.layers,full.projection,x.snapshot,resolvePresentation(x.schema,x.view),style,x.schema);
 assert.deepEqual(labels(resolver),labels(oldPath));
 const {layoutNodeLabel:unusedNode,layoutEdgeLabel:unusedEdge,...legacy}=resolver;
 assert.deepEqual(labels(legacy),labels(oldPath));
 assert.ok(labels(resolver).nodes.size>0);assert.ok(labels(resolver).edges.size>0);
});
