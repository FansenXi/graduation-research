import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackFileContents,trackProjectCopy,projectTransferLabel} from '../../apps/web-react/src/project-copy-state.ts';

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

test('undoing a change can restore file contents even at a later service revision',()=>{
  const source={records:[{id:'a',fields:{name:'甲'}}],views:[{id:'v',positions:{a:{x:5,y:6}}}]};
  const original=trackFileContents(source);
  const changed=structuredClone(source);
  changed.views[0].positions.a.x=10;
  const backup=trackFileContents(changed);
  assert.equal(original(changed),false);
  assert.equal(original(structuredClone(source)),true);
  assert.equal(backup(source),false);
  assert.equal(backup(changed),true);
});

test('a prior download or a session refresh must not clear source conflicts or assert a write outcome',()=>{
  const copy=trackProjectCopy('副本.mlproj',{a:1});
  assert.match(projectTransferLabel(copy({a:1},false),true,'changed'),/已请求副本.*原文件已变更/);
  assert.match(projectTransferLabel(copy({a:2},false),true,'missing'),/有改动.*找不到原文件/);
  const uncertain=projectTransferLabel(copy({a:1},false),true,'unknown');
  assert.match(uncertain,/待核对/);
  assert.doesNotMatch(uncertain,/已写回|未写回/);
  assert.equal(projectTransferLabel(undefined,false),'已存本机 · 可从首页继续');
});

test('a resumed file session distinguishes local edits from a confirmed writeback',()=>{
  const workspace={a:1};
  const copy=trackProjectCopy('archive',workspace);
  assert.equal(projectTransferLabel(undefined,'detached'),'已存本机 · 原文件未连接');
  for(const candidate of [copy(workspace,false),copy({a:2},false)]){
    const text=projectTransferLabel(candidate,'detached');
    assert.match(text,/原文件未连接/);
    assert.doesNotMatch(text,/已同步|已写回|未写回/);
  }
  assert.equal(projectTransferLabel(copy(workspace,true),'detached'),'修改待确认');
});
