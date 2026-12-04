'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');

const root = process.cwd();
const evidence = process.env.MAILUO_BROWSER_EVIDENCE;
const load = file => import(pathToFileURL(path.join(root, file)).href);
const layers = { opening: '开卷', optics: '光学通信', books: '出版' };
const display = (id, record, layer, x, y) => ({
  id: 'qa-display:' + id, entityId: 'qa-record:' + record, layerId: layer,
  position: { x, y }, fixed: true,
});
const route = (id, from, to) => ({
  id, upperNodeDisplayId: 'qa-display:' + from, lowerNodeDisplayId: 'qa-display:' + to,
});

async function projectBytes(codec, bytes, reverse) {
  const project = await codec.decodeProject(bytes);
  const workspace = structuredClone(project.workspace);
  workspace.schema.recordTypes.push({
    id: 'qa-route-type', version: 1, label: '读图对象',
    fields: [{ id: 'name', dataType: 'string', required: true }],
  });
  for (const [id, name] of Object.entries({
    start: '开卷起点', alternate: '另一处开卷', isaac: '牛顿', oldenburg: '奥尔登堡',
    hooke: '胡克', alone: '无上行的批注', book: '通信集',
  })) {
    workspace.records.push({ id: 'qa-record:' + id, typeId: 'qa-route-type', schemaVersion: 1, fields: { name } });
  }
  const opticsRoutes = [
    route('z-first', 'start', 'isaac-1'), route('m-second', 'start', 'oldenburg'),
    route('n-third', 'start', 'hooke'), route('a-fourth', 'start', 'isaac-2'),
  ];
  if (reverse) opticsRoutes.reverse();
  workspace.views.unshift({
    id: 'qa-route-view', label: '阅读路线', positions: {}, authoredDisplay: {
      format: 'mailuo-authored-display', version: 1,
      layers: Object.entries(layers).map(([id, name], i) => ({ id, name, visible: i === 0, depth: i * 12 })),
      nodeDisplays: [
        display('start', 'start', 'opening', 0, 0), display('alternate', 'alternate', 'opening', 60, 15),
        display('isaac-1', 'isaac', 'optics', -40, -25), display('oldenburg', 'oldenburg', 'optics', 30, -25),
        display('hooke', 'hooke', 'optics', -40, 20), display('isaac-2', 'isaac', 'optics', 30, 20),
        display('alone', 'alone', 'optics', -4, -2), display('book', 'book', 'books', 0, 0),
      ],
      relationDisplays: [],
      transitions: [
        route('other-layer-listed-first', 'start', 'book'),
        ...(!reverse ? [route('other-opening-for-hooke', 'alternate', 'hooke')] : []), ...opticsRoutes,
        ...(reverse ? [route('other-opening-for-hooke', 'alternate', 'hooke')] : []),
        route('book-to-nearer-layer-on-exit', 'oldenburg', 'book'),
      ],
    },
  });
  return codec.encodeProject(await codec.replaceProjectWorkspace(project, new TextEncoder().encode(JSON.stringify(workspace))));
}

