import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../../',import.meta.url));
const {outputFiles}=await build({bundle:true,platform:'node',format:'esm',write:false,stdin:{resolveDir:root,contents:`
  export {parseWorkspace,parseProjectWorkspace,selectWorkspaceView,materializeWorkspace} from './apps/web-react/src/workspace.ts';
  export {resolvePresentation} from './packages/presentation-engine/src/index.ts';
  export {SchemaRegistry} from './packages/schema-engine/src/index.ts';
`}});
const api=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
const input=JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json',import.meta.url),'utf8'));

test('selecting a different view of a published editor preserves presentation and copy isolation',async()=>{
  const raw=structuredClone(input);
  raw.schema.presentation={fieldRoles:{label:'name'},typeLabels:{person:'人物'}};
  raw.views[1].presentation={fieldRoles:{label:'note'},toneColors:{quiet:'#abcdef'}};
  const first=await api.parseProjectWorkspace(JSON.stringify(raw));
  const expected=api.resolvePresentation(first.editor.schema.toJSON(),first.viewEditors[1].view);
  const selected=api.selectWorkspaceView(first,raw.views[1].id);
  assert.deepEqual(selected.presentation,expected);
  assert.equal(selected.presentation.fieldRoles.label,'note');
  selected.presentation.fieldRoles.label='external';
  selected.presentation.typeLabels.person='external';
  assert.deepEqual(api.selectWorkspaceView(first,raw.views[1].id).presentation,expected);
  assert.deepEqual(await api.materializeWorkspace(selected),raw);
  assert.equal(first.editor.schema.toJSON().presentation.typeLabels.person,'人物');
  first.exchangeState.raw.schema.recordTypes[0].label='external document';
  const publicRegistry=first.editor.schema;
  publicRegistry.registerRecordType({...publicRegistry.getRecordType('person'),version:2,label:'external registry'});
  assert.deepEqual(api.selectWorkspaceView(first,raw.views[1].id).presentation,expected);
  assert.equal(first.view.id,raw.views[0].id);
  assert.equal(api.selectWorkspaceView(first,raw.views[0].id),first);
  assert.equal(api.selectWorkspaceView(first,'missing'),first);
});

test('unsealed and caller-supplied editors retain their public schema getter',async()=>{
  const workspace=await api.parseWorkspace(JSON.stringify(input));
  const changed=workspace.editor.schema.toJSON();
  changed.presentation={fieldRoles:{label:'custom'},typeLabels:{person:'自定义'}};
  let calls=0;
  Object.defineProperty(workspace.editor,'schema',{configurable:true,get(){calls++;return new api.SchemaRegistry(changed);}});
  const selected=api.selectWorkspaceView(workspace,input.views[1].id);
  assert.equal(calls,1);
  assert.equal(selected.presentation.fieldRoles.label,'custom');
  assert.equal(selected.presentation.typeLabels.person,input.schema.recordTypes.find(type=>type.id==='person').label);
});

test('selection validates the current view and keeps failures isolated',async()=>{
  const workspace=await api.parseProjectWorkspace(JSON.stringify(input));
  const view=workspace.viewEditors[1].view;
  view.presentation={fieldRoles:{label:''}};
  assert.throws(()=>api.selectWorkspaceView(workspace,view.id),/non-empty/);
  assert.equal(workspace.view.id,input.views[0].id);
  assert.deepEqual(workspace.editor.snapshot.records.size,input.records.length);
});
