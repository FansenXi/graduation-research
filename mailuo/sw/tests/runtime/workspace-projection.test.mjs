import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {build} from 'esbuild';

const entry = fileURLToPath(new URL('../../apps/web-react/src/workspace.ts', import.meta.url));
const bundle = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false});
const projection = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const input = JSON.parse(await readFile(new URL('../fixtures/context-restore-refresh-v3.json', import.meta.url), 'utf8'));

test('changing the displayed view and reading graph data leave the complete service document intact', async () => {
  const current = await projection.parseWorkspace(JSON.stringify(input));
  const selected = projection.selectWorkspaceView(current, input.views[1].id);
  assert.equal(selected.view.id, input.views[1].id);
  assert.equal(current.view.id, input.views[0].id);
  assert.deepEqual(selected.contexts.map(item => item.context.id), input.contexts.map(item => item.context.id));

  const scene = projection.captureWorkspaceProjection(selected);
  assert.equal(scene.formatVersion, '0.5.3');
  assert.equal(scene.view.id, input.views[1].id);
  assert.deepEqual([...scene.graph.records.keys()].sort(), input.records.map(record => record.id).sort());
  scene.graph.records.clear();
  const copy = await projection.materializeWorkspace(selected);
  copy.citations.length = 0;
  assert.deepEqual(await projection.materializeWorkspace(current), input);
  assert.equal(selected.editor.snapshot.records.size, input.records.length);
  assert.equal(typeof selected.editor.transact, 'undefined');
  assert.equal(typeof selected.viewEditor.undo, 'undefined');
});

test('empty workspaces receive a display-only view, and unsupported document versions are rejected', async () => {
  const empty = {format: input.format, formatVersion: input.formatVersion, exchange: {format: 'mailuo-exchange', version: 1},
    id: 'workspace:empty', schema: {recordTypes: [], relationTypes: []}, records: [], relations: [], sources: [], views: []};
  const view = await projection.parseWorkspace(JSON.stringify(empty));
  assert.equal(view.implicitView, true);
  assert.equal(view.view.id, 'default');
  assert.deepEqual(await projection.materializeWorkspace(view), empty);
  await assert.rejects(projection.parseWorkspace(JSON.stringify({...empty, formatVersion: '0.5.2'})), /unsupported/i);
});
