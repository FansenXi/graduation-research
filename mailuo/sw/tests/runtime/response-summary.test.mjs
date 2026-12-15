import test from 'node:test';
import assert from 'node:assert/strict';
import {readSamples,responseStats,timingFile} from '../browser/authoring/response-summary.mjs';

test('feedback, result and rounded presentation are separate, including missing and ambiguous events',()=>{
  const file=timingFile(['steps.json','event-timing.json','edge-response.json']);
  assert.equal(file,'edge-response.json');
  const input=[{eventMarker:'a',feedback:{ms:50},resultMs:52},{eventMarker:'b',feedback:{ms:10},resultMs:47},
    {eventMarker:'c',feedback:{ms:51},resultMs:null},{eventMarker:'d',feedback:{ms:11},resultMs:83}];
  const samples=readSamples('fields',file,input,{samples:[
    {id:'b',status:'observed',eventMs:40,eventBand:'within',interactionMs:80,interactionBand:'over'},
    {id:'c',status:'ambiguous'},{id:'a',status:'observed',eventMs:48,eventBand:'boundary'},
  ]});
  assert.equal(samples[0].eventMs,48);
  assert.equal(samples[3].observed,'missing');
  const result=responseStats(samples),main=result.groups.main;
  assert.deepEqual(result.journeys.fields,main);
  assert.equal(main.linked,3);
  assert.deepEqual(main.feedbackMs,{measured:4,missing:0,within50:3,median:30.5,p95:51,max:51});
  assert.deepEqual(main.readyMs,{measured:3,missing:1,within50:1,median:52,p95:83,max:83});
  assert.deepEqual(main.trigger,{within:1,boundary:1,over:0,unknown:2});
  assert.deepEqual(main.interaction,{within:0,boundary:0,over:1,unknown:3});
});

test('hold, create and release use the matching clocks and never share denominators',()=>{
  const rows=[
    ...readSamples('typing','field.json',{inputs:[{frameMs:8}]}),
    ...readSamples('creation','timings.json',{samples:[{eventToFeedbackMs:10,settledMs:48,dispatchMs:5}]}),
    ...readSamples('motion','drag.json',[{trace:{release:{eventMarker:'up'}},metrics:{firstMotionMs:16,releaseToTargetMs:21}}],
      {samples:[{id:'up',status:'observed',eventBand:'over',eventMs:72}]}),
  ];
  const {held,create,drag}=responseStats(rows).groups;
  assert.equal(held.readyMs.measured,0);
  assert.equal(held.readyMs.median,null);
  assert.equal(create.readyMs.median,53);
  assert.equal(create.readyMs.within50,0);
  assert.equal(drag.readyMs.median,21);
  assert.equal(drag.trigger.over,1);
  assert.equal(drag.feedbackMs.median,16);
});

test('identifiers cannot be matched twice even when the first event was unreported',()=>{
  const row={feedbackMs:8,completeMs:12,eventMarker:'same'};
  assert.throws(()=>readSamples('x','activity-timings.json',[row,row]),/Reused/);
  assert.throws(()=>readSamples('x','activity-timings.json',[row],{samples:[{id:'same'},{id:'same'}]}),/duplicate/);
});
