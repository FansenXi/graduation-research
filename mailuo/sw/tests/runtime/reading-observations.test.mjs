import test from 'node:test';
import assert from 'node:assert/strict';
import {observationSources,compareNeighbors,neighbors,observedRecords,recordedDate,timeline} from '../../apps/web-react/src/reading-observations.ts';

function fixture(){
  const people=['author','editor','printer','unplaced'];
  const works=['edition','proposal','letter'];
  const records=new Map([...people,...works].map(id=>[id,{id,fields:{}}]));
  const config={nodeDisplays:[
    ...people.slice(0,3).map(id=>({id:'p-'+id,entityId:id,layerId:'people'})),
    ...works.map(id=>({id:'w-'+id,entityId:id,layerId:'works'})),
    {id:'w-author',entityId:'author',layerId:'works'},
  ]};
  const relations=new Map([
    ['edition',{id:'edition',typeId:'publication',fields:{},roles:{author:['author'],editor:['editor'],edition:['edition']}}],
    ['print',{id:'print',roles:{from:['editor'],to:['printer','unplaced']},fields:{}}],
    ['order',{id:'order',roles:{sender:['author'],target:['proposal']},fields:{}}],
    ['letters',{id:'letters',roles:{from:['author'],to:['editor']},fields:{},mailuoSemantics:{items:[
      {id:'sent',relationTypeId:'sent',roles:{sender:['author'],letter:['letter']},fields:{},sourceIds:['original']},
      {id:'checked',relationTypeId:'read',roles:{reader:['editor'],letter:['letter']},fields:{},sourceIds:['annotations']},
    ]}}],
  ]);
  return {snapshot:{records,relations},config};
}

test('Different displays of a single author are retained as precise choices, never counted twice',()=>{
  const {config,snapshot}=fixture();
  const records=observedRecords(snapshot,config);
  assert.equal(records.size,6);
  assert.deepEqual(records.get('author').displays.map(d=>d.id),['p-author','w-author']);
  assert.deepEqual(observedRecords(snapshot,config,'works').get('author').displays.map(d=>d.id),['w-author']);
  assert.equal(records.has('unplaced'),false);
  assert.equal(config.transitions,undefined);
});

test('A joint publication is direct evidence. Separate assertions about one letter give a common neighbor only',()=>{
  const {config,snapshot}=fixture();
  const records=observedRecords(snapshot,config);
  const left=neighbors(snapshot,records,'author'),right=neighbors(snapshot,records,'editor');
  const comparison=compareNeighbors(left,right,'author','editor');
  assert.deepEqual(comparison.direct.map(l=>l.relationId),['edition']);
  assert.deepEqual(comparison.direct[0].assertion.roles,{author:['author'],editor:['editor'],edition:['edition']});
  assert.deepEqual(comparison.common,['edition','letter']);
  assert.deepEqual(comparison.onlyLeft,['proposal']);
  assert.deepEqual(comparison.onlyRight,['printer']);
  assert.deepEqual(left.get('letter')[0].assertion.sourceIds,['original']);
  assert.deepEqual(right.get('letter')[0].assertion.sourceIds,['annotations']);
});

test('A dated letter, a range and an approximation keep their text. Uncertain and absent dates stay distinct',()=>{
  const rows=['1686-10-18','1686/7-02-13',undefined,'约 1692','1686-05-22','18 世纪初',{start:'1695',end:'1696'}]
    .map((date,id)=>({record:{id,fields:{when:date,name:'1685 年的信'}},displays:[]}));
  const result=timeline(rows,'when');
  assert.deepEqual(result.dated.map(r=>r.date.label),['1686-05-22','1686-10-18','约 1692','1695 – 1696']);
  assert.deepEqual(result.unsorted.map(r=>r.date.label),['1686/7-02-13','18 世纪初']);
  assert.deepEqual(result.unknown.map(r=>r.record.id),[2]);
  assert.deepEqual(recordedDate({end:'1700'}),{label:'截至 1700',order:undefined});
  assert.deepEqual(recordedDate('1642/3–1727'),{label:'1642/3–1727',order:undefined});
  assert.equal(timeline(rows,'absent').unknown.length,rows.length);
});

test('Shared historical sources do not become individual semantic evidence',()=>{
  const refs=observationSources([{claims:[{evidence:{relationIds:['r'],sourceIds:['context']}}]}],[
    {target:{kind:'relation',id:'r'},locator:{sourceId:'archive'}},
    {target:{kind:'relation',id:'r',semanticId:'writing'},locator:{sourceId:'letter'}},
    {target:{kind:'record',id:'r'},locator:{sourceId:'portrait'}},
  ]);
  assert.deepEqual(refs('relation','r'),['context','archive']);
  assert.deepEqual(refs('relation','r','writing'),['letter']);
  assert.deepEqual(refs('relation','r','editing'),[]);
  assert.deepEqual(refs('record','r'),['portrait']);
});
