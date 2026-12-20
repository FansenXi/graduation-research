import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {BoxGeometry,IcosahedronGeometry} from 'three';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/spatial/scene/node-field-buffers.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {makeField,grow}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('growing record and structural instance buffers keeps the active camera uniforms and releases old geometry',()=>{
  for(const [geometry,capacity] of [[new IcosahedronGeometry(1,0),64],[new BoxGeometry(),12]]){
    const field=makeField(geometry,capacity);
    field.material.uniforms.uFocusDepth.value=22;
    assert.equal(field.material.uniforms.uDiveFade.value,1);
    field.material.uniforms.uDiveFade.value=0;
    let disposed=0,shaderDisposals=0;
    field.geometry.addEventListener('dispose',()=>disposed++);
    field.material.addEventListener('dispose',()=>shaderDisposals++);
    assert.equal(grow(field,capacity,geometry),field);
    assert.equal(disposed,0);
    const expanded=grow(field,capacity+1,geometry);
    assert.equal(disposed,1);
    assert.equal(shaderDisposals,0);
    assert.equal(expanded.material,field.material);
    assert.equal(expanded.material.uniforms.uFocusDepth.value,22);
    assert.equal(expanded.material.uniforms.uDiveFade.value,0);
    for(const attr of Object.values(expanded.geometry.attributes).filter(a=>a.isInstancedBufferAttribute))
      assert.ok(attr.count>=capacity+1);
    expanded.material.dispose();
    expanded.geometry.dispose();
    geometry.dispose();
    assert.equal(shaderDisposals,1);
  }
});
