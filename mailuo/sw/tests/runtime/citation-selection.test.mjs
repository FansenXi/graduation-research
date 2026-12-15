import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const entry=fileURLToPath(new URL('../../apps/web-react/src/citation-selection.ts',import.meta.url));
const bundle=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {excerptAt}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('selection uses the actual occurrence and preserves whitespace, combining marks and astral characters',()=>{
  const excerpt=' 🌙e\u0301 \n';
  const page=excerpt+'甲'+excerpt;
  assert.deepEqual(excerptAt(page,8,15),{excerpt,range:{start:7,end:13}});
  assert.deepEqual(excerptAt(page,0,7),{excerpt,range:{start:0,end:6}});
  assert.deepEqual(excerptAt(page,1,3),{excerpt:'🌙',range:{start:1,end:2}});
});

test('selections reject empty text, half a surrogate pair and invalid boundaries',()=>{
  const page=' 🌙\n甲';
  for(const [start,end] of [[0,0],[0,1],[3,4],[0,2],[2,5],[-1,4],[4,3],[0,6],[0.2,3],[1,NaN]])
    assert.equal(excerptAt(page,start,end),undefined);
});
