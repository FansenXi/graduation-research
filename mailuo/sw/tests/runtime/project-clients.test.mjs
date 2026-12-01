import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {text} from 'node:stream/consumers';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {decodeProject, encodeProject} from '../../dist/project-files/src/project-codec.js';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
async function startService(env) {
  const child = spawn(process.execPath, ['tools/run-project-server.mjs'], {cwd, env, windowsHide: true});
  child.stderr.pipe(process.stderr);
  const lines = createInterface({input: child.stdout});
  const closed = once(child, 'close');
  const url = await Promise.race([once(lines, 'line').then(([line]) => JSON.parse(line).address),
    closed.then(() => { throw Error('服务在就绪前退出'); })]);
  return {url, async close() { child.kill(); await closed; }};
}
async function cli(env, name, input, args = []) {
  const child = spawn(process.execPath, ['tools/project-client/cli.mjs', name, ...(input ? ['--input', '-'] : []), ...args], {cwd, env, windowsHide: true});
  const done = once(child, 'close'), out = text(child.stdout), err = text(child.stderr);
  child.stdin.end(input ? JSON.stringify(input) : undefined);
  const [[status], stdout, stderr] = await Promise.all([done, out, err]);
  if (status !== 0) throw Error(stderr);
  return JSON.parse(stdout);
}

test('CLI and MCP share one editable session, idempotent writes, undo history and exported attachments across restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'mailuo-cli-mcp-'));
  const site = join(root, 'site');
  await mkdir(site);
  await writeFile(join(site, 'index.html'), '<html><head></head></html>');
  const env = {...process.env, MAILUO_SERVICE_ROOT: join(root, 'sessions'), MAILUO_SERVICE_SITE: site, MAILUO_SERVICE_PORT: '0'};
  delete env.MAILUO_SERVICE_TOKEN;
  let service = await startService(env);
  t.after(async () => service.close());
  env.MAILUO_SERVICE_URL = service.url;
  const example = await decodeProject(new Uint8Array(await readFile(new URL('../../../案例项目/克虏伯与满德商行_书页案例.mlproj', import.meta.url))));
  const attachment = Uint8Array.from([0, 7, 0, 255, 65]);
  const path = 'attachments/notes.bin';
  example.resources.set(path, attachment);
  example.manifest.resources.push({kind:'attachment',path,size:attachment.length,sha256:createHash('sha256').update(attachment).digest('hex')});
  const inputFile = join(root, 'input.mlproj');
  await writeFile(inputFile, await encodeProject(example));
  const opened = await cli(env, 'open', undefined, ['--file', inputFile]);
  const client = new Client({name:'acceptance',version:'1.0.0'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:['tools/project-client/mcp.mjs'],cwd,env}));
  t.after(() => client.close());
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'project_confirm'));
  async function invoke(name, args) {
    const r = await client.callTool({name:'project_' + name,arguments:args});
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  const sessionId = opened.sessionId;
  const c = await invoke('connect', {sessionId});
  const original = opened.workspace.records[0];
  const identity = {sessionId,clientId:c.clientId};
  const change = {expectedRevision:opened.revision,requestId:randomUUID(),operations:[{
    type:'record.upsert',expectedRevision:original.revision,value:{...original,fields:{...original.fields,name:'已核查的名称'}},
  }]};
  const preview = await invoke('preview', {...identity,...change});
  assert.equal(preview.revision, 0);
  const edited = await invoke('commit', {...identity,...change});
  assert.equal(edited.workspace.records[0].fields.name,'已核查的名称');
  const cliIdentity = {sessionId,clientId:opened.clientId};
  assert.deepEqual((await cli(env, 'snapshot', cliIdentity)).workspace,edited.workspace);
  const undone = await cli(env,'undo',{...cliIdentity,expectedRevision:1,requestId:randomUUID()});
  assert.deepEqual(undone.workspace,opened.workspace);
  assert.equal(undone.canRedo,true);
  await service.close();
  service = await startService(env);
  env.MAILUO_SERVICE_URL = service.url;
  const resumed = await cli(env,'connect',{sessionId});
  assert.equal(resumed.revision,undone.revision);
  const reconnect = {sessionId,clientId:resumed.clientId};
  const replay = await cli(env,'commit',{...reconnect,...change});
  assert.equal(replay.receipt.replayed,true);
  assert.equal(replay.receipt.committedRevision,1);
  assert.deepEqual(replay.workspace,undone.workspace);
  assert.equal(replay.canRedo,true);
  await assert.rejects(cli(env,'commit',{...reconnect,...change,operations:[]}),/different|reused|相同|冲突/);
  const redone = await cli(env,'redo',{...reconnect,expectedRevision:resumed.revision,requestId:randomUUID()});
  assert.deepEqual(redone.workspace,edited.workspace);
  const outputFile = join(root,'saved.mlproj');
  await cli(env,'export',{...reconnect,expectedRevision:redone.revision},['--output',outputFile]);
  const saved = await decodeProject(new Uint8Array(await readFile(outputFile)));
  assert.deepEqual(saved.workspace,edited.workspace);
  assert.deepEqual(saved.resources.get(path),attachment);
  const reopened = await cli(env,'open',undefined,['--file',outputFile]);
  assert.notEqual(reopened.sessionId,sessionId);
  assert.deepEqual(reopened.workspace,saved.workspace);
});
