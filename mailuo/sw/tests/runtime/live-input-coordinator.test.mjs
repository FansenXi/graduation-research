import test from 'node:test';
import assert from 'node:assert/strict';
import {EntityInputChannel,LiveInputCoordinator,LiveInputValidationError,mergeLiveInput} from '../../apps/web-react/src/live-input-coordinator.ts';

const target=(session,kind,...path)=>({session,kind,path});
test('late publication cannot remove a later accepted value, including the original value',()=>{
  const inputs=new LiveInputCoordinator(),field=target('project-a','relation','view-a','relation-a','name');
  const a=inputs.accept(field,'focus-1','A');
  assert.equal(inputs.captureBaseline(a,'O'),'O');
  const o=inputs.accept(field,'focus-1','O');
  assert.equal(inputs.settle(a,'unknown'),false);
  assert.equal(inputs.latest(field).value,'O');
  assert.equal(inputs.captureBaseline(o,'A'),'O');
  assert.equal(inputs.settle(o,'failed'),true);
  assert.equal(inputs.state(field),'failed');
  assert.equal(inputs.pending('project-a').length,1);
  assert.equal(inputs.settle(o,'applied'),true);
  assert.equal(inputs.pending('project-a').length,0);
});
test('input and focus ownership distinguish projects, concrete displays and axes',()=>{
  const inputs=new LiveInputCoordinator(),x=target('project-a','batch-position','view-1','display-1','display-2','x');
  const y=target('project-a','batch-position','view-1','display-1','display-2','y');
  const other=target('project-b','batch-position','view-1','display-1','display-2','x');
  const a=inputs.accept(x,'x-focus','25');inputs.accept(y,'y-focus','7');inputs.accept(other,'other-focus','9');
  assert.throws(()=>inputs.accept(y,'x-focus','8'),/焦点/);
  inputs.close('x-focus');assert.throws(()=>inputs.accept(x,'x-focus','0'),/焦点/);
  assert.equal(inputs.settle(a,'unknown'),true);
  assert.equal(inputs.pending('project-a').length,2);
  assert.equal(inputs.pending('project-b').length,1);
  inputs.discard(x);assert.equal(inputs.latest(y).value,'7');
});
test('composition and stable section identity remain distinct',()=>{
  const inputs=new LiveInputCoordinator(),a=target('session','context','ctx','section-a','label'),b=target('session','context','ctx','section-b','label');
  const composing=inputs.accept(a,'focus-a','中',true);assert.equal(inputs.state(a),'composing');
  const complete=inputs.accept(a,'focus-a','中文');inputs.accept(b,'focus-b','乙');
  assert.equal(inputs.settle(composing,'applied'),false);
  assert.equal(inputs.latest(a).value,'中文');assert.equal(inputs.latest(b).value,'乙');
  assert.equal(inputs.settle(complete,'applied'),true);assert.equal(inputs.pending('session').length,1);
});
test('a later focus retains an earlier unprocessed input in acceptance order',async()=>{
  const inputs=new LiveInputCoordinator(),field=target('session','context','ctx','section-a','label');
  const first=inputs.accept(field,'focus-one','O');inputs.close('focus-one');await assert.rejects(inputs.schedule(first,async()=>{throw Error('conflict');}),/conflict/);inputs.settle(first,'failed');
  const second=inputs.accept(field,'focus-two','B');
  assert.deepEqual(inputs.pending('session').map(item=>item.value),['O','B']);
  assert.equal(inputs.retry(first),true);assert.equal(inputs.settle(first,'applied'),false);
  assert.deepEqual(inputs.pending('session').map(item=>item.value),['B']);
  assert.equal(inputs.latest(field).sequence,second.sequence);
});
test('returning to the original value in a new focus does not discard the earlier focus',async()=>{
  const inputs=new LiveInputCoordinator(),field=target('session','record','a','name'),events=[];
  const source=inputs.accept(target('session','source','s','title'),'source-focus','A');let release;
  const gate=new Promise(resolve=>{release=resolve;});const first=inputs.schedule(source,async()=>{await gate;const error=Error('unknown');error.name='ProjectEditOutcomeError';throw error;});
  const x=inputs.accept(field,'first-focus','X');inputs.close('first-focus');const xJob=inputs.schedule(x,async()=>{events.push('X');});
  const o=inputs.accept(field,'second-focus','O');assert.equal(inputs.canDiscardUnpublishedEarlier(o),false);inputs.discardEarlier(o);
  const oJob=inputs.schedule(o,async()=>{events.push('O');});const results=Promise.allSettled([first,xJob,oJob]);release();await results;
  assert.deepEqual(inputs.pending('session').filter(item=>item.target.kind==='record').map(item=>item.value),['X','O']);
  inputs.resume('session',source,'committed');await inputs.idle();assert.deepEqual(events,['X','O']);
});
test('an invalid earlier input is not used as the baseline of a later focus',async()=>{
  const inputs=new LiveInputCoordinator(),channel=new EntityInputChannel(inputs,'record'),key=JSON.stringify(['session','a','number']);
  const invalid=channel.accept(key,'first','not a number');await assert.rejects(inputs.schedule(invalid,async()=>{throw new LiveInputValidationError('invalid');}),/invalid/);inputs.settle(invalid,'failed');inputs.close('first');
  const valid=channel.accept(key,'second','12');assert.equal(valid.previous,undefined);await inputs.schedule(valid,async()=>{inputs.settle(valid,'applied');});
});
test('uncertain request pauses later intents and resumes them in reception order',async()=>{
  const inputs=new LiveInputCoordinator(),x=target('session','position','view','a','x'),y=target('session','position','view','b','x'),events=[];
  const a=inputs.accept(x,'focus-a','25');let release;const latch=new Promise(resolve=>{release=resolve;});
  const first=inputs.schedule(a,async()=>{events.push('A');await latch;const error=new Error('uncertain');error.name='ProjectEditOutcomeError';throw error;});
  const o=inputs.accept(x,'focus-a','10'),b=inputs.accept(y,'focus-b','42');
  const second=inputs.schedule(o,async()=>{events.push('O');}),third=inputs.schedule(b,async()=>{events.push('B');});
  const results=Promise.allSettled([first,second,third]);release();await results;
  assert.deepEqual(events,['A']);inputs.resume('session',a,'committed');await inputs.idle();assert.deepEqual(events,['A','O','B']);
});
test('an unpublished request superseded in the same focus is not replayed',async()=>{
  const inputs=new LiveInputCoordinator(),field=target('session','source','s','title'),events=[];
  const a=inputs.accept(field,'focus','A');let release;const latch=new Promise(resolve=>{release=resolve;});
  const first=inputs.schedule(a,async()=>{events.push('A');await latch;const error=new Error('uncertain');error.name='ProjectEditOutcomeError';throw error;});
  const o=inputs.accept(field,'focus','O'),second=inputs.schedule(o,async()=>{events.push('O');});
  const results=Promise.allSettled([first,second]);release();await results;inputs.resume('session',a,'not-committed');await inputs.idle();assert.deepEqual(events,['A','O']);
});
test('a failed field does not block an independent target and can be explicitly discarded',async()=>{
  const inputs=new LiveInputCoordinator(),a=target('session','record','a','name'),b=target('session','record','b','name'),events=[];
  const invalid=inputs.accept(a,'a-one','bad');await assert.rejects(inputs.schedule(invalid,async()=>{throw Error('invalid');}),/invalid/);inputs.settle(invalid,'failed');inputs.close('a-one');
  const independent=inputs.accept(b,'b-one','B');await inputs.schedule(independent,async()=>{events.push('B');});
  const later=inputs.accept(a,'a-two','C');await assert.rejects(inputs.schedule(later,async()=>{events.push('C');}),/较早/);
  assert.deepEqual(events,['B']);inputs.discardReceipt(invalid);await inputs.idle();assert.deepEqual(events,['B','C']);
});
test('a field-scoped input keeps unrelated changes and rejects a real conflict',()=>{
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b),base={sections:[{id:'one',label:'O'},{id:'two',label:'P'}],note:'old'};
  const desired={sections:[{id:'one',label:'A'},{id:'two',label:'P'}],note:'old'};
  const current={sections:[{id:'one',label:'O'},{id:'two',label:'Q'}],note:'other'};
  assert.deepEqual(mergeLiveInput(base,desired,current,equal),{sections:[{id:'one',label:'A'},{id:'two',label:'Q'}],note:'other'});
  const conflict={...current,sections:[{id:'one',label:'C'},{id:'two',label:'Q'}]};
  assert.throws(()=>mergeLiveInput(base,desired,conflict,equal),/字段已被修改/);
  assert.deepEqual(mergeLiveInput(base,desired,{...current,sections:desired.sections},equal),{sections:desired.sections,note:'other'});
});
