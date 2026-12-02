import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createProjectServer} from '../../tools/local-project-server.mjs';
import {decodeProject} from '../../dist/project-files/src/project-codec.js';

test('loopback project service requires its capability and rejects foreign origins', async t => {
  const token = '0123456789abcdef0123456789abcdef';
  const server = await createProjectServer({root:await mkdtemp(join(tmpdir(), 'mailuo-server-')),token});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/sessions`, {method:'POST',body:'{}'})).status, 401);
  assert.equal((await fetch(`${base}/api/sessions`, {method:'POST',headers:{authorization:`Bearer ${token}`,origin:'http://other.invalid'},body:'{}'})).status, 403);
  const response = await fetch(`${base}/api/sessions`, {method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({name:'空项目'})});
  assert.equal(response.status, 200);
  const opened = await response.json();
  assert.deepEqual(opened.workspace.records, []);
  const headers = {authorization:`Bearer ${token}`,'x-mailuo-client':opened.clientId,'content-type':'application/json'};
  const saved = await fetch(`${base}/api/sessions/${opened.sessionId}/export`, {method:'POST',headers,body:JSON.stringify({expectedRevision:0})});
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('x-mailuo-revision'), '0');
  assert.equal((await decodeProject(new Uint8Array(await saved.arrayBuffer()))).manifest.projectId, opened.projectId);
});
