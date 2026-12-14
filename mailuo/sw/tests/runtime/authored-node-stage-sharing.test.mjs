import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const byId=items=>new Map(items.map(item=>[item.id,item]));
function input(){
 const d=structuredClone(fixture),view=d.views[0],record=d.records.find(item=>item.id==='person:a');
 record.fields.year=0;record.fields.shelf='馆藏甲';
 d.schema.recordTypes[0].fields.push({id:'year',dataType:'number'},{id:'shelf',dataType:'string'});
 const extra={nested:new Map([['e',{value:['保留']}]]),self:null};extra.self=extra;
 const spec=(fieldId,separator)=>({fields:[{fieldId,fallback:'缺失'}],separator,extra});
 view.authoredStyles={format:'mailuo-authored-styles',version:1,
  node:{defaults:{shape:'circle',fill:'#112233',labels:{overview:spec('name',' / '),detail:spec('year',' · ')}},
   layers:[{layerId:'layer:letters',style:{shape:'square',labels:{detail:spec('shelf','、')}}}],
   rules:[{id:'zero',priority:1,match:{field:{fieldId:'year',equals:0}},style:{stroke:'#445566',labels:{selected:spec('shelf',' | ')}}}],
   displays:[{nodeDisplayId:'node:a:letters',style:{fill:'#778899'}}]}};
 return {view,snapshot:{records:byId(d.records),relations:byId(d.relations)},schema:d.schema};
}

test('layout and paint do not copy label specifications after preparation, including cyclic extensions',()=>{
 const {view,snapshot,schema}=input(),resolver=prepareAuthoredStyles(view,snapshot,{schema});
 const clone=globalThis.structuredClone;
 let reads=0;
 globalThis.structuredClone=(value,options)=>{reads++;return clone(value,options);};
 try{
  for(const stage of ['overview','detail','selected']){
   const target={nodeDisplayId:'node:a:letters',stage};
   const layout=resolver.layoutNodeLabel(target),paint=resolver.nodePaint(target);
   assert.equal(paint.separator,layout.separator);
   assert.deepEqual(paint.label.fields,layout.fields);
   layout.fields[0].value='改动';paint.label.fields[0].value='涂改';
   assert.equal(resolver.nodePaint(target).label.text,stage==='overview'?'甲':'馆藏甲');
  }
 }finally{globalThis.structuredClone=clone;}
 assert.equal(reads,0);
 const {style}=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
 assert.deepEqual(style.labels.detail.extra.nested.get('e').value,['保留']);
});

test('each stage retains its own mutable style, source, label and extension copies',()=>{
 const {view,snapshot,schema}=input(),resolver=prepareAuthoredStyles(view,snapshot,{schema});
 assert.equal(resolver.status,'ready');
 const target=stage=>({nodeDisplayId:'node:a:letters',stage});
 // Layout resolves overview first; the visible canvas then reads all stages.
 assert.equal(resolver.layoutNodeLabel(target('overview')).fields[0].value,'甲');
 const overview=resolver.resolveNode(target('overview')),detail=resolver.resolveNode(target('detail')),
  selected=resolver.resolveNode(target('selected')),again=resolver.resolveNode(target('overview'));
 for(const result of [overview,detail,selected,again])assert.equal(result.status,'resolved');
 assert.equal(overview.label.text,'甲');assert.equal(detail.label.text,'馆藏甲');assert.equal(selected.label.text,'馆藏甲');
 assert.equal(overview.style.shape,'square');assert.equal(overview.style.fill,'#778899');assert.equal(overview.style.stroke,'#445566');
 assert.equal(overview.sources['labels.detail'].level,'layer');assert.equal(overview.sources['labels.selected'].level,'rule');
 for(const result of [overview,detail,selected,again]){
  const extra=result.style.labels.overview.extra;assert.equal(extra.self,extra);
  assert.deepEqual(extra.nested.get('e').value,['保留']);
 }
 overview.style.labels.overview.extra.nested.get('e').value.push('更改');
 assert.deepEqual(overview.style.labels.detail.extra.nested.get('e').value,['保留']);
 overview.style.labels.detail.fields[0].fieldId='tampered';
 overview.sources['labels.detail'].level='tampered';
 overview.label.fields[0].value='tampered';overview.label.attempts[0].status='omitted';
 for(const result of [detail,selected,again,resolver.resolveNode(target('overview'))]){
  assert.deepEqual(result.style.labels.overview.extra.nested.get('e').value,['保留']);
  assert.equal(result.style.labels.detail.fields[0].fieldId,'shelf');
  assert.equal(result.sources['labels.detail'].level,'layer');
 }
 assert.equal(again.label.fields[0].value,'甲');assert.equal(again.label.attempts[0].status,'value');
 view.authoredStyles.node.defaults.fill='#ffffff';snapshot.records.get('person:a').fields.name='更名';
 assert.equal(resolver.resolveNode(target('overview')).label.text,'甲');
 assert.equal(prepareAuthoredStyles(view,snapshot,{schema}).resolveNode(target('overview')).label.text,'更名');
});

