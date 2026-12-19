// Run after building the project. MAILUO_EDGE may name a Chromium executable.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../tools/local-project-server.mjs';

const sw=fileURLToPath(new URL('../..',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'mailuo-canvas-png-'));
const server=await createProjectServer({root,site:join(sw,'apps/web-react/dist'),token:randomUUID()});
const button=(page,name)=>page.getByRole('button',{name,exact:true});
let browser;
try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const emptyPage=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await emptyPage.goto(`http://127.0.0.1:${server.address().port}`);
  await button(emptyPage,'新建项目').click();
  await button(emptyPage,'视图').click();
  assert.equal(await button(emptyPage,'导出当前画面 PNG').isDisabled(),true,'an empty project has no canvas to export');
  await emptyPage.close();
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:process.argv.includes('--hidpi')?2:1,locale:'zh-CN',reducedMotion:'reduce'});
  page.setDefaultTimeout(15000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const fixture=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  fixture.records[0].fields.name='叶宁与中国近代科学发展中的教学和实验研究';fixture.records[1].fields.name='陈冬';
  fixture.views=fixture.views.slice(0,1);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'中文画布.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(fixture))});
  await button(page.getByRole('dialog',{name:'导入工作区副本'}),'导入副本').click();
  await page.waitForFunction(()=>window.__spatialDebug?.ready&&document.querySelectorAll('.spatial-label[data-visible="true"]').length>=2);

  async function capture(){
    const writes=[];
    const onRequest=request=>{if(request.url().includes('/api/')&&request.method()!=='GET')writes.push(request.url());};
    const history=()=>page.evaluate(()=>['撤销','重做'].map(name=>{
      const button=[...document.querySelectorAll('button')].find(item=>item.textContent?.trim().endsWith(name));
      return button?button.disabled:null;
    }));
    page.on('request',onRequest);
    const editor=await button(page,'视图').isVisible();
    await button(page,editor?'视图':'项目文件').click();
    const before=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
    const historyBefore=await history();
    const download=page.waitForEvent('download');
    await button(page,editor?'导出当前画面 PNG':'导出画布 PNG').click();
    const file=await download.catch(async error=>{
      console.error('Export feedback:',await page.locator('.toast,[role="alert"]').allTextContents(),errors);
      throw error;
    });
    const bytes=await readFile(await file.path());
    assert.match(file.suggestedFilename(),/画布\.png$/);
    const after=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
    assert.deepEqual(after,before,'export preserves the camera');
    assert.deepEqual(await history(),historyBefore,'export preserves undo and redo availability');
    assert.deepEqual(writes,[],'export does not write a project or its history');
    page.off('request',onRequest);
    return bytes;
  }

  async function inspectImage(bytes,stage){
    const scene=await page.locator('[data-spatial-host]').boundingBox();
    const labels=await page.locator('.spatial-label[data-visible="true"],.reading-plane-title:visible').evaluateAll((items,origin)=>items.map(item=>{
      const r=item.getBoundingClientRect();return {name:item.querySelector('.spatial-label-text')?.textContent??item.textContent,x:r.x-origin.x,y:r.y-origin.y,width:r.width,height:r.height};
    }),scene);
    const nodes=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.filter(node=>node.kind==='record'&&node.frame?.visible).map(node=>({layer:node.layerId,entity:node.entityId,screen:node.screen})));
    const screenshot=await page.screenshot({clip:scene,scale:'css'});
    if(process.env.MAILUO_PNG_DEBUG){
      await writeFile(join(process.env.MAILUO_PNG_DEBUG,stage+'.png'),bytes);
      await writeFile(join(process.env.MAILUO_PNG_DEBUG,stage+'-screen.png'),screenshot);
    }
    const result=await page.evaluate(async({png,screen,labels,nodes})=>{
      const image=async data=>{const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();return img;};
      const [exported,reference]=await Promise.all([image(png),image(screen)]);
      const pixels=(img,width=img.width,height=img.height)=>{const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(img,0,0,width,height);return ctx.getImageData(0,0,c.width,c.height);};
      // Compare at CSS resolution so device-scale anti-aliasing is averaged in both images.
      const a=pixels(exported,reference.width,reference.height),b=pixels(reference),sx=1,sy=1;
      const sample=(data,x,y)=>{const i=(Math.floor(y)*data.width+Math.floor(x))*4;return (data.data[i]+data.data[i+1]+data.data[i+2])/3;};
      const stats=labels.map(label=>{
        let referenceInk=0,exportInk=0,matching=0;
        for(let y=Math.ceil(label.y);y<label.y+label.height;y++)for(let x=Math.ceil(label.x);x<label.x+label.width;x++){
          const baseline=sample(b,x,y),actual=sample(a,x*sx,y*sy);
          if(baseline>75){referenceInk++;if(actual>60)matching++;}
          if(actual>75)exportInk++;
        }
        return {...label,referenceInk,exportInk,matching};
      });
      let bright=0;
      for(let i=0;i<a.data.length;i+=4)if(a.data[i]+a.data[i+1]+a.data[i+2]>180)bright++;
      const endpoints=nodes.filter(node=>node.layer==='layer:letters'&&node.screen.inFront);
      const inkAround=(x,y,radius)=>{let count=0;for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++)
        if(sample(a,(x+dx)*sx,(y+dy)*sy)>60)count++;return count;};
      const markers=endpoints.map(node=>inkAround(node.screen.x,node.screen.y,7));
      let edge=0;
      if(endpoints.length===2){const [p,q]=endpoints.map(node=>node.screen);
        for(let t=.2;t<=.8;t+=.01)if(inkAround(p.x+(q.x-p.x)*t,p.y+(q.y-p.y)*t,2)>0)edge++;}
      return {width:exported.width,height:exported.height,referenceWidth:b.width,referenceHeight:b.height,bright,stats,markers,edge,toolbar:sample(a,a.width/2,20*sy)};
    },{png:bytes.toString('base64'),screen:screenshot.toString('base64'),labels,nodes});
    if(process.env.MAILUO_PNG_DEBUG)console.log(stage,result);
    assert.deepEqual([...bytes.subarray(0,8)],[137,80,78,71,13,10,26,10]);
    assert.equal(result.width,result.referenceWidth*(process.argv.includes('--hidpi')?2:1));
    assert.equal(result.height,result.referenceHeight*(process.argv.includes('--hidpi')?2:1));
    assert.ok(result.bright>500,'the exported scene is not a black frame');
    assert.ok(result.markers.length===2&&result.markers.every(count=>count>10),'both nodes are drawn');
    assert.ok(result.edge>20,'the relation line is drawn between the nodes');
    assert.ok(result.toolbar<20,'canvas toolbar is omitted');
    for(const name of ['叶宁','陈冬']){
      const label=result.stats.find(item=>item.name?.includes(name));
      assert.ok(label&&label.referenceInk>50&&label.exportInk>label.referenceInk*.5&&label.matching/label.referenceInk>.75,`visible Chinese label ${name} is reproduced`);
    }
    if(stage==='reading')for(const name of ['通信','人物']){
      const label=result.stats.find(item=>item.name===name);
      assert.ok(label&&label.referenceInk>5&&label.matching/label.referenceInk>.6,`layer title ${name} is reproduced`);
    }
    return result;
  }

  const edit=await capture();
  await inspectImage(edit,'edit');
  const scene=await page.locator('[data-spatial-host]').boundingBox();
  const camera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);
  await page.mouse.move(scene.x+scene.width/2,scene.y+scene.height*.4);
  await page.mouse.down();await page.mouse.move(scene.x+scene.width/2+60,scene.y+scene.height*.4+30,{steps:8});await page.mouse.up();
  await page.waitForFunction(before=>window.__spatialDebug.snapshot().camera.target.some((value,index)=>Math.abs(value-before[index])>.01),camera.target);
  await page.waitForTimeout(500);
  const panned=await capture();
  assert.notDeepEqual(panned,edit,'export reflects the changed viewport');
  await inspectImage(panned,'panned');
  await button(page,'预览').click();
  await page.waitForFunction(()=>window.__spatialDebug?.ready&&document.querySelectorAll('.spatial-label[data-visible="true"]').length>=1);
  const reading=await capture();
  await inspectImage(reading,'reading');
  assert.notDeepEqual(panned,reading);
  assert.deepEqual(errors,[]);
  console.log('PASS canvas PNG from the View menu in editing and the file menu in reading');
}finally{
  await browser?.close();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});
}
