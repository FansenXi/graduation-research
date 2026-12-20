'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const sample=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const base={...sample,id:'fixture:construct-layers',records:[
  ...sample.records,{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
],views:[{id:'view:constructed',label:'研究者观察',positions:{}}]};
const url=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const {prepareWorkspaceBatch}=await import('../../dist/workspace-commands/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const failures=[];
    page.on('pageerror',error=>failures.push(String(error)));
    await page.goto(new URL('?renderer=3d',url).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name:'base.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(base)),
    });
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    const originalCanvas=await page.locator('.spatial-canvas-host canvas').first().elementHandle();
    await page.getByRole('button',{name:'编辑图层',exact:true}).click();
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    assert.equal(await panel.getByRole('combobox',{name:'正在编辑的图层'}).locator('option:checked').innerText(),'图层0');
    await panel.getByRole('button',{name:'删除图层',exact:true}).click();
    await panel.getByRole('button',{name:'确认移除图层',exact:true}).click();
    async function layer(name){
      if(!await panel.getByRole('textbox',{name:'新图层名称',exact:true}).isVisible())await panel.getByRole('button',{name:'新建图层',exact:true}).click();
      await panel.getByRole('textbox',{name:'新图层名称',exact:true}).fill(name);
      await panel.getByRole('button',{name:'添加图层',exact:true}).click();
    }
    const chooseObject=panel.getByRole('combobox',{name:/^引用已有记录/});
    async function addObject(id,x,y){
      await chooseObject.selectOption(id);
      await panel.getByRole('button',{name:'添加节点',exact:true}).click();
      await panel.getByRole('spinbutton',{name:'横坐标',exact:true}).fill(String(x));
      await panel.getByRole('spinbutton',{name:'纵坐标',exact:true}).fill(String(y));
      await panel.getByRole('button',{name:'固定此显示',exact:true}).click();
    }
    await layer('往来');
    await addObject('person:a',-140,0);
    await addObject('person:b',140,0);
    await addObject('person:c',-230,95);
    await layer('工艺');
    await addObject('person:a',-140,180);
    await addObject('person:b',140,180);
    const selectRelation=panel.getByRole('combobox',{name:/^引用已有关系/});
    await selectRelation.selectOption('relation:letter');
    await panel.getByRole('combobox',{name:/^发件人 · 甲/}).selectOption({label:'工艺 · 甲'});
    await panel.getByRole('combobox',{name:/^收件人 · 乙/}).selectOption({label:'往来 · 乙'});
    await panel.getByRole('button',{name:'添加连线',exact:true}).click();

    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(){
        IDBObjectStore.prototype.put=put;throw new DOMException('作者视图写入测试失败','QuotaExceededError');
      };
    });
    const save=panel.getByRole('button',{name:'保存图层',exact:true});
    await save.click();
    await panel.getByRole('alert').filter({hasText:'作者视图写入测试失败'}).waitFor();
    assert.equal(await panel.getByRole('combobox',{name:/^正在编辑的图层/}).locator('option:checked').innerText(),'工艺');
    assert.equal(await page.getByLabel('当前视图图层').count(),0);
    await save.click();
    try{await page.getByRole('status').filter({hasText:'已保存图层'}).waitFor({timeout:6500});}
    catch(error){
      console.error({failures,alerts:await page.getByRole('alert').allTextContents(),status:await page.getByRole('status').allTextContents()});
      throw error;
    }
    await panel.waitFor({state:'hidden'});
    try{await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.filter(node=>node.entityId).length===5);}
    catch(error){
      console.error('layer render diagnostics',JSON.stringify(await page.evaluate(()=>({nodes:window.__spatialDebug?.diagnose()?.nodes.map(node=>({renderId:node.renderId,entityId:node.entityId,layerId:node.layerId,visible:node.frame?.visible})),alerts:[...document.querySelectorAll('[role=alert]')].map(item=>item.textContent)}))));
      throw error;
    }
    assert.equal(await originalCanvas.evaluate(element=>element===document.querySelector('.spatial-canvas-host canvas')),true,
      'authoring should keep the live WebGL canvas');

    async function archive(){
      const pending=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      return decodeZip(fs.readFileSync(await (await pending).path()));
    }
    const files=await archive();
    const view=JSON.parse(files['views.json'])[0],display=view.authoredDisplay;
    const expectedDisplays=display.nodeDisplays.map(item=>JSON.stringify(['node-display',view.id,item.id])).sort();
    const renderedDisplays=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(node=>node.entityId).map(node=>node.renderId).sort());
    assert.deepEqual(renderedDisplays,expectedDisplays,'every saved node display must be rendered exactly once');
    assert.deepEqual(display.layers.map(item=>item.name),['往来','工艺']);
    assert.equal(display.relationDisplays[0].relationId,'relation:letter');
    const target=display.relationDisplays[0].branches.find(branch=>branch.role==='recipient');
    const targetDisplay=display.nodeDisplays.find(node=>node.id===target.nodeDisplayId);
    assert.equal(targetDisplay.layerId,display.layers[0].id);
    assert.deepEqual(targetDisplay.position,{x:140,y:0});
    assert.deepEqual(JSON.parse(files['records.json']),base.records);
    assert.deepEqual(JSON.parse(files['relations.json']),base.relations);
    assert.deepEqual(JSON.parse(files['sources.json']),base.sources);
    const expected=prepareWorkspaceBatch(base,[{type:'view.edit',viewId:'view:constructed',
      operations:[{type:'view.setting',key:'authoredDisplay',value:display}]}]);
    assert.deepEqual(view,expected.workspace.views[0]);
    await page.reload();
    const layerControls=page.getByRole('group',{name:'当前视图图层'});
    await layerControls.getByRole('button',{name:'选择「工艺」',exact:true}).waitFor();
    const correspondence=layerControls.getByRole('button',{name:/^(显示|隐藏)「往来」$/});
    await correspondence.click();
    await page.getByRole('status').filter({hasText:'已隐藏「往来」'}).waitFor();
    await page.waitForFunction(()=>{
      const spatial=window.__spatialDebug;
      return spatial?.diagnose()?.nodes.some(node=>node.entityId==='person:a')&&
        !spatial.diagnose().nodes.some(node=>node.entityId==='person:c')&&!spatial.snapshot()?.animating;
    });
    const hidden=await archive();
    const pose=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('丙');
    const result=page.getByRole('button',{name:'丙',exact:true});
    assert.match(await result.innerText(),/已隐藏在「往来」图层/);
    await result.click();
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.entityId==='person:c'&&node.frame?.visible));
    assert.equal(await correspondence.getAttribute('aria-pressed'),'false');
    assert.deepEqual(await archive(),hidden);
    await page.getByRole('button',{name:'返回原视图',exact:true}).click();
    await page.waitForFunction(()=>!window.__spatialDebug?.diagnose()?.nodes.some(node=>node.entityId==='person:c'));
    const restored=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
    assert.deepEqual(restored.target,pose.target);
    assert.deepEqual(await archive(),hidden);
    console.log('PASS authored layer creation, cross-layer binding, rollback, reload and nonpersistent hidden layer reveal');
  }finally{
    await browser.close();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
