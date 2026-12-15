import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=async entry=>{
  const result=await build({entryPoints:[new URL(entry,import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
    bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
  return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
};
const {planPreviewReading,nextReadingRoute,nodeDisplayRenderId}=await bundle('../../apps/web-react/src/preview-reading.ts');
const {advanceLayerZoomIntent,advanceLayerReading}=await bundle('../../apps/web-react/src/layer-input-mode.ts');

const layers=['top','middle','base','bottom'].map(id=>({id,visible:true}));
const display=(id,layerId,entityId=id)=>({id,layerId,entityId});
const nodeDisplays=[display('a','top'),display('b','middle','entity'),display('c','middle','entity'),
  display('d','base'),display('e','base'),display('f','bottom'),display('g','bottom')];
const config={layers,nodeDisplays,relationDisplays:[]};
const route=(id,direction='enter',mappingIds=[id])=>{
  const node=nodeDisplays.find(n=>n.id===id);
  return {node,layer:layers.find(l=>l.id===node.layerId),direction,mappingIds};
};
const routes=[route('b','exit'),route('c','exit'),route('g'),route('f')];
const read=(scope,returnDisplayId,links=routes)=>planPreviewReading({
  config,viewId:'v',selectedDisplayId:'d',scope,routes:links,returnDisplayId
});
const marker=id=>nodeDisplayRenderId('v',id);

for(const scope of ['pyramid','overhead']){
  test(scope+': no prior stop means no outward step, even with multiple upward mappings',()=>{
    const plan=read(scope);
    assert.equal(plan.upRenderId,undefined);
    assert.ok(plan.targetRenderIds.has(marker('b')));
    assert.ok(plan.targetRenderIds.has(marker('c')));
  });
  test(scope+': up preserves the actual occurrence of a repeated record regardless of route order',()=>{
    for(const links of [routes,[...routes].reverse()]){
      assert.equal(read(scope,'b',links).upRenderId,marker('b'));
      assert.equal(read(scope,'c',links).upRenderId,marker('c'));
    }
  });
  test(scope+': same-layer, non-adjacent and lower origins work without creating a link',()=>{
    for(const source of ['e','a','f']){
      const plan=read(scope,source,[]);
      assert.equal(plan.upRenderId,marker(source));
      assert.equal(plan.nextRenderId,undefined);
      assert.equal(plan.targetRenderIds.size,0);
      assert.equal(plan.mappingRenderIds.size,0);
    }
  });
  test(scope+': a stale display never substitutes the first authored reverse link',()=>{
    assert.equal(read(scope,'gone').upRenderId,undefined);
  });
  test(scope+': downward order is independent of the last visited occurrence',()=>{
    for(const source of [undefined,'a','b','g']){
      assert.equal(read(scope,source).nextRenderId,marker('g'));
      assert.equal(read(scope,source,[...routes].reverse()).nextRenderId,marker('f'));
    }
  });
}

test('only the immediate authored layer qualifies, even when a farther route is listed first',()=>{
  const candidates=[route('f'),route('d'),route('e')];
  assert.equal(nextReadingRoute(config,'middle',candidates),candidates[1]);
  assert.equal(nextReadingRoute(config,'middle',[route('f')]),undefined);
  assert.equal(nextReadingRoute(config,'gone',candidates),undefined);
  assert.equal(nextReadingRoute(config,'bottom',candidates),undefined);
});

test('layer array order takes precedence over identifiers, names and authored depth',()=>{
  const reordered={...config,layers:[...layers].reverse().map((layer,i)=>({...layer,name:'layer '+(5-i),depth:10-i}))};
  const candidates=[route('d'),route('a')];
  assert.equal(nextReadingRoute(reordered,'middle',candidates),candidates[1]);
});

test('inward selection requires a mapping, ignores exits and preserves the first valid transition',()=>{
  const candidates=[route('f','enter',[]),route('f','exit'),route('g','enter',['one']),route('g','enter',['two']),route('f')];
  const before=structuredClone({config,candidates});
  assert.equal(nextReadingRoute(config,'base',candidates),candidates[2]);
  assert.equal(nextReadingRoute(config,'base',candidates.slice(0,2)),undefined);
  assert.deepEqual({config,candidates},before);
});

test('outward zoom stays free until there is a previous stop and the camera reaches its outer band',()=>{
  const zoom={distance:12,factor:1.25,band:{nearDistance:4,farDistance:12},hasEnter:true};
  assert.deepEqual(advanceLayerReading({...zoom,hasExit:false}),{});
  assert.deepEqual(advanceLayerReading({...zoom,distance:11,hasExit:true}),{});
  assert.deepEqual(advanceLayerReading({...zoom,hasExit:true}),{direction:'exit'});
});

test('outward intent only engages after enough outward input',()=>{
  const first=advanceLayerZoomIntent(1,1.25,1.45);
  assert.equal(first.direction,undefined);
  const second=advanceLayerZoomIntent(first.ratio,1.25,1.45);
  assert.equal(second.direction,'exit');
});
