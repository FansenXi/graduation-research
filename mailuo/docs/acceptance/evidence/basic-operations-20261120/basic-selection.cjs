'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('D:/Grad/mailuo/_work/integration/mailuo-b0cc4a9-unpacked-check/mailuo/sw/node_modules/playwright-core');

const output = 'D:/Grad/mailuo/_work/integration/basic-editor-20261120';

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  try {
    await page.goto('http://127.0.0.1:5187/');
    await page.getByRole('button', { name: '新建工作区', exact: true }).click();
    await page.getByRole('button', { name: '新建类型', exact: true }).click();
    await page.getByLabel('类型名称', { exact: true }).fill('基础验收类型');
    await page.getByRole('button', { name: '创建记录类型', exact: true }).click();
    await page.locator('#field-name').fill('基础验收甲');
    await page.getByRole('button', { name: '创建新记录', exact: true }).click();
    await page.locator('#field-name').fill('基础验收乙');
    await page.getByRole('button', { name: '创建新记录', exact: true }).click();
    await page.getByRole('button', { name: '关闭编辑面板' }).click();
    await page.waitForFunction(() => {
      const d = window.__spatialDebug?.diagnose?.();
      return window.__spatialDebug?.ready && d?.nodes?.filter(n => n.kind === 'record' && n.frame?.visible).length === 2;
    });
    let nodes = await page.evaluate(() => window.__spatialDebug.diagnose().nodes.filter(n => n.kind === 'record' && n.frame?.visible));
    const host = page.locator('[data-spatial-host="1"]');
    await host.click({ position: { x: nodes[0].screen.x, y: nodes[0].screen.y } });
    await page.waitForFunction(id => window.__spatialDebug?.snapshot?.()?.selectedId === id, nodes[0].entityId);
    const first = await page.evaluate(() => ({ snapshot: window.__spatialDebug.snapshot(), nodes: window.__spatialDebug.diagnose().nodes }));
    await page.screenshot({ path: path.join(output, '06-single-select.png') });
    nodes = await page.evaluate(() => window.__spatialDebug.diagnose().nodes.filter(n => n.kind === 'record' && n.frame?.visible));
    const second = nodes.find(n => n.entityId !== first.snapshot.selectedId);
    await page.keyboard.down('Control');
    try { await host.click({ position: { x: second.screen.x, y: second.screen.y } }); }
    finally { await page.keyboard.up('Control'); }
    await page.waitForTimeout(400);
    const after = await page.evaluate(() => ({ snapshot: window.__spatialDebug.snapshot(), nodes: window.__spatialDebug.diagnose().nodes,
      selectionPanel: document.querySelector('[aria-label="选中节点操作"]')?.innerText || null }));
    await page.screenshot({ path: path.join(output, '07-control-click.png') });
    fs.writeFileSync(path.join(output, 'selection-observation.json'), JSON.stringify({ first, after }, null, 2));
    console.log(JSON.stringify({ firstSelected: first.snapshot.selectedId, secondClicked: second.entityId,
      selectedAfterControlClick: after.snapshot.selectedId, selectionPanel: after.selectionPanel,
      selectedNodeStates: after.nodes.map(n => ({ id: n.entityId, state: n.state })) }, null, 2));
  } catch (error) {
    await page.screenshot({ path: path.join(output, 'selection-test-error.png') }).catch(() => {});
    console.error(error.stack || String(error));
    process.exitCode = 1;
  } finally {
    await context.close();
    await browser.close();
  }
})();
