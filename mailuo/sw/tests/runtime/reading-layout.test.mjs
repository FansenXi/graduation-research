import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:['apps/web-react/src/spatial/reading-layout.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {focusReadingAdapter,readingSlots}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const layer=id=>({id});
const record=(renderId,layerId,x=0)=>({renderId,entityId:renderId,layerId,position:[x,0,1],kind:'record'});
const context=(subjectRenderId,scope='all')=>({scope,layerId:'1',subjectRenderId,targetRenderIds:new Set(['up','down']),inwardRenderIds:new Set(['down'])});
const adapter=(nodes,edges=[])=>({authoredLayers:true,projection:{nodes,edges,layers:['0','1','2','3'].map(layer)}});
const project=(source,c,aspect=.82)=>focusReadingAdapter(source,c,aspect,40);

test('the complete network keeps every marker fixed as focus moves and never writes the authored positions',()=>{
  const source=adapter(Array.from({length:52},(_,i)=>record(String(i),String(i%4),i)));
  const before=structuredClone(source);
  for(const ratio of [.82,1.2]){
    const a=project(source,context('1'),ratio),b=project(source,context('25'),ratio);
    assert.deepEqual(a.projection.nodes,b.projection.nodes);
    assert.equal(a.projection.nodes.length,52);
    assert.equal(new Set(a.projection.nodes.map(n=>n.position.join(','))).size,52);
    assert.equal(a.projection.nodes.every(n=>n.position.every(Number.isFinite)),true);
    assert.deepEqual(source,before);
  }
  assert.equal(project(source,undefined),source);
});

test('direction comes from authored routes even when the visual order disagrees',()=>{
  const slots=readingSlots([record('a','1'),record('down','0'),record('up','2')],context('a','focus'));
  assert.ok(slots.get('up').y>slots.get('a').y);
  assert.ok(slots.get('down').y<slots.get('a').y);
});

test('a local three-participant junction cannot collapse onto the selected participant',()=>{
  const nodes=['a','b','c'].map(name=>record(name,'1'));
  const edges=nodes.map(node=>({endpointRenderIds:['hub',node.renderId]}));
  const input=adapter([...nodes,{kind:'aggregate',renderId:'hub'}],edges);
  const result=project(input,{...context('b','focus'),targetRenderIds:new Set()});
  const hub=result.projection.nodes.at(-1);
  for(const node of result.projection.nodes.slice(0,3))assert.notDeepEqual(node.position,hub.position);
  assert.equal(result.projection.edges,edges);
});
