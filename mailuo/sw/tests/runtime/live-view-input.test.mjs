import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveInputCoordinator} from '../../apps/web-react/src/live-input-coordinator.ts';
import {prepareViewInput,recoverViewInput,withViewInputGroup} from '../../apps/web-react/src/live-view-input.ts';

const layer={session:'project-a',kind:'layer',path:['view-1','layer-1']};
const style={session:'project-a',kind:'style',path:['view-1','node','node-1','fill']};
const pin={session:'project-a',kind:'context-pin',path:['view-1','context-1','node-1','x']};
const unexpected=async()=>assert.fail('A new group has no preceding write to cancel');

test('one-shot styles keep the in-flight receipt but release the group after acknowledgement',async()=>{
  const inputs=new LiveInputCoordinator();
  for(let i=0;i<100;i++){
    const receipt=withViewInputGroup(inputs,undefined,id=>inputs.accept(style,id,'colour-'+i));
    const plan=await prepareViewInput(inputs,receipt,false,unexpected);
    assert.equal(plan.historyId,receipt.groupId);
    inputs.markCommitted(receipt.groupId,true);
    inputs.settle(receipt,'applied');
    assert.equal(inputs.group(receipt.groupId),undefined);
  }
});

test('focus survives a settled edit, but blur only retains pending work',async()=>{
  const inputs=new LiveInputCoordinator();
  for(const target of [layer,style,pin]){
    const submit=value=>withViewInputGroup(inputs,'focus',id=>inputs.accept(target,id,value));
    const first=submit('1');
    inputs.markCommitted(first.groupId,true);
    inputs.settle(first,'applied');
    const last=submit('0');
    inputs.close('focus');
    const plan=await prepareViewInput(inputs,last,true,async id=>id==='focus');
    assert.deepEqual(plan,{historyId:'focus',committed:true,cancel:true});
    inputs.settle(last,'applied');
    assert.equal(inputs.group('focus'),undefined);
  }
});

test('a rebased layer edit never cancels unrelated history, and recovery preserves newer input',async()=>{
  const inputs=new LiveInputCoordinator();
  const first=inputs.accept(layer,'focus','new name');
  inputs.markCommitted('focus',true);
  inputs.settle(first,'applied');
  const edit=inputs.accept(layer,'focus','old name');
  const plan=await prepareViewInput(inputs,edit,true,async()=>false);
  assert.notEqual(plan.historyId,'focus');
  assert.equal(plan.committed,false);
  assert.equal(plan.cancel,false);
  const next=inputs.accept(layer,'focus','latest name');
  inputs.close('focus');
  inputs.settle(edit,'unknown');
  recoverViewInput(inputs,{historyId:plan.historyId,input:edit},{outcome:'committed',focusContinues:true});
  assert.equal(inputs.latest(layer),next);
  const continued=await prepareViewInput(inputs,next,false,async id=>id===plan.historyId);
  assert.equal(continued.committed,true);
  assert.equal(continued.historyId,plan.historyId);
  inputs.settle(next,'applied');
  assert.equal(inputs.group('focus'),undefined);
});

test('an unknown discrete edit after blur remains recoverable until retry or discard',async()=>{
  for(const target of [layer,style,pin]){
    const inputs=new LiveInputCoordinator();
    const receipt=withViewInputGroup(inputs,undefined,id=>inputs.accept(target,id,'intent'));
    const {groupId}=receipt;
    let calls=0;
    const execution=inputs.schedule(receipt,async()=>{
      const plan=await prepareViewInput(inputs,receipt,false,unexpected);
      if(++calls===1){
        inputs.settle(receipt,'unknown');
        throw Object.assign(Error('unknown'),{name:'ProjectEditOutcomeError'});
      }
      assert.notEqual(plan.historyId,groupId);
      inputs.settle(receipt,'applied');
    });
    await assert.rejects(execution,/unknown/);
    assert.equal(inputs.uncertain(target.session),receipt);
    recoverViewInput(inputs,{historyId:groupId,input:receipt},{outcome:'not-committed',focusContinues:false});
    assert.equal(inputs.latest(target),receipt);
    inputs.resume(target.session,receipt,'not-committed');
    await inputs.idle();
    assert.equal(calls,2);
    assert.equal(inputs.group(groupId),undefined);
    const invalid=withViewInputGroup(inputs,undefined,id=>inputs.accept(target,id,'invalid'));
    inputs.settle(invalid,'failed');
    assert.ok(inputs.group(invalid.groupId));
    inputs.discardReceipt(invalid);
    assert.equal(inputs.group(invalid.groupId),undefined);
  }
});
