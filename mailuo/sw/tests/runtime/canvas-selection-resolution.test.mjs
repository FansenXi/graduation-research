import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/canvas-selection-resolver.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {resolveSelectedDisplay}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const nodes=[
  {kind:'record',entityId:'record:a',nodeDisplayId:'display:a:0',renderId:'render:a:0',layerId:'layer:0'},
  {kind:'record',entityId:'record:b',nodeDisplayId:'display:b:0',renderId:'render:b:0',layerId:'layer:0'},
  {kind:'record',entityId:'record:c',nodeDisplayId:'display:c:0',renderId:'render:c:0',layerId:'layer:0'},
  {kind:'record',entityId:'record:a',nodeDisplayId:'display:a:1',renderId:'render:a:1',layerId:'layer:1'},
  {kind:'aggregate',renderId:'render:relation:0',layerId:'layer:0'},
];

test('independent selected records resolve their own visible displays; unselected and other-layer displays stay untouched',()=>{
  const selections=[{recordId:'record:a',nodeDisplayId:'display:a:0',renderId:'render:a:0'},
    {recordId:'record:b',nodeDisplayId:'display:b:0',renderId:'render:b:0'}];
  const before=structuredClone(nodes);
  assert.deepEqual(selections.map(item=>resolveSelectedDisplay(nodes,item)?.nodeDisplayId),['display:a:0','display:b:0']);
  assert.deepEqual(nodes,before);
  assert.equal(resolveSelectedDisplay(nodes,selections[0]).entityId,'record:a');
  assert.equal(resolveSelectedDisplay(nodes,selections[1]).entityId,'record:b');
});

test('a missing, stale, conflicting or ambiguous display identity is not replaced by a different appearance',()=>{
  assert.equal(resolveSelectedDisplay(nodes,{recordId:'record:a'}),undefined);
  assert.equal(resolveSelectedDisplay(nodes,{recordId:'record:a',renderId:'render:b:0'}),undefined);
  assert.equal(resolveSelectedDisplay(nodes,{recordId:'record:a',nodeDisplayId:'display:a:0',renderId:'render:a:1'}),undefined);
  assert.equal(resolveSelectedDisplay(nodes.filter(node=>node.renderId!=='render:a:0'),
    {recordId:'record:a',nodeDisplayId:'display:a:0',renderId:'render:a:0'}),undefined);
  assert.equal(resolveSelectedDisplay(nodes,{recordId:'record:b'})?.nodeDisplayId,'display:b:0');
});
