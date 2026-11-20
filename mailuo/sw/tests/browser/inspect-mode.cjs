'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:8599';
const production=process.env.MAILUO_PRODUCTION_URL;
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const fixture=path.join(__dirname,'../fixtures/authored-view-two-layers.json');

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of ['2d','3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      await page.addInitScript(()=>{
        window.open=url=>{window.__inspectDraft=url;return null;};
        const original=CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText=function(...args){
          if(this.canvas.dataset.atlasCanvas){
            const m=this.getTransform(),ratio=Math.min(2,devicePixelRatio||1);
            window.__inspectProjectedPoint={x:(m.e+10*m.a)/ratio,y:(m.f+20*m.a)/ratio};
          }
          return original.apply(this,args);
        };
      });
      await page.goto(new URL(`?renderer=${renderer}`,origin).href);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(fixture);
      await page.getByRole('group',{name:'当前视图图层'}).waitFor();
      await page.getByRole('button',{name:'诊断模式',exact:true}).click();
      const inspect=page.getByRole('complementary',{name:'画布诊断'});
      await inspect.getByText('选择画布上的节点或关系线。').waitFor();
      const point=await page.waitForFunction(renderer=>{
        if(renderer==='2d')return window.__inspectProjectedPoint;
        const node=window.__spatialDebug?.diagnose()?.nodes.find(item=>item.renderId==='["node-display","view:layers","node:a:letters"]');
        return node?.frame?.weight>.99?node.screen:false;
      },renderer).then(handle=>handle.jsonValue());
      const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
      const bounds=await canvas.boundingBox();
      await page.mouse.click(bounds.x+point.x,bounds.y+point.y);
      await inspect.getByText('person:a',{exact:true}).waitFor();
      await inspect.getByRole('combobox').selectOption({label:'布局或跨层位置'});
      await inspect.getByLabel('观察到的现象',{exact:true}).fill('左侧的节点靠近连线。');
      await inspect.getByLabel('复现操作',{exact:true}).fill('打开通信图层，单击甲。');
      let pending=page.waitForEvent('download');
      await inspect.getByRole('button',{name:'下载诊断 JSON'}).click();
      const payload=JSON.parse(fs.readFileSync(await (await pending).path(),'utf8'));
      assert.equal(payload.recordId,'person:a');
      assert.equal(payload.nodeDisplayId,'node:a:letters');
      assert.equal(payload.viewId,'view:layers');
      assert.equal(payload.layout.layer,'通信');
      assert.deepEqual(payload.layout.position,{x:10,y:20});
      assert.equal(payload.renderer,renderer);
      assert.ok(Number.isFinite(payload.zoom)&&payload.zoom>0);
      assert.ok(payload.camera);
      assert.deepEqual(payload.relations.map(item=>item.sourceIds),[['source:letter']]);

      pending=page.waitForEvent('download');
      await inspect.getByRole('button',{name:'下载画布截图'}).click();
      const bytes=fs.readFileSync(await (await pending).path());
      assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
      assert.ok(await page.evaluate(async encoded=>{
        const frame=new Image();
        frame.src='data:image/png;base64,'+encoded;
        await frame.decode();
        const canvas=document.createElement('canvas');canvas.width=160;canvas.height=90;
        const ctx=canvas.getContext('2d');ctx.drawImage(frame,0,0,160,90);
        const {data}=ctx.getImageData(0,0,160,90);
        return new Set(Array.from({length:data.length/4},(_,i)=>data[i*4])).size>4;
      },bytes.toString('base64')),'capture contains actual scene pixels');
      await inspect.getByRole('button',{name:'打开 GitHub 草稿'}).click();
      const url=new URL(await page.evaluate(()=>window.__inspectDraft));
      assert.equal(url.pathname,'/FansenXi/graduation-research/issues/new');
      assert.match(url.searchParams.get('body'),/打开通信图层，单击甲。/);
      if(evidence){
        fs.mkdirSync(evidence,{recursive:true});
        fs.writeFileSync(path.join(evidence,`${renderer}-inspect.json`),JSON.stringify(payload,null,2));
        fs.writeFileSync(path.join(evidence,`${renderer}-canvas.png`),bytes);
        await page.screenshot({path:path.join(evidence,`${renderer}-inspect.png`)});
      }
      await page.close();
      console.log(`PASS ${renderer} inspect live display, projection, evidence, screenshot and issue draft`);
    }
    if(production){
      const page=await browser.newPage();
      await page.goto(new URL('?renderer=2d',production).href);
      await page.getByRole('navigation',{name:'工作模式'}).waitFor();
      assert.equal(await page.getByRole('button',{name:'诊断模式'}).count(),0);
      console.log('PASS production hides diagnostics');
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
