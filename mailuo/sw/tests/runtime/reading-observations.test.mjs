import test from 'node:test';
import assert from 'node:assert/strict';
import {comparisonLocations,observationSources,comparisonChoices,compareNeighbors,neighbors,observedRecords,recordedDate,timeline} from '../../apps/web-react/src/reading-observations.ts';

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

test('Expanded evidence shows explanations before one bibliography, preserving each attribution and shared scope',async()=>{
  const {build}=await import('esbuild');
  const {createRequire}=await import('node:module');
  const {fileURLToPath}=await import('node:url');
  const src=new URL('../../apps/web-react/src/ReadingObservations.tsx',import.meta.url);
  const require=createRequire(src),module={exports:{}};
  const bundle=await build({entryPoints:[fileURLToPath(src)],bundle:true,platform:'node',jsx:'automatic',
    format:'cjs',packages:'external',write:false,loader:{'.css':'empty'},logLevel:'silent'});
  new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,require);
  const anchor={id:'a',fields:{}},book={id:'b',fields:{sources:['exhibit','edition']},
    mailuoFieldSources:{format:'mailuo-field-sources',version:1,fields:[{fieldId:'description',sourceIds:['edition']}]}};
  const fields=[{id:'sources',dataType:'source-reference-list'},{id:'description',label:'说明'}];
  const roles={from:['a'],to:['b']};
  const relation={id:'r',roles,mailuoSemantics:{items:[
    {id:'first',roles,fields:{name:'载于',description:'记载了预测',sources:['exhibit','edition']},sourceIds:['edition']},
    {id:'second',roles,fields:{name:'对照',description:'再次观测'},sourceIds:['exhibit']},
  ]}};
  const sourceIds=['exhibit','edition','context','observation'];
  const props={
    mode:'time',record:anchor,dateField:'date',recordName:id=>id,sourceName:()=> '同名来源',
    snapshot:{records:new Map([['a',anchor],['b',book]]),relations:new Map([['r',relation]]),
      sources:new Map(sourceIds.map(id=>[id,{url:'https://example.org/'+id}]))},
    config:{layers:[{id:'l'}],nodeDisplays:['a','b'].map(id=>({id,entityId:id,layerId:'l'}))},
    schema:{getRecordType:()=>({fields}),getRelationType:()=>({fields,roles:{}})},
    contexts:[{claims:[{evidence:{relationIds:['r'],sourceIds:['context']}}]}],
    citations:{citations:new Map([['c',{target:{kind:'relation',id:'r',semanticId:'second'},locator:{sourceId:'observation'}}]])},
  };
  const html=require('react-dom/server').renderToStaticMarkup(require('react').createElement(module.exports.ReadingObservations,props));
  assert.match(html,/>本条及直接关联<\/option>/);
  assert.match(html,/<summary>载于 · 对照<\/summary>/);
  assert.match(html,/记载了预测.*再次观测.*同名来源/);
  assert.deepEqual(Array.from(html.matchAll(/href="https:\/\/example.org\/(\w+)"/g),m=>m[1]),sourceIds);
  const plain=html.replace(/<[^>]+>/g,'');
  for(const scope of ['载于[1][2]','整条关系的来源[3]','对照[1][4]','记录[1][2]','说明[2]'])assert.ok(plain.includes(scope),plain);
  const refs=Array.from(html.matchAll(/aria-describedby="([^"]+)"[^>]*>\[(\d+)\]/g));
  assert.equal(refs.length,8);
  for(const [,target,n] of refs){
    assert.ok(html.includes('id="'+target+'" href="https://example.org/'+sourceIds[n-1]+'"'));
  }
});

test('the comparison picker ranks directly linked peers before other layers and searches every record once',()=>{
  const {config,snapshot}=fixture(),records=observedRecords(snapshot,config);
  const links=neighbors(snapshot,records,'edition');
  const choices=query=>comparisonChoices(records,'edition','works',links,id=>id,query,'date');
  const list=choices('');
  assert.deepEqual(list.map(c=>c.id),['author','editor','proposal','letter','printer']);
  assert.equal(list[0].display.id,'w-author');
  assert.deepEqual(list.filter(c=>c.direct).map(c=>c.id),['author','editor']);
  assert.deepEqual(choices('  PRI ').map(c=>c.id),['printer']);
  assert.deepEqual(choices('edition'),[]);
  assert.deepEqual(choices('unplaced'),[]);
});

test('comparison matches a letter by its configured date without repeating dates in titles',()=>{
  const {config,snapshot}=fixture();
  snapshot.records.get('letter').fields={sent:'1686-10-18',date:'1999'};
  snapshot.records.get('author').fields={sent:{start:'1642',end:'1727'}};
  snapshot.records.get('proposal').fields={sent:'1686/7-02-13'};
  const records=observedRecords(snapshot,config);
  const choices=query=>comparisonChoices(records,'edition','works',neighbors(snapshot,records,'edition'),
    id=>id==='proposal'?'1686/7 年的提议':id,query,'sent').map(({id,matchedDate})=>[id,matchedDate]);
  assert.deepEqual(choices('1686-10-18'),[['letter','1686-10-18']]);
  assert.deepEqual(choices('1999'),[]);
  assert.deepEqual(choices('1727'),[['author','1642 – 1727']]);
  assert.deepEqual(choices('1686/7'),[['proposal','']]);
  assert.deepEqual(choices('02-13'),[['proposal','1686/7-02-13']]);
  assert.ok(choices('').every(([,date])=>!date));
});

test('comparison links belong to the drawn pair in one assertion, never a record alias or a hidden third participant',()=>{
  const claims=['one','two'].map(id=>({relationId:'both',assertion:{id}}));
  const plain={relationId:'plain',assertion:{id:'plain'}};
  const branch=(participantId,nodeDisplayId,semanticId)=>({participantId,nodeDisplayId,semanticId});
  const a=branch('a','copy','one'),b=branch('b','book','one'),c=branch('b','book','two');
  const config={layers:[{id:'manuscripts',name:'手稿'},{id:'editions',name:'出版'}],
    nodeDisplays:[{id:'original',entityId:'a',layerId:'manuscripts'},
      {id:'copy',entityId:'a',layerId:'editions'},{id:'book',entityId:'b',layerId:'editions'}],
    relationDisplays:[
      {id:'mixed',relationId:'both',branches:[a,c]},
      {id:'elsewhere',relationId:'both',branches:[branch('a','original','one'),b]},
      {id:'other',relationId:'both',branches:[a,branch('b','copy','one')]},
      {id:'full',relationId:'both',branches:[b,a,c,branch('a','copy','two')]},
      {id:'simple',relationId:'plain',branches:[branch('a','copy'),branch('b','book')]}
    ].map(row=>({...row,layerId:'editions'}))};
  const result=comparisonLocations(config,[...claims,plain],'a','b');
  assert.deepEqual([...result.values()].flat(),['full','simple'].map(id=>({id,layer:'出版',firstDisplayId:'copy'})));
  assert.equal(result.has(claims[1]),false);
  assert.equal(comparisonLocations(config,claims,'b','a').get(claims[0])[0].firstDisplayId,'book');
  assert.equal(comparisonLocations(config,claims,'a','c').size,0);
});
