import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareWorkspaceBatch } from 'file:///D:/Grad/mailuo-v1-named-node-styles/mailuo/sw/dist/workspace-commands/src/index.js';

const source = JSON.parse(await readFile('D:/Grad/mailuo-v1-named-node-styles/mailuo/sw/tests/fixtures/authored-view-two-layers.json', 'utf8'));
const workspace = structuredClone(source);
workspace.views = [];
workspace.schema.relationTypes[0].roles = { participant: { min: 1, max: 3 } };
workspace.relations[0].roles = { participant: ['person:a', 'person:b'] };

try {
  const result = prepareWorkspaceBatch(workspace, [{ type: 'record.delete', id: 'person:a', expectedRevision: 0 }]);
  assert.deepEqual(result.workspace.records.map(record => record.id), ['person:b']);
  assert.deepEqual(result.workspace.relations[0].roles.participant, ['person:b']);
  assert.deepEqual(result.workspace.sources, workspace.sources);
  console.log('PASS: remove only the deleted node and its participation');
} catch (error) {
  console.error('FAIL: the requested delete operation did not preserve and update the remaining relation');
  console.error(String(error));
  process.exitCode = 1;
}
