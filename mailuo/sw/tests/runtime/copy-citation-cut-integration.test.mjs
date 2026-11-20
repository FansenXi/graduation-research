import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeWorkspaceV2} from '../../dist/package-io/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';
import {CutClipboardController,planCitationPreservingCopyV2,commitCitationPreservingCopyV2,
  restoreCitationPreservingCopyV2} from '../../dist/workspace-commands/src/index.js';

test('a cited relation survives a copy followed by cut, and each transaction can be undone in order',async()=>{
  const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  const before={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1}};
  before.views[0].authoredDisplay.layers.push({id:'layer:cut-target',name:'剪切目标',visible:true});
  const locator={sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'甲乙'};
  before.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙通信'}]}];
  before.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator,
    originalLocator:locator,status:'verified',evidence:{note:'原始证据'}}];
  const snapshot=structuredClone(before),numbers=new Map();
  const ids=kind=>{const count=(numbers.get(kind)??0)+1;numbers.set(kind,count);return `copy:${kind}:${count}`;};
  const plan=await planCitationPreservingCopyV2(before,{viewId:'view:layers',
    selectedNodeDisplayIds:['node:a:letters','node:b:letters'],
    targets:[{sourceLayerId:'layer:letters',newLayer:{id:'layer:copy',name:'复制层',visible:true}}]},ids);
  const copied=await commitCitationPreservingCopyV2(before,plan);
  assert.deepEqual(copied.workspace.citations.at(-1),{...before.citations[0],id:'copy:citation:1',
    target:{kind:'relation',id:'copy:relation:1'}});
  const decoded=await decodeWorkspaceV2(JSON.stringify(copied.workspace));
  const graph=decoded.editor.snapshot,viewEditor=new ViewEditor(decoded.views[0]),cut=new CutClipboardController();
  const projectId=before.id,workspaceVersion='0.5.2',displayIds=['copy:node-display:1','copy:node-display:2'];
  cut.cut({projectId,workspaceVersion,viewEditor,graph,displayIds});
  const preview=cut.previewPaste({projectId,workspaceVersion,viewEditor,graph,targets:[
    {id:displayIds[0],targetLayerId:'layer:cut-target',x:100,y:50},
    {id:displayIds[1],targetLayerId:'layer:cut-target',x:200,y:50}]});
  assert.equal(preview.canCommit,true,JSON.stringify(preview.conflicts));
  const moved=cut.stagePaste({projectId,workspaceVersion,viewEditor,graph,preview});
  cut.confirmPaste({projectId,workspaceVersion,viewEditor:moved.viewEditor,graph,receipt:moved.receipt});
  const afterCut=structuredClone(copied.workspace);afterCut.views[0]=moved.viewEditor.view;
  assert.deepEqual(afterCut.relations,copied.workspace.relations);
  assert.deepEqual(afterCut.citations,copied.workspace.citations);
  assert.deepEqual(afterCut.sourceVersions,before.sourceVersions);
  for(const id of displayIds)assert.equal(afterCut.views[0].authoredDisplay.nodeDisplays.find(node=>node.id===id).layerId,'layer:cut-target');
  await assert.rejects(restoreCitationPreservingCopyV2(afterCut,copied.history,'undo'),/stale|changed/i);
  assert.equal(moved.viewEditor.undo(),true);
  const undoCut=structuredClone(afterCut);undoCut.views[0]=moved.viewEditor.view;
  assert.deepEqual(undoCut,copied.workspace);
  assert.deepEqual(await restoreCitationPreservingCopyV2(undoCut,copied.history,'undo'),before);
  assert.deepEqual(before,snapshot);
});
