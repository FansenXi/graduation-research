import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ViewEditor,validateViewDefinition,assignNewManualLayerPositions,planAuthoredLayerLayout} from '../../dist/view-engine/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const graph=()=>({records:new Map(fixture.records.map(record=>[record.id,structuredClone(record)])),
 relations:new Map(fixture.relations.map(relation=>[relation.id,structuredClone(relation)]))});
function view(){
 const v=structuredClone(fixture.views[0]);
 v.authoredStyles={format:'mailuo-authored-styles',version:1,node:{defaults:{labels:{overview:{fields:[{fieldId:'name'}]}}}},
  future:{keep:['source',null,{flag:true}]}};
 v.vendor={layer:v.authoredDisplay.layers[0],note:new Map([['data',{deep:['保持']}]]),empty:null};
 v.vendor.self=v;
 return v;
}

test('construction, editing, getter and session round-trip retain deep isolation and extension aliases',()=>{
 const initial=view(),editor=new ViewEditor(initial),id=initial.authoredDisplay.layers[0].id;
 const original=editor.view;
 assert.equal(original.vendor.self,original);assert.equal(original.vendor.layer,original.authoredDisplay.layers[0]);
 initial.vendor.note.get('data').deep[0]='更改外部';
 original.vendor.note.get('data').deep[0]='更改读出';
 assert.equal(editor.view.vendor.note.get('data').deep[0],'保持');
 editor.transact([{type:'layer.visibility.set',id,visible:false}],graph());
 const changed=editor.view;
 assert.equal(changed.authoredDisplay.layers[0].visible,false);assert.equal(changed.vendor.layer.visible,false);
 changed.vendor.note.get('data').deep.push('不会进入历史');
 assert.equal(editor.undo(),true);assert.equal(editor.view.authoredDisplay.layers[0].visible,true);
 assert.equal(editor.redo(),true);assert.deepEqual(editor.view.vendor.note.get('data').deep,['保持']);
 const session=editor.exportSession(),restored=ViewEditor.restoreSession(session);
 session.current.vendor.note.get('data').deep[0]='改写会话';
 assert.deepEqual(restored.view.vendor.note.get('data').deep,['保持']);
 assert.equal(restored.undo(),true);assert.equal(restored.view.authoredDisplay.layers[0].visible,true);
});

test('a later failing operation leaves the editor and all earlier operations untouched',()=>{
 const editor=new ViewEditor(view()),before=editor.exportSession();
 assert.throws(()=>editor.transact([
  {type:'layer.visibility.set',id:'layer:letters',visible:false},
  {type:'node-display.add',id:'missing-display',layerId:'layer:letters',recordId:'missing-record',position:{x:200,y:100}},
 ],graph()),/invalid references/);
 assert.deepEqual(editor.exportSession(),before);
 assert.throws(()=>editor.transact([{type:'view.setting',key:'authoredStyles',value:{format:'mailuo-authored-styles',version:1,
  node:{defaults:{fill:'invalid'}}}}],graph()),/color|fill/);
 assert.deepEqual(editor.exportSession(),before);
});

test('borrowed-view validation retains errors for an uncloneable opaque style',()=>{
 const invalid=view();invalid.authoredStyles={format:'foreign',callback(){}};
 assert.throws(()=>validateViewDefinition(invalid));
 assert.throws(()=>new ViewEditor(invalid));
 const malformed=view();malformed.authoredStyles.node.defaults.shape='hexagon';
 assert.throws(()=>validateViewDefinition(malformed),/shape/);assert.throws(()=>new ViewEditor(malformed),/shape/);
});

test('automatic placement copies nodes once without losing opaque or cyclic extension data',()=>{
 const layer={id:'layer',name:'层',visible:true,mailuoLayoutMode:'manual'},shared={keep:['未知']};
 const a={id:'a',entityId:'record:a',layerId:'layer',position:{x:0,y:0},metadata:shared};
 const b={id:'b',entityId:'record:b',layerId:'layer',position:{x:200,y:0},metadata:shared};
 const before={format:'mailuo-authored-display',version:1,layers:[layer],nodeDisplays:[a],relationDisplays:[]};
 const next={...before,nodeDisplays:[a,b]},extension={nodes:next.nodeDisplays,first:a,root:next};
 next.extra=extension;
 const result=assignNewManualLayerPositions(before,next);
 assert.deepEqual(Object.keys(result),Object.keys(next));
 assert.notEqual(result,next);assert.notEqual(result.nodeDisplays[0],a);assert.notEqual(result.extra.nodes,result.nodeDisplays);
 assert.equal(result.extra.nodes[0],result.extra.first);assert.equal(result.extra.root.extra,result.extra);
 assert.equal(result.extra.root.nodeDisplays,result.extra.nodes);assert.equal(result.extra.root.layers,result.layers);
 assert.notEqual(result.nodeDisplays[0].metadata,result.nodeDisplays[1].metadata);
 result.nodeDisplays[0].metadata.keep[0]='changed';result.extra.first.position.x=900;
 assert.deepEqual(shared.keep,['未知']);assert.equal(a.position.x,0);
 const bad=structuredClone(before);delete bad.nodeDisplays[0].position;
 const attempted={...bad,layers:[{...bad.layers[0],mailuoLayoutMode:'manual'}]};
 assert.throws(()=>assignNewManualLayerPositions(attempted,attempted),/原有节点/);
 assert.equal(Object.hasOwn(attempted.nodeDisplays[0],'position'),false);
});

test('layout mode planning preserves aliases in extension data while detaching changed arrays',()=>{
 const v=view(),config=v.authoredDisplay;
 config.extra={root:config,nodes:config.nodeDisplays,layers:config.layers,first:config.nodeDisplays[0]};
 const positions=new Map(config.nodeDisplays.map(node=>[node.id,node.position]));
 const target=config.layers[0].id;
 const planned=planAuthoredLayerLayout(config,target,'manual',positions);
 assert.deepEqual(Object.keys(planned),Object.keys(config));
 assert.equal(planned.extra.root.extra,planned.extra);
 assert.equal(planned.extra.root.nodeDisplays,planned.extra.nodes);assert.equal(planned.extra.root.layers,planned.extra.layers);
 assert.equal(planned.extra.first,planned.extra.nodes[0]);
 assert.notEqual(planned.extra.nodes,planned.nodeDisplays);assert.notEqual(planned.extra.layers,planned.layers);
 for(const node of config.nodeDisplays.filter(node=>node.layerId===target))
  assert.deepEqual(planned.nodeDisplays.find(item=>item.id===node.id).position,node.position);
 planned.extra.first.position.x=99999;planned.layers[0].name='其他';
 assert.notEqual(config.nodeDisplays[0].position.x,99999);assert.notEqual(config.layers[0].name,'其他');
});
