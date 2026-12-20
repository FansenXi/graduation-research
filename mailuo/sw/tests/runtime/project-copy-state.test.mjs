import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trackFileChanges,trackFileContents,trackProjectCopy,projectTransferLabel,projectSaveAction} from '../../apps/web-react/src/project-copy-state.ts';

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

test('only boolean changes to authored layer visibility may use the narrower writeback warning',()=>{
  const source={
    records:[{id:'a',note:'原有笔记'}],
    views:['v1','v2'].map(id=>({id,authoredDisplay:{
      layers:[{id:'opening',visible:true},{id:'later',visible:false,extra:{visible:true}}],
      relationDisplays:[{id:'r',mailuoVisibleSemanticIds:['first']}],
    }})),
  };
  const changes=trackFileChanges(source),matches=trackFileContents(source);
  const switched=structuredClone(source);
  switched.views[0].authoredDisplay.layers[0].visible=false;
  switched.views[1].authoredDisplay.layers[1].visible=true;
  assert.equal(changes(switched),'visibility');
  assert.equal(matches(switched),false);
  assert.equal(changes(structuredClone(source)),'same');
  for(const edit of [
    w=>w.records[0].note='已改笔记',
    w=>w.views.reverse(),
    w=>w.views.pop(),
    w=>w.views[1].authoredDisplay.layers.reverse(),
    w=>delete w.views[1].authoredDisplay.layers[0].visible,
    w=>w.views[1].authoredDisplay.layers[0].visible=1,
    w=>w.views[1].authoredDisplay.layers[1].extra.visible=false,
    w=>w.views[1].authoredDisplay.layers[1].name='改名',
    w=>w.views[0].authoredDisplay.relationDisplays[0].mailuoVisibleSemanticIds.push('second'),
    w=>w.views[0].positions={a:{x:1,y:2}},
    w=>w.unknown={views:switched.views},
  ]){
    const next=structuredClone(switched);
    edit(next);
    assert.equal(changes(next),'other',String(edit));
    assert.equal(matches(next),false,String(edit));
  }
  assert.equal(changes(switched),'visibility');
  assert.equal(changes(source),'same');
});

test('file and download compare their own baselines and never hide a conflict, draft or rename',()=>{
  const original={views:[{authoredDisplay:{layers:[{id:'a',visible:true}]}}]};
  const current={views:[{authoredDisplay:{layers:[{id:'a',visible:false}]}}]};
  const copy=trackProjectCopy('副本',original);
  const change=copy(current,false);
  assert.deepEqual(change,{name:'副本',status:'changed',visibilityOnly:true});
  assert.equal(projectTransferLabel(undefined,true,undefined,true,true),'已存本机 · 仅图层显隐未写回');
  assert.match(projectTransferLabel(change,false),/仅图层显隐与副本不同/);
  assert.equal(copy(current,true).status,'pending');
  assert.deepEqual(copy(current,false,true),{name:'副本',status:'changed'});
  assert.equal(copy(original,false,true).status,'changed');
  assert.equal(projectTransferLabel(copy(current,true),true,undefined,true,true),'修改待确认');
  assert.match(projectTransferLabel(change,true,'changed',true,true),/原文件已变更/);
  assert.doesNotMatch(projectTransferLabel(change,true,'unknown',true,true),/仅图层/);
  const fresh=trackProjectCopy('新副本',current);
  assert.match(projectTransferLabel(fresh(current,false),true,undefined,true,true),/已请求副本 · 仅图层显隐未写回/);
  assert.equal(copy(original,false).status,'current');
  assert.equal(fresh(original,false).visibilityOnly,true);
});


test('save target and status use the same file capability and preserve unresolved conditions',()=>{
  assert.equal(projectSaveAction({canSave:true}),'write');
  assert.equal(projectSaveAction({canSave:false}),'download');
  assert.equal(projectSaveAction(undefined),'download');
  assert.equal(projectTransferLabel(undefined,true,undefined,false,false,false),'已存本机 · 与原文件内容相同 · 可下载副本');
  assert.equal(projectTransferLabel(undefined,true,undefined,true,true,false),'已存本机 · 仅图层显隐与原文件不同 · 可下载副本');
  assert.equal(projectTransferLabel(undefined,true,undefined,false,false,true),'已存本机 · 与原文件内容相同');
  assert.match(projectTransferLabel(undefined,true,undefined,true,false,true),/原文件未写回/);
  assert.match(projectTransferLabel(undefined,'detached',undefined,true,false,false),/原文件未连接 · 可下载副本/);
  for(const issue of ['changed','missing','unknown']){
    const label=projectTransferLabel(undefined,true,issue,true,false,false);
    assert.match(label,/可下载副本/);
    assert.doesNotMatch(label,/已写回|内容相同/);
  }
  const copy=trackProjectCopy('副本', {a:1});
  assert.match(projectTransferLabel(copy({a:1},false),true,undefined,false,false,false),/已请求副本/);
  assert.equal(projectTransferLabel(copy({a:1},true),true,undefined,false,false,false),'修改待确认');
});
