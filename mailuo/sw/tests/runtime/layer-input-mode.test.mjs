import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/layer-input-mode.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {canUseLayerNavigation}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('scrolling in the editor never follows a semantic layer route',()=>{
  for(const tool of ['select','move','link'])
    assert.equal(canUseLayerNavigation({mode:'edit',tool,dialogOpen:false,temporaryReveal:false}),false,tool);
});

test('preview follows a route only when no editor tool or blocking dialog is active',()=>{
  const base={mode:'preview',tool:'select',dialogOpen:false,temporaryReveal:false};
  assert.equal(canUseLayerNavigation(base),true);
  for(const change of [{tool:'move'},{tool:'link'},{dialogOpen:true},{temporaryReveal:true}])
    assert.equal(canUseLayerNavigation({...base,...change}),false,JSON.stringify(change));
});
