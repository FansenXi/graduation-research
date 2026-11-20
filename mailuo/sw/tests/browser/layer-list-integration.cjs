'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const fixture=path.resolve(__dirname,'../fixtures/authored-view-two-layers.json');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of ['2d','3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      page.setDefaultTimeout(5000);
      try{
        if(renderer==='2d')await page.addInitScript(()=>{
          const fillText=CanvasRenderingContext2D.prototype.fillText;
          CanvasRenderingContext2D.prototype.fillText=function(...args){
            if(this.canvas.dataset.atlasCanvas){
              const matrix=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
              window.__layerTestCamera={x:matrix.e/ratio,y:matrix.f/ratio,scale:matrix.a/ratio};
            }
            return fillText.apply(this,args);
          };
        });
        await page.goto(new URL(`?renderer=${renderer}`,base).href);
        await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(fixture);
        await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
        const list=page.getByRole('complementary',{name:'图层列表'});
        await list.getByRole('button',{name:'选择「通信」'}).waitFor();
        await list.getByRole('button',{name:'选择「人物」'}).waitFor();
        await list.getByRole('button',{name:'查看「通信」的节点和关系'}).click();
        const contents=list.getByRole('region',{name:'「通信」的节点和关系'});
        await contents.getByText('甲',{exact:true}).waitFor();
        await contents.getByText('乙',{exact:true}).waitFor();
        await contents.getByText('通信别名',{exact:true}).waitFor();
        await list.getByRole('button',{name:'选择「人物」'}).click();
        assert.equal(await list.getByRole('button',{name:'选择「人物」'}).getAttribute('aria-pressed'),'true');
        await page.getByRole('button',{name:'记录',exact:true}).click();
        assert.equal(await page.getByLabel('新内容所属图层').locator('option:checked').textContent(),'人物');
        await page.getByLabel('新内容所属图层').selectOption({label:'通信'});
        assert.equal(await list.getByRole('button',{name:'选择「通信」'}).getAttribute('aria-pressed'),'true');
        await page.getByLabel('新内容所属图层').selectOption({label:'人物'});
        assert.equal(await list.getByRole('button',{name:'选择「人物」'}).getAttribute('aria-pressed'),'true');
        await page.getByRole('button',{name:'关闭编辑面板'}).click();
        await list.getByRole('button',{name:'编辑「人物」的名称和定义'}).click();
        const editor=page.getByRole('complementary',{name:'图层编辑器'});
        assert.equal(await editor.getByLabel('正在编辑的图层').locator('option:checked').textContent(),'人物');
        await editor.getByRole('button',{name:'取消',exact:true}).click();
        await list.getByRole('button',{name:'隐藏「通信」'}).click();
        await list.getByRole('button',{name:'显示「通信」'}).waitFor();
        assert.equal(await list.getByRole('button',{name:'选择「人物」'}).getAttribute('aria-pressed'),'true');
        await list.getByRole('button',{name:'显示「通信」'}).click();
        await list.getByRole('button',{name:'隐藏「通信」'}).waitFor();
        await list.getByRole('button',{name:'隐藏「人物」'}).click();
        await list.getByRole('button',{name:'显示「人物」'}).waitFor();
        if(renderer==='3d')await page.waitForFunction(()=>!window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId==='["node-display","view:layers","node:a:people"]'));
        await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'画布建点',exact:true}).click();
        await page.getByRole('status').filter({hasText:'目标图层已隐藏，请先显示图层'}).waitFor();
        assert.equal(await page.getByRole('button',{name:'画布建点',exact:true}).getAttribute('aria-pressed'),'false');
        await list.getByRole('button',{name:'显示「人物」'}).click();
        await list.getByRole('button',{name:'隐藏「人物」'}).waitFor();
        await list.getByRole('button',{name:'上移「人物」'}).click();
        await page.getByRole('status').filter({hasText:'已调整「人物」的顺序'}).waitFor();
        assert.deepEqual(await list.locator('.authoring-layer-list__name').allTextContents(),['人物','通信']);
        await list.getByRole('button',{name:'下移「人物」'}).click();
        await page.waitForFunction(()=>[...document.querySelectorAll('.authoring-layer-list__name')].map(item=>item.textContent).join('|')==='通信|人物');
        assert.deepEqual(await list.locator('.authoring-layer-list__name').allTextContents(),['通信','人物']);
        if(renderer==='3d'){
          await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId==='["node-display","view:layers","node:a:people"]'));
          const canvas=page.locator('.spatial-canvas-host canvas').first(),bounds=await canvas.boundingBox();
          const before=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
          await page.mouse.move(bounds.x+bounds.width*.45,bounds.y+bounds.height*.45);
          await page.mouse.down();
          await page.mouse.move(bounds.x+bounds.width*.52,bounds.y+bounds.height*.5,{steps:8});
          await page.mouse.up();
          await page.waitForFunction(previous=>window.__spatialDebug.snapshot().camera.target.some((value,index)=>Math.abs(value-previous[index])>.01),before);
          const cached=await page.evaluate(()=>window.__spatialDebug.snapshot().camera.target);
          await list.getByRole('button',{name:'选择「通信」'}).click();
          await page.waitForFunction(previous=>window.__spatialDebug.snapshot().camera.target.some((value,index)=>Math.abs(value-previous[index])>.01),cached);
          await list.getByRole('button',{name:'选择「人物」'}).click();
          await page.waitForFunction(expected=>window.__spatialDebug.snapshot().camera.target.every((value,index)=>Math.abs(value-expected[index])<.01),cached);
        }else{
          const canvas=page.locator('canvas.atlas-canvas'),bounds=await canvas.boundingBox();
          const before=await page.evaluate(()=>window.__layerTestCamera);
          await page.mouse.move(bounds.x+bounds.width*.45,bounds.y+bounds.height*.45);
          await page.mouse.down();
          await page.mouse.move(bounds.x+bounds.width*.52,bounds.y+bounds.height*.5,{steps:8});
          await page.mouse.up();
          await page.waitForFunction(previous=>Math.abs(window.__layerTestCamera.x-previous.x)>.01,before);
          const cached=await page.evaluate(()=>window.__layerTestCamera);
          await list.getByRole('button',{name:'选择「通信」'}).click();
          await page.waitForFunction(previous=>Math.abs(window.__layerTestCamera.x-previous.x)>.01,cached);
          await list.getByRole('button',{name:'选择「人物」'}).click();
          await page.waitForFunction(expected=>['x','y','scale'].every(key=>Math.abs(window.__layerTestCamera[key]-expected[key])<.01),cached);
        }
        if(process.env.MAILUO_BROWSER_EVIDENCE){
          fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
          await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,`layer-list-${renderer}.png`)});
        }
      }finally{await page.close();}
    }
    console.log('PASS current-layer choice, readable layer contents, editor target and independent visibility in 2D/3D');
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
