import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {installInteractionTiming,interactionReport} from '../browser/authoring/interaction-timing.mjs';

const mark=(id,name='pointerdown',startTime=100)=>({id,name,startTime});
const entry=(name,duration,interactionId=7,startTime=100)=>({
  name,startTime,duration,interactionId,processingStart:startTime+1.25,processingEnd:startTime+4,
});
const batch=(origin,markers,entries)=>({origin,markers,entries,supported:true});

test('browser observer drains once without capturing targets or text and preserves grouped keyup',()=>{
  const pending=[entry('pointerenter',64,0),entry('input',32,0),{...entry('keyup',64),target:{text:'private'}}];
  class Observer{
    static supportedEntryTypes=['event'];
    observe(options){assert.equal(options.durationThreshold,16);}
    takeRecords(){return pending.splice(0);}
  }
  const context={PerformanceObserver:Observer,performance:{timeOrigin:1234}};
  runInNewContext('('+installInteractionTiming+')()',context);
  const clock=context.__journeyTiming;
  assert.equal(clock.mark({isTrusted:false}),undefined);
  const id=clock.mark({isTrusted:true,type:'input',timeStamp:100,target:{value:'private'}});
  const result=JSON.parse(JSON.stringify(clock.drain()));
  assert.deepEqual(result,batch(1234,[mark(id,'input')],[entry('input',32,0),entry('keyup',64)]));
  assert.deepEqual(JSON.parse(JSON.stringify(clock.drain())),batch(1234,[],[]));
});

test('link a trusted trigger across steps and keep the longest member of its interaction separate',()=>{
  const {samples}=interactionReport([
    batch(1000,[mark('a')],[entry('pointerdown',40),entry('pointerup',24)]),
    batch(1000,[],[entry('click',88,7,135),entry('keydown',120,37)]),
    batch(2000,[mark('b')],[entry('pointerdown',48),entry('click',56)]),
  ]);
  assert.deepEqual(samples,[{
    ...mark('a'),status:'observed',inputDelayMs:1.25,processingMs:2.75,
    eventMs:40,eventBand:'within',interactionId:7,interactionMs:88,interactionBand:'over',
  },{
    ...mark('b'),status:'observed',inputDelayMs:1.25,processingMs:2.75,
    eventMs:48,eventBand:'boundary',interactionId:7,interactionMs:56,interactionBand:'over',
  }]);
});

test('do not count absent, unsupported or ambiguous observations as fast',()=>{
  const {samples}=interactionReport([
    batch(1000,[mark('a'),mark('b','click'),mark('c','input')],[
      entry('pointerdown',16,7,100.1),entry('click',48),entry('click',80,12),entry('input',56,0),
    ]),
    {...batch(2000,[mark('d')],[]),supported:false},
  ]);
  assert.deepEqual(samples.map(s=>s.status),['unreported','ambiguous','observed','unsupported']);
  const [absent,ambiguous,ungrouped,unsupported]=samples;
  for(const s of [absent,ambiguous,unsupported])assert.ok(!('eventBand' in s)&&!('interactionBand'in s));
  assert.equal(ungrouped.eventBand,'over');
  assert.equal(ungrouped.interactionMs,null);
  assert.equal(ungrouped.interactionBand,null);
});
