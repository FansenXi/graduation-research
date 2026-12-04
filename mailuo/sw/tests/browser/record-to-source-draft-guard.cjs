'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');

async function main() {
  const root = path.resolve(__dirname, '../..');
  const loadTool = name => import(pathToFileURL(path.join(root, 'tools', name)).href);
  const { LocalProjectAuthority } = await loadTool('local-project-authority.mjs');
  const { createProjectServer } = await loadTool('local-project-server.mjs');
  const { createNodeWorkspaceHistoryStore } = await loadTool('workspace-history-node-store.mjs');
  const evidence = process.env.MAILUO_BROWSER_EVIDENCE;
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  const directory = await fs.mkdtemp(path.join(evidence || os.tmpdir(), 'draft-guard-'));
  const fixture = path.resolve(root, '../evidence/agentic-newton-reading-repair-20261203/牛顿致哈雷勘误.mlproj');
  const authority = new LocalProjectAuthority(directory);
  const session = await authority.open(await fs.readFile(fixture));
  const store = createNodeWorkspaceHistoryStore(path.join(directory, session.sessionId, 'history'));
  const before = (await store.inspect()).record.serialized;
  const server = await createProjectServer({
    root: directory,
    site: process.env.MAILUO_TEST_SITE || path.join(root, 'apps/web-react/dist'),
    token: randomUUID()
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
    const button = name => page.getByRole('button', { name, exact: true });
    await page.goto(`http://127.0.0.1:${server.address().port}/?project-session=${session.sessionId}`);
    const layer = page.getByRole('region', { name: '「开卷导览」的节点和关系' });
    await button('查看「开卷导览」的节点和关系').click();
    await layer.getByRole('button', { name: /牛顿致哈雷：传递《原理》勘误/ }).first().click();
    await button('编辑记录').click();
    await page.getByText(/正在编辑：牛顿致哈雷/).waitFor();
    await button('来源').click();
    const title = page.getByRole('textbox', { name: '来源标题' });
    const draft = '待保存的书信来源';
    await title.fill(draft);
    await button('关闭编辑面板').click();
    const dialog = page.getByRole('dialog', { name: '未应用的编辑' });
    await page.waitForFunction(() => document.querySelector('[role=dialog][aria-label="未应用的编辑"]') ||
      !document.querySelector('aside[aria-label="研究编辑器"]'));
    if (evidence) await page.screenshot({ path: path.join(directory, 'after-close.png') });
    assert.equal(await dialog.isVisible(), true, 'closing a new source requires an explicit draft decision');
    await dialog.getByRole('button', { name: '继续编辑' }).click();
    assert.equal(await title.inputValue(), draft);
    await button('关闭编辑面板').click();
    await dialog.getByRole('button', { name: '放弃并关闭' }).click();
    await title.waitFor({ state: 'hidden' });
    assert.equal((await store.inspect()).record.serialized, before, 'inspection and discard preserve the entire history');

    await button('编辑记录').click();
    const name = page.locator('label.field').filter({ hasText: '名称' }).locator('input').first();
    const originalName = await name.inputValue();
    const editedName = originalName + '（定向复核）';
    const published = page.waitForResponse(response => response.url().endsWith('/commit-field-intent') &&
      response.request().method() === 'POST' && response.ok());
    await name.fill(editedName);
    await published;
    await button('关闭编辑面板').click();
    await name.waitFor({ state: 'hidden' });
    assert.equal(await dialog.isVisible(), false, 'a published record edit closes without a discard prompt');
    const after = JSON.parse((await store.inspect()).record.serialized).state;
    const beforeState = JSON.parse(before).state;
    assert.equal(after.past.length, beforeState.past.length + 1);
    const record = after.workspace.records.find(item => item.fields.name === editedName);
    assert.equal(record.id, 'r:newton-halley-1686-10-18');
    console.log('PASS source draft close/continue/discard, intact history, and clean close after a published record edit');
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
