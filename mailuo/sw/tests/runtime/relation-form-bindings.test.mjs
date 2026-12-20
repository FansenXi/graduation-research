import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithEsbuild} from 'vite';

const source=await readFile(new URL('../../apps/web-react/src/relation-form-bindings.ts',import.meta.url),'utf8');
const {code}=await transformWithEsbuild(source,'relation-form-bindings.ts',{loader:'ts',format:'esm'});
const {formBindings,referenceBindingsFor}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const choices={'["editor","a"]':'a-near','["editor","b"]':'b-top','["owner","a"]':'a-far'};

test('removing an earlier participant keeps the selected display of later participants',()=>{
  assert.deepEqual(formBindings({editor:['a','b']},choices),{'["editor",0]':'a-near','["editor",1]':'b-top'});
  assert.deepEqual(formBindings({editor:['b']},choices),{'["editor",0]':'b-top'});
  assert.deepEqual(formBindings({editor:['c']},choices),{});
});
test('reversed or renamed roles use the same person, including repeated roles on a new judgment',()=>{
  const target={source:['b'],reviewer:['a'],recipient:['a']};
  assert.deepEqual(referenceBindingsFor({editor:['a','b']},choices,target),{
    '["source",0]':'b-top','["reviewer",0]':'a-near','["recipient",0]':'a-near',
  });
});
test('two different placements for one person require an explicit choice in another role',()=>{
  assert.deepEqual(referenceBindingsFor({editor:['a','b'],owner:['a']},choices,{first:['a'],second:['b']}),{'["second",0]':'b-top'});
  assert.deepEqual(referenceBindingsFor({editor:['a'],other:['a']},choices,{first:['a']}),{});
});