async function runViewport(browser, address, session, width, height, manualLabel, reverse) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'zh-CN', reducedMotion: 'reduce' });
  const page = await context.newPage();
  const button = name => page.getByRole('button', { name, exact: true });
  const canvas = page.locator('.spatial-canvas-host canvas').first();
  const actions = page.getByRole('region', { name: '选中节点操作' });
  const destination = (layer, label) => actions.getByRole('button', { name: '前往 ' + layer + ' · ' + label, exact: true });
  const allOptics = ['牛顿 · 同名第 1 个', '奥尔登堡', '胡克', '牛顿 · 同名第 2 个'];
  const capture = async name => {
    if (evidence) await page.screenshot({ path: path.join(evidence, width + 'x' + height + '-' + (reverse ? 'reversed' : 'original') + '-' + name + '.png') });
  };
  page.setDefaultTimeout(20000);

  async function pick(id) {
    const renderIdPart = 'qa-display:' + id + '"';
    await page.waitForFunction(part => window.__spatialDebug?.diagnose()?.nodes.some(n =>
      n.renderId.includes(part) && n.frame?.visible && n.frame.weight > 0.5), renderIdPart);
    const node = await page.evaluate(part => window.__spatialDebug.diagnose().nodes.find(n => n.renderId.includes(part)), renderIdPart);
    const box = await canvas.boundingBox();
    assert(node.screen.inFront && node.screen.x >= 0 && node.screen.x < box.width && node.screen.y >= 0 && node.screen.y < box.height);
    await page.mouse.click(box.x + node.screen.x, box.y + node.screen.y);
    await page.waitForFunction(id => window.__spatialDebug.snapshot().selectedId === id, node.entityId);
  }
  async function selected(layer, label) {
    await page.waitForFunction(expected => document.querySelector('.object-summary small:last-child')?.textContent === '显示所在图层：' + expected, layer);
    const contents = page.getByRole('region', { name: '「' + layer + '」的节点和关系', exact: true });
    if (!await contents.isVisible()) await button('查看「' + layer + '」的节点和关系').click();
    await contents.getByRole('button', { name: label, exact: true, pressed: true }).waitFor();
    assert.equal(await contents.getByRole('button', { pressed: true }).count(), 1);
  }
  async function wheel(direction, expectedLayer) {
    const box = await canvas.boundingBox();
    await page.mouse.move(box.x + box.width * 0.54, box.y + box.height * 0.48);
    for (let i = 0; i < 8; i++) {
      await page.mouse.wheel(0, direction * 150);
      await page.waitForTimeout(160);
      assert.equal(await page.getByRole('dialog').count(), 0, 'wheel must not open a destination picker');
      if (expectedLayer && await page.locator('.object-summary small:last-child').textContent() === '显示所在图层：' + expectedLayer) break;
    }
  }
  async function back(layer, label) {
    await button('返回上一视点').click();
    await selected(layer, label);
  }
  try {
    await page.goto(address + '/?project-session=' + session.sessionId);
    await canvas.waitFor();
    await button('预览').click();
    await pick('start');
    for (const label of allOptics) assert(await destination(layers.optics, label).isVisible());
    assert(await destination(layers.books, '通信集').isVisible());
    await wheel(-1, layers.optics);
    await selected(layers.optics, reverse ? allOptics[3] : allOptics[0]);
    await capture('wheel-first');
    await back(layers.opening, '开卷起点');
    const manual = destination(layers.optics, manualLabel);
    await manual.scrollIntoViewIfNeeded();
    assert(await manual.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'right-hand destination is reachable by pointer');
    await manual.click();
    await selected(layers.optics, manualLabel);
    await capture('manual-target');

    if (manualLabel === '胡克') {
      await pick('alone');
      await selected(layers.optics, '无上行的批注');
      await pick('hooke');
      await selected(layers.optics, '胡克');
      await wheel(1, layers.opening);
      await selected(layers.opening, reverse ? '开卷起点' : '另一处开卷');
      await back(layers.optics, '胡克');
    }
    await back(layers.opening, '开卷起点');
    if (width === 1440) {
      await destination(layers.books, '通信集').click();
      await selected(layers.books, '通信集');
      await wheel(1, layers.optics);
      await selected(layers.optics, '奥尔登堡');
      await pick('alone');
      await wheel(-1);
      await selected(layers.optics, '无上行的批注');
      const camBefore = await page.evaluate(() => window.__spatialDebug.snapshot().camera);
      await wheel(1);
      await selected(layers.optics, '无上行的批注');
      const camAfter = await page.evaluate(() => window.__spatialDebug.snapshot().camera);
      assert(camAfter.distance > camBefore.distance || camAfter.zoom < camBefore.zoom,
        'outward wheel with no route did not zoom out: ' + JSON.stringify({ camBefore, camAfter }));
      await back(layers.books, '通信集');
    }
    console.log('PASS', width, height, reverse ? 'reversed' : 'original', manualLabel);
  } catch (error) {
    await capture('failure');
    throw error;
  } finally {
    await context.close();
  }
}

async function main() {
  const { LocalProjectAuthority } = await load('tools/local-project-authority.mjs');
  const { createProjectServer } = await load('tools/local-project-server.mjs');
  const { createNodeWorkspaceHistoryStore } = await load('tools/workspace-history-node-store.mjs');
  if (evidence) await fs.mkdir(evidence, { recursive: true });
  const sessionRoot = await fs.mkdtemp(path.join(evidence || os.tmpdir(), 'mailuo-reading-'));
  const authority = new LocalProjectAuthority(sessionRoot);
  const sessions = [];
  const codec = await load('dist/project-files/src/index.js');
  const bytes = process.env.MAILUO_PARTIAL_FIXTURE
    ? await fs.readFile(process.env.MAILUO_PARTIAL_FIXTURE)
    : await codec.createEmptyProject('阅读关联顺序');
  for (const reverse of [false, true]) {
    const session = await authority.open(await projectBytes(codec, bytes, reverse));
    const store = createNodeWorkspaceHistoryStore(path.join(sessionRoot, session.sessionId, 'history'));
    sessions.push({ session, store, before: (await store.inspect()).record.serialized });
  }
  const server = await createProjectServer({
    root: sessionRoot, site: process.env.MAILUO_TEST_SITE || path.join(root, 'apps/web-react/dist'),
    token: randomBytes(32).toString('hex'),
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({
      headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      ...(process.env.MAILUO_EDGE ? { executablePath: process.env.MAILUO_EDGE } : { channel: 'msedge' }),
    });
    const cases = [
      [1272, 587, '胡克', false], [1272, 587, '胡克', true],
      [1272, 360, '奥尔登堡', true], [1440, 900, '牛顿 · 同名第 2 个', false],
      [1024, 768, '牛顿 · 同名第 1 个', true],
    ];
    for (const [width, height, label, reverse] of cases) {
      const { session, store, before } = sessions[Number(reverse)];
      await runViewport(browser, 'http://127.0.0.1:' + server.address().port, session, width, height, label, reverse);
      assert.equal((await store.inspect()).record.serialized, before, 'reading changed workspace or persistent history');
    }
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    if (!evidence) await fs.rm(sessionRoot, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
