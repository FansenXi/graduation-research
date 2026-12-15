import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const bundle=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/reading-entry.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false});
const {openingReadingLayer}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const graph={records:new Map([['one',{}],['two',{}]])};
const layer=(id,visible)=>({id,name:id,visible});
const display=(id,entityId,layerId)=>({id,entityId,layerId});
const transition=(id,a,b)=>({id,upperNodeDisplayId:a,lowerNodeDisplayId:b});
const view=(...transitions)=>({id:'view',authoredDisplay:{
  format:'mailuo-authored-display',version:1,
  layers:[layer('empty',false),layer('overview',false),layer('details',true)],
  nodeDisplays:[display('a','one','overview'),display('b','two','details'),display('c','two','overview'),
    display('d','missing','details'),display('e','one','missing')],
  relationDisplays:[],transitions,
}});

test('an authored file starts at the first populated layer without changing edit visibility',()=>{
  const input=view(transition('edge','a','b'));
  const before=structuredClone(input);
  assert.equal(openingReadingLayer(input,graph),'overview');
  assert.deepEqual(input,before);
});

test('plain projects, draft layers and unusable navigation stay in the editor',()=>{
  for(const input of [{id:'empty'},view(),view(transition('same','a','c')),
    view(transition('missing-node','a','none')),view(transition('missing-record','a','d')),
    view(transition('missing-layer','e','b')),view(transition('edge','a','b'),transition('duplicate','b','a'))])
    assert.equal(openingReadingLayer(input,graph),undefined);
});