test('a shared input label specification yields independent output stages',()=>{
 const {view,snapshot,schema}=input(),shared=view.authoredStyles.node.defaults.labels.overview;
 view.authoredStyles.node.defaults.labels.detail=shared;
 view.authoredStyles.node.defaults.labels.selected=shared;
 view.authoredStyles.node.layers=[];view.authoredStyles.node.rules=[];
 const resolver=prepareAuthoredStyles(view,snapshot,{schema});
 const value=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
 assert.notEqual(value.style.labels.overview,value.style.labels.detail);
 assert.notEqual(value.style.labels.detail,value.style.labels.selected);
 value.style.labels.overview.fields[0].fieldId='changed';
 assert.equal(value.style.labels.detail.fields[0].fieldId,'name');
 assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'detail'}).label.text,'甲');
});

test('unresolved and invalid displays remain isolated across every stage',()=>{
 const {view,snapshot,schema}=input();
 snapshot.records.delete('person:a');
 const resolver=prepareAuthoredStyles(view,snapshot,{schema});
 for(const stage of ['overview','detail','selected']){
  assert.deepEqual(resolver.resolveNode({nodeDisplayId:'missing',stage}),{status:'missing-node-display'});
  assert.deepEqual(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage}),{status:'missing-record'});
 }
 const other=input();other.view.authoredDisplay.nodeDisplays[0].layerId='missing-layer';
 const invalid=prepareAuthoredStyles(other.view,other.snapshot,{schema:other.schema});
 const target=stage=>({nodeDisplayId:other.view.authoredDisplay.nodeDisplays[0].id,stage});
 const first=invalid.resolveNode(target('overview'));assert.equal(first.status,'invalid-target');
 first.issues[0].reason='tampered';
 assert.equal(invalid.resolveNode(target('detail')).issues[0].reason,'layer-missing');
 assert.equal(invalid.resolveNode(target('overview')).issues[0].reason,'layer-missing');
});

test('unexpected non-scalar view identifiers still use full defensive cloning',()=>{
 const {view,snapshot,schema}=input();view.id={extension:['unusual']};
 const prepared=prepareAuthoredStyles(view,snapshot,{schema});
 const target={nodeDisplayId:'node:a:letters',stage:'overview'};
 const first=prepared.resolveNode(target);assert.deepEqual(first.viewId,{extension:['unusual']});
 first.viewId.extension.push('changed');
 assert.deepEqual(prepared.resolveNode(target).viewId,{extension:['unusual']});
});

test('edge direction extensions stay detached between branches and repeated reads',()=>{
 const {view,snapshot,schema}=input(),direction={fromRole:'sender',toRole:'recipient',extension:{items:new Map([['key',{note:'保留'}]])}};
 direction.extension.self=direction;
 view.authoredStyles.edge={defaults:{name:'通信',roleLabels:true,direction}};
 const resolver=prepareAuthoredStyles(view,snapshot,{schema});
 const sender={displayId:'display:letter:letters',branchId:'sender'},recipient={displayId:'display:letter:letters',branchId:'recipient'};
 const first=resolver.resolveEdge(sender),other=resolver.resolveEdge(recipient);
 assert.equal(first.status,'resolved');assert.equal(other.status,'resolved');
 assert.equal(first.style.direction.extension.self,first.style.direction);
 first.style.direction.extension.items.get('key').note='更改';
 assert.equal(other.style.direction.extension.items.get('key').note,'保留');
 assert.equal(resolver.resolveEdge(sender).style.direction.extension.items.get('key').note,'保留');
 assert.equal(direction.extension.items.get('key').note,'保留');
});

test('a prepared resolver is independent of the original view, graph and schema before its first lookup',()=>{
  const {view,snapshot,schema}=input(),id=view.id;
  const resolver=prepareAuthoredStyles(view,snapshot,{schema});
  view.id='changed';
  view.authoredStyles.node.defaults.labels.overview.fields[0].fieldId='shelf';
  view.authoredDisplay.nodeDisplays.length=0;
  snapshot.records.get('person:a').fields.name='外部改动';
  for(const type of schema.recordTypes){
    for(const field of type.fields)field.dataType='quantity';
    type.id='replaced';
  }
  const result=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'overview'});
  assert.equal(result.status,'resolved');
  assert.equal(result.viewId,id);
  assert.equal(result.label.text,'甲');
  assert.equal(result.style.fill,'#778899');
  assert.equal(result.style.labels.overview.fields[0].fieldId,'name');
});
