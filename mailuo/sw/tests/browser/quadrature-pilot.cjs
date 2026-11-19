const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');

const evidence=path.resolve(process.env.MAILUO_BROWSER_EVIDENCE || '.quadrature-evidence');
const input=process.env.MAILUO_QUADRATURE_WORKSPACE;
const contextId='context:quadrature-pilot';
const base=process.env.MAILUO_BASE_URL || 'http://127.0.0.1:5173/';

async function capture(page,name){
  await page.screenshot({path:path.join(evidence,name+'.png')});
}

async function upload(page,file){
  await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(file);
  await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
}

async function run(){
  if(!input)throw new Error('Set MAILUO_QUADRATURE_WORKSPACE to the generated workspace JSON.');
  const initial=JSON.parse(fs.readFileSync(input,'utf8'));
  assert.deepEqual(initial.contexts.map(document=>document.context.id),[contextId]);
  const resultId='qp:result:four-thirds';
  assert.equal(initial.records.filter(record=>record.id===resultId).length,1);
  for(const proposition of ['p17','p24']){
    const edge=initial.relations.find(relation=>relation.id===`qp:rel:${proposition}-result`);
    assert.deepEqual(edge?.roles,{source:[`qp:${proposition}`],target:[resultId]});
    assert.ok(edge.fields.evidence[0].locator);
  }
  assert.equal(initial.relations.find(relation=>relation.id==='qp:rel:p24-p20cor')?.fields.status,'inference');
  fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const newPage=async()=>await (await browser.newContext({
    viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,
  })).newPage();
  try{
    const page=await newPage();
    await page.goto(base);
    await upload(page,input);
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('阿基米德求积');
    await page.getByRole('button',{name:'阿基米德求积',exact:true}).click();
    await page.getByRole('button',{name:'进入专题：阿基米德《抛物线求积》试读',exact:true}).click();
    const before=await page.getByText('版本 1 · 脉络 · 抛物线求积试读',{exact:true}).count();
    assert.equal(before,1);

    await page.getByRole('button',{name:'编辑专题',exact:true}).click();
    const names=page.getByRole('textbox',{name:'路径名称',exact:true});
    const previous=await names.nth(1).inputValue();
    const unaffected=await names.nth(2).inputValue();
    await names.nth(1).fill('第一条论证 · 验收');
    const move=page.getByRole('button',{name:'上移阅读步骤 2',exact:true}).nth(1);
    await move.click();
    await page.getByRole('button',{name:'保存专题',exact:true}).click();
    await page.getByText('第一条论证 · 验收',{exact:true}).waitFor();
    await capture(page,'01-path-revision');

    await page.getByRole('button',{name:'查看「从力学论证到切线三角形换算」',exact:true}).click();
    const canvas=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.move(canvas.x+canvas.width*.32,canvas.y+canvas.height*.52);
    await page.mouse.wheel(0,-320);
    const claim=page.getByLabel('证据定位',{exact:true}).filter({hasText:/246/}).first();
    await claim.waitFor();
    assert.ok((await claim.innerText()).trim().length>4);
    await page.getByRole('button',{name:/^命题 17 ·/}).first().click();
    await claim.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>{
      const snapshot=window.__spatialDebug?.snapshot();
      return snapshot?.selectedId==='qp:p17'&&!snapshot.animating;
    });
    const diagnostic=await page.evaluate(()=>{
      const debug=window.__spatialDebug;
      const nodes=debug?.diagnose()?.nodes.filter(node=>node.entityId?.startsWith('qp:'))??[];
      return {snapshot:debug?.snapshot(),nodes:nodes.map(({entityId,frame,screen})=>({entityId,frame,screen}))};
    });
    assert.ok(new Set(diagnostic.nodes.map(node=>node.frame?.position.join(','))).size>1,
      'Quadrature nodes must have distinct spatial positions');
    fs.writeFileSync(path.join(evidence,'desktop-view.json'),JSON.stringify(diagnostic,null,2));
    await capture(page,'02-evidence');

    await page.getByRole('button',{name:'撤销专题编辑',exact:true}).click();
    await page.getByText(previous,{exact:true}).waitFor();
    await page.getByText(unaffected,{exact:true}).waitFor();
    assert.equal(await page.getByText('第一条论证 · 验收',{exact:true}).count(),0);
    await capture(page,'03-path-undo');
    const downloaded=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const artifact=await downloaded;
    const recovered=path.join(evidence,'quadrature-roundtrip.zip');
    await artifact.saveAs(recovered);
    assert.ok(fs.statSync(recovered).size>1000);
    const restored=await newPage();
    await restored.goto(base);
    await upload(restored,recovered);
    await restored.getByRole('button',{name:'研究语境',exact:true}).click();
    await restored.getByLabel('专题',{exact:true}).selectOption(contextId);
    await restored.getByText(previous,{exact:true}).waitFor();
    await capture(restored,'04-roundtrip');
    console.log('PASS default desktop import, reading path edit, source locator, undo and ZIP round trip');
  }finally{
    await browser.close();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
