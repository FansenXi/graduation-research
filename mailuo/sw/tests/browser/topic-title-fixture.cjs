'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  {spawn} = require('node:child_process');
const {chromium} = require('playwright-core');
const button = (p, name) => p.getByRole('button', {name, exact: true});
function workspace(names, parents, id) {
  const records = names.map((name, i) => ({
    id: `r${i}`,
    typeId: 'test.type',
    schemaVersion: 1,
    fields: {name},
    revision: 1,
  }));
  const nodeDisplays = names.map((_, i) => ({
    id: `n${i}`,
    entityId: `r${i}`,
    layerId: 'layer:test',
    ...(parents[i] !== null ? {mailuoParentDisplayId: `n${parents[i]}`} : {}),
    ...(parents[i] === 0 ? {mailuoTopicSide: i % 2 ? 'right' : 'left'} : {}),
  }));
  return {
    format: 'mailuo-workspace',
    formatVersion: '0.5.3',
    id: id,
    exchange: {format: 'mailuo-exchange', version: 1},
    schema: {
      recordTypes: [
        {id: 'test.type', version: 1, label: '主题', fields: [{id: 'name', label: '名称', dataType: 'string'}]},
      ],
      relationTypes: [],
    },
    records,
    relations: [],
    sources: [],
    views: [
      {
        id: 'default',
        positions: {},
        authoredDisplay: {
          format: 'mailuo-authored-display',
          version: 1,
          layers: [{id: 'layer:test', name: '图层', visible: true, mailuoLayoutMode: 'auto'}],
          nodeDisplays,
          relationDisplays: [],
        },
      },
    ],
  };
}
async function withTopicMap({names, parents, id, title, viewport, evidence}, run) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-topics-'));
  if (evidence) fs.mkdirSync(evidence, {recursive: true});
  const codec = await import('../../dist/project-files/src/index.js'),
    file = path.join(temp, 'tree.mlproj');
  fs.writeFileSync(
    file,
    await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(workspace(names, parents, id))), {
      name: title,
      sourceName: 'tree.json',
    }),
  );
  const server = spawn(process.execPath, ['tools/run-project-server.mjs'], {
    env: {...process.env, MAILUO_SERVICE_ROOT: path.join(temp, 'sessions'), MAILUO_SERVICE_PORT: '0'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let browser;
  try {
    const address = await new Promise((resolve, reject) => {
      let out = '';
      server.stdout.on('data', (c) => {
        out += c;
        if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0]).address);
      });
      server.stderr.on('data', (c) => process.stderr.write(c));
      server.on('exit', (c) => reject(Error(`server exit ${c}`)));
    });
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.MAILUO_EDGE || '/usr/bin/chromium',
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    });
    const context = await browser.newContext({
      viewport,
      locale: 'zh-CN',
      reducedMotion: 'reduce',
    });
    await context.addInitScript(() =>
      Object.defineProperty(window, 'showOpenFilePicker', {configurable: true, value: undefined}),
    );
    const p = await context.newPage();
    p.setDefaultTimeout(45000);
    await p.goto(address);
    const chooser = p.waitForEvent('filechooser');
    await button(p, '打开项目').click();
    await (await chooser).setFiles(file);
    await p.locator('.spatial-canvas-host canvas').first().waitFor();
    await p.waitForFunction(() => window.__spatialDebug?.ready);
    await button(p, '适配视图').click();
    await p.waitForFunction(() => !window.__spatialDebug.snapshot().animating);
    await p.evaluate(() => document.fonts.ready.then(() => true));
    await p.waitForFunction(
      (total) =>
        window.__spatialDebug.diagnose().nodes.length === total &&
        document.querySelector('.spatial-label[data-visible=true]'),
      names.length,
    );
    await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
    await run(p);
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(temp, {recursive: true, force: true});
  }
}

module.exports = {withTopicMap};
