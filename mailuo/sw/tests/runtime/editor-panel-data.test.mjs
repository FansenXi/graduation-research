import test from 'node:test';
import assert from 'node:assert/strict';
import {createPanelReader,readPanelData,displayLabels} from '../../apps/web-react/src/editor-panel-data.ts';
import {LiveInputCoordinator} from '../../apps/web-react/src/live-input-coordinator.ts';

test('panel lookups detach once per published editor and read the new one when an earlier queued field runs',()=>{
  let snapshots=0,registries=0;
  function editor(name){
    const records=new Map([['a',{id:'a',fields:{name}}]]);
    const types={recordTypes:[{id:'person',label:name}],relationTypes:[{id:'relation',label:name}]};
    return {
      get snapshot(){snapshots++;return {records:structuredClone(records)};},
      get schema(){registries++;return {toJSON:()=>structuredClone(types)};},
    };
  }
  const old=editor('原值'),before=readPanelData(old);
  for(let i=0;i<50;i++){
    const data=readPanelData(old,before);
    assert.equal(data.snapshot.records.get('a').fields.name,'原值');
    assert.equal(data.relationTypes.get('relation').label,'原值');
  }
  assert.deepEqual([snapshots,registries],[1,1]);
  const next=readPanelData(editor('修改'),before);
  assert.deepEqual([snapshots,registries],[2,2]);
  assert.equal(next.snapshot.records.get('a').fields.name,'修改');
  assert.equal(next.recordTypes.get('person').label,'修改');
  assert.equal(before.snapshot.records.get('a').fields.name,'原值');
  const detached=old.snapshot;
  detached.records.clear();
  assert.equal(before.snapshot.records.size,1);
});

test('a queued input and the intervening render detach each published editor only once per window',()=>{
  let graphs=0,schemas=0;
  const make=value=>({
    get snapshot(){graphs++;return {records:new Map([['item',{value}]])};},
    get schema(){schemas++;return {toJSON:()=>({recordTypes:[],relationTypes:[]})};},
  });
  const read=createPanelReader(),other=createPanelReader();
  const old=make('旧'),next=make('新');
  const initial=read(old),queued=current=>read(current);
  const beforePaint=queued(next);
  assert.equal(beforePaint.snapshot.records.get('item').value,'新');
  assert.strictEqual(read(next),beforePaint);
  assert.strictEqual(read(old),initial);
  assert.strictEqual(queued(next),beforePaint);
  assert.deepEqual([graphs,schemas],[2,2]);
  const independent=other(next);
  independent.snapshot.records.clear();
  assert.equal(read(next).snapshot.records.get('item').value,'新');
  assert.deepEqual([graphs,schemas],[3,3]);
});

test('each occurrence is named once, numbering same-label displays in their original layer order',()=>{
  const displays=[['1','upper','a'],['2','lower','a'],['3','upper','b'],['4','upper','c'],['5','upper','a']]
    .map(([id,layerId,entityId])=>({id,layerId,entityId}));
  let calls=0;
  const names=displayLabels(displays,id=>{calls++;return id==='c'?'哈雷':'牛顿';});
  assert.equal(calls,displays.length);
  assert.deepEqual(displays.map(d=>names.get(d.id)),['牛顿 · 同名第 1 个','牛顿','牛顿 · 同名第 2 个','哈雷','牛顿 · 同名第 3 个']);
});

test('background writes stay pending without pushing down the editor, failures and blocked successors need attention',async()=>{
  const inputs=new LiveInputCoordinator(),wait=Promise.withResolvers();
  const target={session:'s',kind:'record',path:['r','name']};
  const first=inputs.accept(target,'first','甲');
  let attempts=0;
  const written=inputs.schedule(first,async()=>{
    await wait.promise;
    if(!attempts++)throw Error('rejected');
    inputs.settle(first,'applied');
  },()=>inputs.settle(first,'failed'));
  inputs.close(first.groupId);
  const later=inputs.accept(target,'second','乙');
  const next=inputs.schedule(later,async()=>{inputs.settle(later,'applied');});
  assert.deepEqual(inputs.pending('s'),[first,later]);
  assert.ok(inputs.advancing(first)&&inputs.advancing(later));
  wait.resolve();
  assert.deepEqual((await Promise.allSettled([written,next])).map(p=>p.status),['rejected','rejected']);
  assert.equal(inputs.advancing(first),false);
  assert.equal(inputs.advancing(later),false);
  assert.ok(inputs.retryScheduled(first));
  await inputs.idle();
  assert.deepEqual(inputs.pending('s'),[]);
});

test('an unresolved service response keeps every suspended receipt available, including other targets',async()=>{
  const inputs=new LiveInputCoordinator();
  const first=inputs.accept({session:'s',kind:'relation',path:['r','alias']},'a','师生');
  const written=inputs.schedule(first,async()=>{throw Object.assign(Error('unknown'),{name:'ProjectEditOutcomeError'});});
  const second=inputs.accept({session:'s',kind:'source',path:['s','title']},'b','资料');
  const next=inputs.schedule(second,async()=>{inputs.settle(second,'applied');});
  await Promise.allSettled([written,next]);
  assert.deepEqual(inputs.pending('s').filter(x=>!inputs.advancing(x)),[first,second]);
  inputs.settle(first,'applied');
  inputs.resume('s',first,'committed');
  await inputs.idle();
  assert.deepEqual(inputs.pending('s'),[]);
});

test('active composition keeps a stable panel, interrupted composition can be recovered without losing its original value',()=>{
  const inputs=new LiveInputCoordinator(),target={session:'s',kind:'record',path:['r','name']};
  const first=inputs.accept(target,'focus','n',true);
  const initial={name:'原文'};
  inputs.rememberBaseline(first,initial);
  initial.name='later';
  assert.equal(inputs.advancing(first,true),true);
  assert.equal(inputs.advancing(first,false),false);
  const next=inputs.accept(target,'focus','牛',true);
  inputs.rememberBaseline(next,initial);
  const baseline=inputs.captureBaseline(next,initial);
  assert.deepEqual(baseline,{name:'原文'});
  baseline.name='changed';
  assert.deepEqual(inputs.captureBaseline(next,initial),{name:'原文'});
  inputs.close('focus');
  assert.equal(inputs.advancing(next,true),false);
  assert.deepEqual(inputs.pending('s'),[next]);
});
