import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/layer-participants.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {layerParticipants}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const roles={sender:['a'],recipient:['b'],author:['a','a']};
const node=(entityId,id)=>({entityId,id,layerId:'letter'});
const single=[node('a','a1')];
const values=(nodes,choices={})=>layerParticipants(roles,nodes,choices).map(p=>p.value);
test('one occurrence can fill two roles and an explicit omission belongs only to its role',()=>{
  const [sender,recipient,author]=layerParticipants(roles,single,{});
  assert.deepEqual(values(single),['a1',undefined,'a1']);
  assert.notEqual(sender.key,author.key);assert.deepEqual(recipient.matches,[]);
  assert.deepEqual(values([...single,node('b','b1')],{[recipient.key]:'',[author.key]:''}),['a1','','']);
});
test('an ambiguous or replaced display is never silently selected on behalf of the author',()=>{
  const [sender,recipient,author]=layerParticipants(roles,single,{});
  const choices={[sender.key]:'a1',[author.key]:'a2',[recipient.key]:'b1'};
  const second=[node('a','a2'),node('b','b1')];
  assert.deepEqual(values([...second,...single]),[undefined,'b1',undefined]);
  assert.deepEqual(values([...second,...single],choices),['a1','b1','a2']);
  assert.deepEqual(values(second,choices),[undefined,'b1','a2']);
  assert.deepEqual(values([node('a','b1')],choices),[undefined,undefined,undefined]);
});
