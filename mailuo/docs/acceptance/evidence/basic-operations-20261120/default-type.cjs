'use strict';
const { chromium } = require('D:/Grad/mailuo/_work/integration/mailuo-b0cc4a9-unpacked-check/mailuo/sw/node_modules/playwright-core');

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:5187/');
    await page.getByRole('button', { name: '新建工作区', exact: true }).click();
    await page.getByRole('button', { name: '记录', exact: true }).click();
    await page.getByRole('button', { name: '创建新记录', exact: true }).click();
    const status = page.getByRole('status');
    await status.filter({ hasText: '先选择记录类型' }).waitFor();
    await page.screenshot({ path: 'D:/Grad/mailuo/_work/integration/basic-editor-20261120/00-node-without-type.png' });
    console.log('Observed GUI: ' + await status.innerText());
  } catch (error) {
    console.error(error.stack || String(error));
    process.exitCode = 1;
  } finally { await context.close(); await browser.close(); }
})();
