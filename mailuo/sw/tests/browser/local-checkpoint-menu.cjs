'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:8799';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const graph=require('../fixtures/authored-view-two-layers.json');
const citations=require('../../apps/web-react/public/samples/citation-review-v2.json');
const fixture={...structuredClone(graph),formatVersion:'0.5.2',exchange:citations.exchange,
  sources:[...graph.sources,...citations.sources],sourceVersions:citations.sourceVersions,
  citations:citations.citations.map(citation=>({...citation,target:{kind:'relation',id:graph.relations[0].id}}))};
fixture.schema.recordTypes[0].fields[0].label='名称';

async function run(){
  const {decodePackArchiveV2}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(origin);
    await page.locator('input[accept=".json,.zip"]').setInputFiles({
      name:'独立快照测试.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture)),
    });
    await page.waitForURL(url=>url.searchParams.has('workspace'));
    const original=page.url();
    const buttons=name=>page.getByRole('button',{name,exact:true});
    const form=page.getByRole('complementary',{name:'研究编辑器'});
    const menu=page.getByRole('region',{name:'版本快照'});
    async function edit(before,after){
      await page.getByRole('textbox',{name:'搜索知识对象'}).fill(before);
      await buttons(before).click();
      await buttons('编辑记录').click();
      await form.getByLabel('名称').fill(after);
      await buttons('更新当前记录').click();
      await buttons('关闭编辑面板').click();
    }
    async function download(workspacePage=page){
      const ready=workspacePage.waitForEvent('download');
      await workspacePage.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      const file=await ready;
      return (await decodePackArchiveV2(fs.readFileSync(await file.path()))).raw;
    }
    await edit('甲','甲 · 首次校订');
    await buttons('版本快照').click();
    await menu.getByLabel('快照名称').fill('首次校订稿');
    await menu.getByRole('button',{name:'保存命名快照'}).click();
    await menu.getByText('已保存「首次校订稿」').waitFor();
    const checkpointFile=page.waitForEvent('download');
    await menu.getByRole('button',{name:'导出快照 首次校订稿'}).click();
    const exported=fs.readFileSync(await (await checkpointFile).path());
    await buttons('版本快照').click();
    await edit('甲 · 首次校订','甲 · 二次校订');
    await buttons('版本快照').click();
    await menu.getByRole('button',{name:'预览恢复 首次校订稿',exact:true}).click();
    await menu.getByText(/将从.*创建新工作区/).waitFor();
    await menu.getByText(/记录.*修改 1/).waitFor();
    if(evidence){
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,'local-checkpoint-preview.png')});
    }
    await menu.getByRole('button',{name:'恢复到新工作区'}).click();
    const [restoredPage]=await Promise.all([page.context().waitForEvent('page'),
      menu.getByRole('link',{name:'打开恢复的工作区（新标签页）'}).click()]);
    assert.equal(page.url(),original);
    const restored=await download(restoredPage);
    assert.equal(restored.records[0].fields.name,'甲 · 首次校订');
    assert.deepEqual(restored.relations,fixture.relations);
    assert.deepEqual(restored.views,fixture.views);
    assert.deepEqual(restored.citations,fixture.citations);
    assert.deepEqual(restored.sourceVersions,fixture.sourceVersions);
    await restoredPage.getByRole('button',{name:'撤销',exact:true}).click();
    assert.equal((await download(restoredPage)).records[0].fields.name,'甲');
    await restoredPage.getByRole('button',{name:'重做',exact:true}).click();
    assert.equal((await download(restoredPage)).records[0].fields.name,'甲 · 首次校订');
    await restoredPage.getByRole('button',{name:'返回工作区首页',exact:true}).click();
    const workspaces=restoredPage.getByRole('region',{name:'已保存的工作区'});
    await workspaces.getByRole('link',{name:'首次校订稿（恢复）',exact:true}).waitFor();
    await workspaces.getByRole('link',{name:'独立快照测试',exact:true}).click();
    assert.equal((await download(restoredPage)).records[0].fields.name,'甲 · 二次校订');
    await menu.getByRole('button',{name:'预览恢复 恢复前 · 首次校订稿',exact:true}).waitFor();
    await menu.getByLabel('选择快照文件',{exact:true}).setInputFiles({name:'首稿.zip',mimeType:'application/zip',buffer:exported});
    await menu.getByText('已导入「首次校订稿」').waitFor();
    console.log('PASS named local snapshots, precise preview, separate restore, undo/redo, original and recovery, artifact import');
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
