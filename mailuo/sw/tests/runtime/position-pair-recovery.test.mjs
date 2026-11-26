import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveInputCoordinator,PositionInputChannel} from '../../apps/web-react/src/live-input-coordinator.ts';

const key=(session='session',view='view',record='record',display='display')=>JSON.stringify([session,view,record,display]);
const incomplete=(channel,id,axis,group,value)=>{const receipt=channel.accept(id,axis,group,value);channel.settleIncomplete(receipt);return receipt;};

for(const firstAxis of ['x','y'])test(`published pair settles only its earlier incomplete ${firstAxis} input`,()=>{
  const inputs=new LiveInputCoordinator(),channel=new PositionInputChannel(inputs),id=key(),other=firstAxis==='x'?'y':'x';
  const first=incomplete(channel,id,firstAxis,'first',firstAxis==='x'?{x:'35',y:''}:{x:'',y:'0'});
  assert.equal(channel.has(id),true);channel.close('first');
  const complete=channel.accept(id,other,'second',{x:'35',y:'0'});channel.preparePublish(complete);
  assert.equal(channel.confirmIncluded(complete,{x:35,y:0}),true);channel.settle(complete,'applied');
  assert.equal(channel.has(id),false);assert.deepEqual(inputs.pending('session'),[]);assert.notEqual(first.sequence,complete.sequence);
});

test('incomplete input and a failed or unconfirmed publication remain pending',()=>{
  for(const failure of ['failed','unknown']){
    const inputs=new LiveInputCoordinator(),channel=new PositionInputChannel(inputs),id=key();
    incomplete(channel,id,'y','first',{x:'',y:'0'});const next=channel.accept(id,'x','second',{x:'35',y:'0'});channel.preparePublish(next);channel.settle(next,failure);
    assert.equal(channel.getAxis(id,'y'),'0');assert.equal(channel.getAxis(id,'x'),'35');assert.equal(inputs.pending('session').length,2);
  }
});

test('acknowledgement cannot clear a newer value, another target, or a mismatched value',()=>{
  const inputs=new LiveInputCoordinator(),channel=new PositionInputChannel(inputs),id=key(),other=key('session','view','record','other'),otherSession=key('other');
  incomplete(channel,id,'y','first',{x:'',y:'0'});incomplete(channel,other,'y','other-display',{x:'',y:'0'});incomplete(channel,otherSession,'y','other-session',{x:'',y:'0'});
  const committing=channel.accept(id,'x','second',{x:'35',y:'0'});channel.preparePublish(committing);
  const later=incomplete(channel,id,'y','later',{x:'',y:'7'});assert.equal(channel.confirmIncluded(committing,{x:35,y:0}),false);
  channel.settle(committing,'applied');assert.equal(channel.receipt(id,'y').sequence,later.sequence);assert.equal(channel.getAxis(other,'y'),'0');assert.equal(channel.getAxis(otherSession,'y'),'0');
  const complete=channel.accept(id,'x','third',{x:'35',y:'7'});channel.preparePublish(complete);assert.equal(channel.confirmIncluded(complete,{x:35,y:0}),false);assert.equal(channel.getAxis(id,'y'),'7');
  assert.equal(channel.confirmIncluded(complete,{x:36,y:7}),false);assert.equal(channel.getAxis(id,'y'),'7');
});

test('ordinary failed inputs and retried publications are not mistaken for an incomplete pair',()=>{
  const inputs=new LiveInputCoordinator(),channel=new PositionInputChannel(inputs),id=key();
  const failed=channel.accept(id,'y','old',{x:'1',y:'0'});channel.settle(failed,'failed');const complete=channel.accept(id,'x','new',{x:'35',y:'0'});channel.preparePublish(complete);
  assert.equal(channel.confirmIncluded(complete,{x:35,y:0}),false);assert.equal(channel.getAxis(id,'y'),'0');
  const other=key('session','view','record','retried'),pending=incomplete(channel,other,'y','old2',{x:'',y:'0'});channel.preparePublish(pending);channel.settle(pending,'unknown');const next=channel.accept(other,'x','new2',{x:'35',y:'0'});channel.preparePublish(next);
  assert.equal(channel.confirmIncluded(next,{x:35,y:0}),false);assert.equal(channel.getAxis(other,'y'),'0');
});

test('a complete pair uses the earlier incomplete axis only against its actual baseline',()=>{
  const inputs=new LiveInputCoordinator(),channel=new PositionInputChannel(inputs),id=key();
  const first=channel.accept(id,'y','first',{x:'',y:'5'});channel.captureBaseline(first,'0');channel.settleIncomplete(first);
  const complete=channel.accept(id,'x','second',{x:'35',y:'5'});channel.captureBaseline(complete,'35');
  assert.deepEqual(channel.includedIncomplete(complete,{x:35,y:0}),{axis:'y',value:5});
  assert.deepEqual(channel.includedIncomplete(complete,{x:35,y:5}),{axis:'y',value:5});
  assert.throws(()=>channel.includedIncomplete(complete,{x:35,y:9}),/坐标目标已被修改/);
  assert.equal(channel.getAxis(id,'y'),'5');
  const later=channel.accept(id,'y','later',{x:'',y:'7'});channel.captureBaseline(later,'0');channel.settleIncomplete(later);
  assert.equal(channel.includedIncomplete(complete,{x:35,y:0}),undefined);
  assert.equal(channel.getAxis(id,'y'),'7');
});
