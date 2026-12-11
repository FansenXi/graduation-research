'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const sample=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const base={...sample,id:'fixture:first-a-r1-mode'};
const url=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';

async function open(page,buffer,name){
  await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name,mimeType:'application/json',buffer});
  const confirm=page.getByRole('dialog',{name:'导入工作区副本'});
  await confirm.waitFor();
  await confirm.getByRole('button',{name:'导入副本',exact:true}).click();
  await page.getByRole('button',{name:'下载副本',exact:true}).waitFor({timeout:20000});
}

async function mode(page){
  const panel=page.getByRole('complementary',{name:'图层编辑器'});
  if(!(await panel.isVisible())){
    await page.getByRole('button',{name:'编辑图层',exact:true}).click();
    await panel.waitFor();
  }
  await panel.getByLabel('正在编辑的图层').selectOption('layer:letters');
  return panel;
}

(async()=>{
  const {decodeProject}=await import('../../dist/project-files/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(url);
    await open(page,Buffer.from(JSON.stringify(base)),'first-a-r1.json');
    let panel=await mode(page);
    const checkbox=panel.getByRole('checkbox',{name:'自动排布'});
    assert.equal(await checkbox.isChecked(),false);

    await checkbox.click();
    let dialog=page.getByRole('dialog',{name:'启用自动排布'});
    await dialog.waitFor();
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await checkbox.isChecked(),false);

    await checkbox.click();
    dialog=page.getByRole('dialog',{name:'启用自动排布'});
    await dialog.waitFor();
    await dialog.getByRole('button',{name:'启用自动排布',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('input[type=checkbox][name="自动排布"]')?.checked===true||[...document.querySelectorAll('label')].some(label=>label.textContent?.includes('自动排布')&&label.querySelector('input')?.checked));
    assert.deepEqual(errors,[]);

    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('label')].some(label=>label.textContent?.includes('自动排布')&&label.querySelector('input')?.checked===false));
    await page.getByRole('button',{name:'重做',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('label')].some(label=>label.textContent?.includes('自动排布')&&label.querySelector('input')?.checked));

    await page.getByRole('button',{name:'项目文件',exact:true}).click();
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'下载项目副本',exact:true}).click();
    const file=await download;
    const bytes=fs.readFileSync(await file.path());
    const decoded=await decodeProject(bytes);
    const layer=decoded.workspace.views[0].authoredDisplay.layers.find(item=>item.id==='layer:letters');
    assert.equal(layer.mailuoLayoutMode,'auto');
    const display=decoded.workspace.views[0].authoredDisplay.nodeDisplays.find(item=>item.layerId==='layer:letters');
    assert.equal(display.position,undefined);

    await open(page,bytes,'first-a-r1-saved.mlproj');
    panel=await mode(page);
    assert.equal(await panel.getByRole('checkbox',{name:'自动排布'}).isChecked(),true);
    console.log('PASS firstA R1 layer mode cancel/confirm/undo/redo/save-reopen',JSON.stringify({errors}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
