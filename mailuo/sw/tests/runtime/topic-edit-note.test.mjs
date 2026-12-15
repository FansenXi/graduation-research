import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2,decodeWorkspaceV3,importPack} from '../../dist/package-io/src/index.js';
import {createWorkspaceHistoryApi,prepareVersionedWorkspaceBatch as prepare,workspaceCommandRegistry}
  from '../../dist/workspace-commands/src/index.js';

const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const clone=value=>structuredClone(value);
const parent='node:a:letters',anchor='node:b:letters',viewId='view:layers';
function sample(version='0.5.3'){
  const workspace=clone(fixture);workspace.formatVersion=version;
  if(version!=='0.5.1')workspace.exchange={format:'mailuo-exchange',version:1};
  workspace.records[0].mailuoNote='  父主题笔记\n\n保留内容  ';
  workspace.sources=[];delete workspace.relations[0].fields.source_id;
  const config=workspace.views[0].authoredDisplay;
  config.nodeDisplays[1].mailuoParentDisplayId=parent;
  config.transitions=[{id:'route:existing',upperNodeDisplayId:parent,lowerNodeDisplayId:'node:a:people'}];
  return workspace;
}
const command=(action,extra={})=>({type:'topic.edit',action,viewId,displayId:action==='child'?parent:anchor,
  name:'  子主题  ',recordId:'record:new',nodeId:'node:new',typeId:'record.default.notes',...extra});
const displays=workspace=>workspace.views[0].authoredDisplay;

test('child and sibling preserve the new note exactly without requiring a source or citation',async()=>{
  for(const version of ['0.5.1','0.5.2','0.5.3'])for(const action of ['child','sibling']){
    const before=sample(version),saved=clone(before),note='  一段笔记\n\n第二段\n尾部空格  ';
    const after=(await prepare(before,[command(action,{note})])).workspace;
    assert.deepEqual(before,saved);
    assert.deepEqual(after.records.slice(0,-1),before.records);
    assert.equal(after.records.at(-1).fields.name,'子主题');
    assert.equal(after.records.at(-1).mailuoNote,note);
    assert.equal(displays(after).nodeDisplays.find(node=>node.id==='node:new').mailuoParentDisplayId,parent);
    assert.deepEqual(after.relations,before.relations);assert.deepEqual(after.sources,[]);
    assert.equal(after.citations,undefined);assert.equal(after.sourceVersions,undefined);
    assert.deepEqual(displays(after).relationDisplays,displays(before).relationDisplays);
    assert.deepEqual(displays(after).transitions,displays(before).transitions);
    if(version==='0.5.1')importPack(after);
    else await (version==='0.5.2'?decodeWorkspaceV2:decodeWorkspaceV3)(JSON.stringify(after));
  }
});

test('empty notes are omitted, whitespace is retained, and other actions reject note fields',async()=>{
  const before=sample(),saved=clone(before);
  for(const action of ['child','sibling']){
    const absent=(await prepare(before,[command(action)])).workspace;
    const empty=(await prepare(before,[command(action,{note:''})])).workspace;
    const whitespace=(await prepare(before,[command(action,{note:'  \n  '})])).workspace;
    assert.equal(Object.hasOwn(absent.records.at(-1),'mailuoNote'),false);
    assert.equal(Object.hasOwn(empty.records.at(-1),'mailuoNote'),false);
    assert.equal(whitespace.records.at(-1).mailuoNote,'  \n  ');
    for(const invalid of [null,42,[],{}])await assert.rejects(prepare(before,[command(action,{note:invalid})]));
  }
  await assert.rejects(prepare(before,[{type:'topic.edit',action:'parent',viewId,displayId:anchor,parentId:parent,note:'不允许'}]),/字段/);
  await assert.rejects(prepare(before,[{type:'topic.edit',action:'collapse',viewId,displayId:parent,collapsed:true,note:'不允许'}]),/字段/);
  assert.deepEqual(before,saved);
});

test('each child or sibling creation is one undoable and redoable history action',async()=>{
  for(const action of ['child','sibling']){
    const initial=sample(),api=createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('note',initial);
    async function act(requestId,action){
      const request={workspaceId:'note',expectedRevision:session.revision,requestId,action};
      session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,request))).session;
    }
    await act('create',{kind:'edit',operations:[command(action,{note:'原有思考\n\n子主题内容  '})]});
    const created=clone(session.workspace);
    assert.equal(created.records.at(-1).mailuoNote,'原有思考\n\n子主题内容  ');
    assert.deepEqual(created.records.slice(0,-1),initial.records);
    assert.deepEqual(created.relations,initial.relations);assert.equal(created.citations,undefined);
    await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,initial);
    await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,created);
  }
});

test('registry allows note only on the child and sibling variants',()=>{
  const input=workspaceCommandRegistry['topic.edit'].input;
  assert.equal(input.properties.note.type,'string');
  assert.equal(input.oneOf[0].properties.note.type,'string');
  assert.equal(input.oneOf[0].required.includes('note'),false);
  for(const other of input.oneOf.slice(1)){
    assert.equal(other.properties.note,undefined);
    assert.equal(other.additionalProperties,false);
  }
});
