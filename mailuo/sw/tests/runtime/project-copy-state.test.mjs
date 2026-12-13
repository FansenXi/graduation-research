import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackProjectCopy,projectTransferLabel} from '../../apps/web-react/src/project-copy-state.ts';

test('a copy request follows the exported workspace through edits, undo and redo',()=>{
  const original={nodes:[{id:'a'},{id:'b'}],references:[{source:'s1'}]};
  const copy=trackProjectCopy('当前项目-副本.mlproj',original);
  const changed={...original,references:[{source:'s2'}]};
  assert.deepEqual(copy(original,false),{name:'当前项目-副本.mlproj',status:'current'});
  assert.equal(copy(changed,false).status,'changed');
  assert.equal(copy({references:original.references,nodes:structuredClone(original.nodes)},false).status,'current');
  assert.equal(copy(changed,false).status,'changed');
  assert.equal(copy({...original,nodes:[...original.nodes].reverse()},false).status,'changed');
  assert.equal(trackProjectCopy('新副本.mlproj',changed)(changed,false).status,'current');
});

test('unconfirmed inputs never appear in the downloaded state or clear writeback warnings',()=>{
  const workspace={relations:[]},copy=trackProjectCopy('副本.mlproj',workspace);
  assert.equal(copy(workspace,true).status,'pending');
  assert.equal(copy({relations:[1]},true).status,'pending');
  assert.equal(copy(workspace,false).status,'current');
  assert.match(projectTransferLabel(copy(workspace,false),true),/原文件未写回/);
  assert.doesNotMatch(projectTransferLabel(copy(workspace,false),false),/原文件|已写|已保存/);
  assert.match(projectTransferLabel(copy({relations:[1]},false),true),/有改动/);
  assert.doesNotMatch(projectTransferLabel(copy(workspace,true),true),/已请求|已写|已保存/);
});
