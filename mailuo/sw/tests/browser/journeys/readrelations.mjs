import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function run({page,openProject,step,button,dir}){
  await openProject('newton',{read:true});
  const reader=page.getByRole('region',{name:'记录内容'});
  const entry='预言彗星再次回归',prediction='1705 年预言彗星回归';
  await step('从书页直接看到记录之间的判断，区分后来的观测和预言',async()=>{
    const book=page.locator('button.spatial-content-badge[data-reading-entry]');
    await book.and(page.getByRole('button',{name:new RegExp(entry)})).click();
    await reader.getByRole('heading',{name:entry,exact:true}).waitFor();
    const link=reader.getByRole('button',{name:/前往 .*1758 年末再次观测到彗星/});
    await link.waitFor();
    assert.match(await link.innerText(),/后来再次观测/);
    await reader.getByRole('button',{name:/前往 .*1705 年预言彗星回归/}).click();
    await reader.getByRole('heading',{name:prediction,exact:true}).waitFor();
    await settle(page);
    const expected=[
      {name:'载于《彗星概要》',number:'13',other:'《彗星概要》1705'},
      {name:'哈雷提出预言',number:'14',other:'埃德蒙·哈雷'},
      {name:'预言与后来的观测',number:'15',other:'1758 年末再次观测到彗星'},
    ];
    for(const item of expected){
      const caption=page.locator('button[data-relation-caption]:visible').filter({hasText:item.name});
      assert.equal(await caption.count(),1,item.name);
      assert.equal(await caption.locator('[data-link-mark]').getAttribute('data-link-mark'),item.number);
      const description=await caption.getAttribute('aria-description')??'';
      assert.ok(description.includes(prediction)&&description.includes(item.other),description);
      assert.notEqual(await caption.getAttribute('data-placement'),'margin',item.name);
      const geometry=await caption.evaluate(el=>{
        const nodes=window.__spatialDebug.diagnose().nodes;
        const host=document.querySelector('[data-authored-edge-labels]').getBoundingClientRect();
        const r=el.getBoundingClientRect();
        const box={x:r.x-host.x,y:r.y-host.y,width:r.width,height:r.height};
        const view=JSON.parse(el.dataset.authoredEdgeLabel)[1];
        const hub=nodes.find(n=>n.renderId===JSON.stringify(['relation-display',view,el.dataset.relationCaption]))?.screen;
        const labels=[...document.querySelectorAll('.spatial-label[data-visible=true]')];
        const ids=(el.getAttribute('aria-description')??'').split('\n').map(name=>
          labels.find(label=>label.querySelector('.spatial-label-text')?.textContent===name)?.dataset.renderId);
        const ends=ids.map(id=>nodes.find(n=>n.renderId===id)?.screen);
        const dist=p=>Math.hypot(Math.max(box.x-p.x,0,p.x-box.x-box.width),Math.max(box.y-p.y,0,p.y-box.y-box.height));
        let distance=Infinity;
        if(hub)for(const end of ends)if(end)for(let i=0;i<=64;i++){
          const t=i/64;distance=Math.min(distance,dist({x:hub.x+(end.x-hub.x)*t,y:hub.y+(end.y-hub.y)*t}));
        }
        const hits=b=>r.left<b.right&&b.left<r.right&&r.top<b.bottom&&b.top<r.bottom;
        const overlaps=[...document.querySelectorAll('.spatial-label[data-visible=true],[data-link-end],[data-relation-caption],.canvas-toolbar > *')]
          .filter(item=>item!==el&&item.getClientRects().length&&getComputedStyle(item).visibility!=='hidden'&&hits(item.getBoundingClientRect()))
          .map(item=>item.textContent||item.dataset.linkEnd);
        return {distance,found:ends.filter(Boolean).length,overlaps,
          inside:r.left>=host.left&&r.right<=host.right&&r.top>=host.top&&r.bottom<=host.bottom};
      });
      assert.equal(geometry.found,2,JSON.stringify(geometry));
      assert.ok(geometry.inside&&geometry.distance<130,JSON.stringify({name:item.name,...geometry}));
      assert.deepEqual(geometry.overlaps,[],item.name);
    }
  });
  await step('导出画布并检查关系编号',async()=>{
    const data=await page.locator('[data-link-mark]:visible').evaluateAll(nodes=>{
      const host=document.querySelector('[data-authored-edge-labels]').getBoundingClientRect();
      return {width:host.width,height:host.height,keys:nodes.filter(el=>['13','14','15'].includes(el.dataset.linkMark)).map(el=>{
        const r=el.getBoundingClientRect();return {number:el.dataset.linkMark,x:r.x-host.x,y:r.y-host.y,
          width:r.width,height:r.height,color:getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number)};
      })};
    });
    for(const number of ['13','14','15'])assert.equal(data.keys.filter(key=>key.number===number).length,3,number);
    const [download]=await Promise.all([page.waitForEvent('download'),button('导出图片').click()]);
    const path=join(dir,'reading.png');await download.saveAs(path);
    const missing=await page.evaluate(async({bytes,data})=>{
      const image=new Image();image.src='data:image/png;base64,'+bytes;await image.decode();
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
      const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,image.width,image.height).data;
      if(Math.abs(image.width-data.width)>2||Math.abs(image.height-data.height)>2)
        return [{message:'画布尺寸变化',image:[image.width,image.height],host:[data.width,data.height]}];
      return data.keys.flatMap(key=>{
        // Compare channel differences so distinct depth attenuation and
        // title backgrounds do not change the expected marker colour.
        const [cr,cg,cb]=key.color,dr=cr-cg,db=cb-cg,norm=dr*dr+db*db;
        let colour=0,dark=0;
        for(let y=Math.ceil(key.y+1);y<Math.floor(key.y+key.height-1);y++)
          for(let x=Math.ceil(key.x+1);x<Math.floor(key.x+key.width-1);x++){
            if(x<0||y<0||x>=image.width||y>=image.height)continue;
            const i=(y*image.width+x)*4,r=pixels[i],g=pixels[i+1],b=pixels[i+2];
            const a=((r-g)*dr+(b-g)*db)/norm;
            if(a>.25&&a<1.1&&Math.hypot((r-g)-a*dr,(b-g)-a*db)<15)colour++;
            if(x>=key.x+3&&x<key.x+key.width-3&&y>=key.y+3&&y<key.y+key.height-3&&Math.max(r,g,b)<90)dark++;
          }
        return colour>=30&&dark>=3?[]:[{number:key.number,colour,dark,x:key.x,y:key.y}];
      });
    },{bytes:(await readFile(path)).toString('base64'),data});
    assert.deepEqual(missing,[]);
  });
  await step('追踪三条关系，分别打开两条资料关系',async()=>{
    const names=['载于《彗星概要》','哈雷提出预言','预言与后来的观测'];
    const endpoints=['《彗星概要》1705','埃德蒙·哈雷','1758 年末再次观测到彗星'];
    const captions=page.locator('button[data-relation-caption]:visible');
    const positions=async()=>Promise.all(names.map(name=>captions.filter({hasText:name}).boundingBox()));
    const before=await positions();
    for(const [index,name] of names.entries()){
      const caption=captions.filter({hasText:name});await caption.hover();
      await page.locator('[data-relation-trace]').waitFor();
      assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),await caption.getAttribute('data-relation-caption'));
      assert.equal(await page.locator('.spatial-label[data-traced]').count(),2);
      assert.deepEqual(await positions(),before,'悬停不应改变关系名称位置');
      if(index<2){
        await caption.click();const relation=page.getByRole('region',{name:'关系详情'});await relation.waitFor();
        const body=await relation.innerText();
        for(const text of [name,prediction,endpoints[index]])assert.ok(body.includes(text),body);
        await button('关闭关系详情').click();await settle(page);
      }
    }
    await page.mouse.move(5,95);
  });
  await step('打开画布上的具体关系名称，核对两端和证据',async()=>{
    const title='预言与后来的观测';
    const caption=page.locator('button[data-relation-caption]:visible').filter({hasText:title});
    await caption.waitFor();
    assert.equal(await caption.count(),1);
    assert.match(await caption.getAttribute('aria-description')??'',/1758 年末再次观测到彗星/);
    await caption.click();
    const relation=page.getByRole('region',{name:'关系详情'});
    await relation.waitFor();
    const body=await relation.innerText();
    for(const text of [title,prediction,'1758 年末再次观测到彗星','NASA'])assert.ok(body.includes(text),body);
  });
  await step('从阅读工具栏直接搜索标题，输入焦点随面板打开',async()=>{
    const lookup=button('搜索');
    await lookup.click();
    const input=page.getByLabel('搜索知识对象');
    await input.waitFor();
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    await page.keyboard.insertText('白光由不同色光组成');
    const results=page.getByRole('region',{name:'搜索结果'});
    await results.getByRole('button').first().click();
    await reader.getByRole('heading',{name:'白光由不同色光组成',exact:true}).waitFor();
  });
}
