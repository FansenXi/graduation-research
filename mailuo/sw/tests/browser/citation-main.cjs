'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:8199/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const graph=require('../fixtures/authored-view-two-layers.json');
const sample=require('../../apps/web-react/public/samples/citation-review-v2.json');
const versioned={...graph,formatVersion:'0.5.2',exchange:sample.exchange,
  sources:[...graph.sources,...sample.sources],sourceVersions:sample.sourceVersions,
  citations:sample.citations.map(citation=>({...citation,target:{kind:'relation',id:graph.relations[0].id}}))};
const viewId=graph.views[0].id;
const hub=JSON.stringify(['relation-display',viewId,'display:letter:people']);
const node=JSON.stringify(['node-display',viewId,'node:b:people']);

async function openRelation(page){
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  await canvas.waitFor();
  await page.waitForFunction(ids=>{
    const nodes=window.__spatialDebug?.diagnose()?.nodes;
    return ids.every(id=>nodes?.some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront));
  },[hub,node]);
  const [a,b]=await page.evaluate(async ids=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const nodes=window.__spatialDebug.diagnose().nodes;
    return ids.map(id=>nodes.find(node=>node.renderId===id).screen);
  },[hub,node]);
  const bounds=await canvas.boundingBox();
  await page.mouse.click(bounds.x+(a.x+b.x)/2,bounds.y+(a.y+b.y)/2);
  await page.getByRole('region',{name:'选中关系'}).waitFor();
}

async function verifySourceVersionCopy(browser,decodePackArchiveV2){
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  try{
    await page.goto(new URL('?renderer=3d',origin).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(graph)),
    });
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    const sourceTool=page.getByRole('button',{name:'来源',exact:true});
    await sourceTool.click();
    await page.getByLabel('来源标题',{exact:true}).fill('辨识版本的试验材料');
    await page.getByLabel('链接或档案定位',{exact:true}).fill('合成档案 第 8 页');
    await page.getByRole('button',{name:'保存来源',exact:true}).click();
    await page.getByText('启用来源正文与引文核对',{exact:true}).click();
    await Promise.all([page.waitForURL(url=>url.searchParams.has('workspace')),
      page.getByRole('button',{name:'创建支持来源版本的副本'}).click()]);
    await sourceTool.click();
    await page.getByText('辨识版本的试验材料',{exact:true}).click();
    const versions=page.getByRole('region',{name:'来源正文版本'});
    await versions.getByRole('button',{name:'添加正文版本'}).click();
    await versions.getByRole('button',{name:'添加页面'}).click();
    await versions.getByLabel('版本名称').fill('转录初稿');
    await versions.getByLabel('页面名称').fill('第 8 页');
    await versions.getByLabel('正文',{exact:true}).fill('试验记述\n另一段');
    await versions.getByRole('button',{name:'保存正文版本'}).click();
    await versions.getByText('转录初稿 · 第 8 页',{exact:true}).waitFor();

    await versions.getByRole('button',{name:'添加正文版本'}).click();
    assert.equal(await versions.getByLabel('页面名称').inputValue(),'第 8 页');
    await versions.getByLabel('版本名称').fill('核对二版');
    await versions.getByLabel('正文',{exact:true}).fill('另一段\n试验记述');
    await versions.getByRole('button',{name:'保存正文版本'}).click();
    await versions.getByText('核对二版 · 第 8 页',{exact:true}).waitFor();
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await page.getByRole('status').filter({hasText:'会影响已经登记的引文或正文版本'}).waitFor();
    const downloading=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const download=await downloading;
    const result=(await decodePackArchiveV2(fs.readFileSync(await download.path()))).raw;
    assert.deepEqual(result.relations,graph.relations);
    assert.equal(result.sourceVersions.length,2);
    const [first,second]=result.sourceVersions;
    assert.equal(first.pages[0].text,'试验记述\n另一段');
    assert.equal(second.pages[0].pageId,first.pages[0].pageId);
    assert.equal(second.pages[0].text,'另一段\n试验记述');
    if(evidence)await page.screenshot({path:path.join(evidence,'citation-source-versions.png')});

    await page.getByRole('button',{name:'关闭编辑面板'}).click();
    await page.getByRole('button',{name:'返回工作区首页'}).click();
    const workspaces=page.getByRole('region',{name:'已保存的工作区'});
    await workspaces.getByRole('link',{name:'工作区副本 · 来源正文与引文',exact:true}).waitFor();
    await workspaces.getByRole('link',{name:'legacy',exact:true}).click();
    await sourceTool.click();
    await page.getByText('启用来源正文与引文核对',{exact:true}).waitFor();
    assert.equal(await page.getByRole('region',{name:'来源正文版本'}).count(),0);
  }finally{await page.close();}
}

