const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const button=(root,name)=>root.getByRole('button',{name,exact:true});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
  try{
    await page.goto(new URL('?renderer=3d',base).href);
    await button(page,'新建工作区').click();
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'记录').click();
    await page.getByPlaceholder('未命名节点').fill('验收甲');
    await button(page,'创建节点').click();
    await page.getByRole('status').filter({hasText:'已创建节点'}).waitFor();
    await page.locator('#field-name').fill('验收乙');
    await button(page,'创建新记录').click();
    await button(page,'关闭编辑面板').click();
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record'&&node.screen.inFront).length===2);
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    const pick=async index=>{
      const nodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(node=>node.kind==='record'&&node.screen.inFront));
      const bounds=await canvas.boundingBox(),node=nodes[index];
      await page.mouse.click(bounds.x+node.screen.x,bounds.y+node.screen.y);
    };
    await button(page,'连线').click();
    await pick(0);
    await page.getByRole('status').filter({hasText:'请选择同一图层中的终点'}).waitFor();
    await pick(1);
    await page.getByRole('status').filter({hasText:'已建立关系'}).waitFor();
    await button(page,'连线').click();
    await button(page,'编辑图层').click();
    const editor=page.getByRole('complementary',{name:'图层编辑器'});
    await editor.getByRole('button',{name:'新建图层',exact:true}).click();
    await editor.getByRole('textbox',{name:'新图层名称'}).fill('图层2');
    await button(editor,'添加图层').click();
    await button(editor,'保存图层').click();
    await editor.waitFor({state:'hidden'});
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await button(layers,'选择「图层0」').waitFor();
    await button(layers,'选择「图层2」').waitFor();
    await button(page,'保存到本地缓存').click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    const download=page.waitForEvent('download');
    await button(page,'导出 ZIP').click();
    const originalArchive=await(await download).path();
    const files=decodeZip(fs.readFileSync(originalArchive));
    const records=JSON.parse(files['records.json']),relations=JSON.parse(files['relations.json']);
    const view=JSON.parse(files['views.json'])[0],config=view.authoredDisplay;
    assert.deepEqual(records.map(item=>item.fields.name).sort(),['验收乙','验收甲']);
    assert.equal(relations.length,1);
    const first=config.layers.find(layer=>layer.name==='图层0');
    assert.equal(config.nodeDisplays.filter(node=>node.layerId===first.id).length,2);
    const line=config.relationDisplays.find(display=>display.layerId===first.id);
    assert.ok(line);assert.equal(line.branches.length,2);assert.equal(line.relationId,relations[0].id);
    const hub=JSON.stringify(['relation-display',view.id,line.id]);
    await button(layers,'隐藏「图层0」').click();
    await page.getByRole('status').filter({hasText:'已隐藏「图层0」'}).waitFor();
    await button(layers,'显示「图层0」').click();
    await page.getByRole('status').filter({hasText:'已显示「图层0」'}).waitFor();
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record').length===2&&
      window.__spatialDebug.diagnose().nodes.some(node=>node.renderId===id),hub);
    await page.reload();
    await button(layers,'选择「图层0」').waitFor();
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record').length===2&&
      window.__spatialDebug.diagnose().nodes.some(node=>node.renderId===id),hub);
    const previousUrl=page.url();
    const chooser=page.waitForEvent('filechooser');
    await button(page,'导入到新工作区').click();
    await(await chooser).setFiles({name:'layer-content-test.zip',mimeType:'application/zip',buffer:fs.readFileSync(originalArchive)});
    await page.waitForURL(url=>url.href!==previousUrl);
    assert.notEqual(page.url(),previousUrl,'reopening must create a different workspace');
    await button(layers,'选择「图层0」').waitFor();
    await button(layers,'选择「图层2」').waitFor();
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.kind==='record').length===2&&
      window.__spatialDebug.diagnose().nodes.some(node=>node.renderId===id),hub);
    const reopened=page.waitForEvent('download');
    await button(page,'导出 ZIP').click();
    const reopenedFiles=decodeZip(fs.readFileSync(await(await reopened).path()));
    assert.deepEqual(JSON.parse(reopenedFiles['records.json']),records);
    assert.deepEqual(JSON.parse(reopenedFiles['relations.json']),relations);
    assert.deepEqual(JSON.parse(reopenedFiles['views.json'])[0].authoredDisplay,config);
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'blank-project-two-layers.png')});
    }
    console.log('PASS blank workspace, graphical connection, layer visibility, cache reload and ZIP reopen');
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