async function main(){
  const {decodePackArchiveV2}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    await page.goto(new URL('?renderer=3d',origin).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name:'versioned.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(versioned)),
    });
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    await openRelation(page);
    const reader=page.getByRole('region',{name:'引用与版本证据'});
    const citation=reader.locator('[data-citation-id="c1"]');
    await citation.getByText('需重新定位',{exact:true}).waitFor();
    assert.equal(await citation.locator('.citation-target mark').count(),0);
    assert.equal(await citation.getByText('c1',{exact:true}).isVisible(),false);
    await citation.getByRole('button',{name:'查看旧版依据'}).click();
    assert.equal(await citation.locator('[data-old-citation-highlight="c1"]').textContent(),'甲段');
    if(evidence){
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,'citation-main-mismatch.png')});
    }
    await citation.getByRole('button',{name:'确认新位置 · 候选 1'}).click();
    await citation.getByText('摘录与正文一致',{exact:true}).waitFor();
    await citation.getByText('已确认绑定位置',{exact:true}).waitFor();
    assert.equal(await citation.locator('[data-citation-highlight="c1"]').textContent(),'甲段');
    await page.getByRole('region',{name:'当前关系线'}).getByText('人物',{exact:true}).waitFor();
    await reader.getByText('登记引文',{exact:true}).click();
    await reader.getByRole('textbox',{name:'引文摘录'}).fill('乙段');
    await reader.getByRole('button',{name:'引用此处 · 候选 1'}).click();
    const newCitation=reader.locator('[data-citation-id]').nth(1);
    await newCitation.getByText('待人工确认',{exact:true}).waitFor();
    await newCitation.getByRole('button',{name:'确认当前定位',exact:true}).click();
    await newCitation.getByText('已确认绑定位置',{exact:true}).waitFor();
    const downloading=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const download=await downloading;
    const exported=(await decodePackArchiveV2(fs.readFileSync(await download.path()))).raw;
    assert.deepEqual(exported.records,versioned.records);
    assert.deepEqual(exported.relations,versioned.relations);
    assert.deepEqual(exported.sourceVersions,versioned.sourceVersions);
    assert.equal(exported.citations[0].locator.versionId,'v2');
    assert.equal(exported.citations[0].originalLocator.versionId,'v1');
    assert.equal(exported.citations[0].history[0].versionId,'v1');
    assert.deepEqual(exported.citations[1].locator.range,{start:0,end:2});
    assert.equal(exported.citations[1].status,'verified');
    assert.equal(exported.citations[1].history?.length??0,0);
    await page.reload();
    await openRelation(page);
    await citation.getByText('摘录与正文一致',{exact:true}).waitFor();
    assert.equal(await reader.locator('[data-citation-id]').count(),2);
    await verifySourceVersionCopy(browser,decodePackArchiveV2);
    console.log('PASS main workspace: select line, verify changed text, keep old evidence, add quotation, reload and export');
    console.log('PASS separate V2 copy, named source versions, replay guard and original workspace');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
