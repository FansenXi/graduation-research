// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs camerareturn /absolute/evidence 1024
// Optionally set FRAMECAMERA_PROJECT to a travel project for additional checks.
// Starts at home, uses only visible controls and records live renderer geometry.
import assert from 'node:assert/strict';
import {writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  const {center,heading}=readingMap(ctx);
  const observations={};
  const capture=async key=>{
    await settle(page);
    observations[key]=await page.evaluate(()=>({camera:window.__spatialDebug.snapshot().camera,
      nodes:window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({id:n.renderId,x:n.screen.x,y:n.screen.y,inFront:n.screen.inFront,
        name:[...document.querySelectorAll('.spatial-label')].find(el=>el.dataset.renderId===n.renderId)?.querySelector('.spatial-label-text')?.textContent})),
      viewport:(()=>{const r=document.querySelector('.spatial-canvas-host').getBoundingClientRect();return {width:r.width,height:r.height};})()}));
    await writeFile(join(dir,'geometry.json'),JSON.stringify(observations,null,2));
    return observations[key];
  };
  const almost=(a,b,tol=.05)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
  const sameCamera=(a,b)=>{
    for(const k of ['distance','yaw','pitch','fitDistance','extraZoom'])almost(a.camera[k]??1,b.camera[k]??1);
    a.camera.target.forEach((v,i)=>almost(v,b.camera.target[i]));
  };
  const panBlank=async()=>{
    const blank=await page.evaluate(()=>{
      const nodes=window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>n.screen);
      const host=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const labels=[...document.querySelectorAll('.spatial-label')].filter(el=>el.getClientRects().length).map(el=>el.getBoundingClientRect());
      const choices=[];
      for(let x=60;x<host.width-90;x+=60)for(let y=120;y<host.height-80;y+=60)
        choices.push({x,y,d:Math.min(...nodes.map(n=>Math.hypot(n.x-x,n.y-y)),...labels.map(r=>
          Math.hypot(Math.max(r.left-(host.x+x),0,(host.x+x)-r.right),Math.max(r.top-(host.y+y),0,(host.y+y)-r.bottom))))});
      choices.sort((a,b)=>b.d-a.d);return {x:host.x+choices[0].x,y:host.y+choices[0].y,d:choices[0].d};
    });
    assert.ok(blank.d>60,'需要空白画布开始平移');
    await page.mouse.move(blank.x,blank.y);await page.mouse.down();
    await page.mouse.move(blank.x+45,blank.y+25,{steps:6});await page.mouse.up();
  };
  const home=async()=>{
    await button('返回工作区首页').click();
    const leave=button('返回首页');
    await leave.or(button('新建项目')).first().waitFor();
    if(await leave.isVisible())await leave.click();
    await page.getByRole('link',{name:/^打开项目/}).first().waitFor();
  };
  const resume=async id=>{
    await page.locator('.project-row__open[href*="'+id+'"]').click();
    await page.locator('canvas:visible').first().waitFor({timeout:30000});
    await page.waitForTimeout(900);await settle(page);
  };
  if(process.env.FRAMECAMERA_PROJECT){
    const path=process.env.FRAMECAMERA_PROJECT;
    const hash=async()=>createHash('sha256').update(await readFile(path)).digest('hex');
    const original=await hash();
    await openProject(path);
    const id=new URL(page.url()).searchParams.get('project-session');
    const budget='预算：每人约1200元，费用按实际结算';
    await step('旅行项目适配视图并单击预算',async()=>{
      await button('适配视图').click();await settle(page);
      const before=await capture('travel-fit');
      await page.mouse.click(...await center(budget));await heading(budget).waitFor();
      const after=await capture('travel-selected');sameCamera(before,after);
    });
    await step('返回首页并恢复旅行项目',async()=>{
      await home();await resume(id);await heading(budget).waitFor();
      const after=await capture('travel-resumed');sameCamera(observations['travel-selected'],after);
      const before=observations['travel-selected'];
      for(const n of before.nodes){const p=after.nodes.find(p=>p.id===n.id);assert.ok(p);almost(n.x,p.x,1);almost(n.y,p.y,1);}
    });
    await step('缩小窗口使选中主题出界后续开，保留选择和镜头',async()=>{
      const child='预估：交通400元、住宿300元、餐饮300元、门票及机动200元';
      await page.mouse.click(...await center(child));await heading(child).waitFor();
      const originalSize=page.viewportSize();
      await page.setViewportSize({width:320,height:768});await page.waitForTimeout(800);
      const before=await capture('travel-small');
      const p=before.nodes.find(n=>n.name===child);assert.ok(p);
      assert.ok(p.x<0||p.x>=before.viewport.width||p.y<0||p.y>=before.viewport.height,'选中主题应因缩窗离开画布');
      await home();await resume(id);
      sameCamera(before,await capture('travel-small-resumed'));
      await page.setViewportSize(originalSize);await page.waitForTimeout(800);await settle(page);
      await heading(child).waitFor();
      sameCamera(observations['travel-resumed'],await capture('travel-restored-size'));
    });
    await step('恢复后单击预算子主题并双击居中',async()=>{
      const child='预估：交通400元、住宿300元、餐饮300元、门票及机动200元';
      await page.mouse.click(...await center(child));await heading(child).waitFor();
      const selected=await capture('travel-single');sameCamera(observations['travel-resumed'],selected);
      await page.mouse.dblclick(...await center(child));await page.waitForTimeout(800);
      const centered=await capture('travel-double');almost(selected.camera.distance,centered.camera.distance);
      assert.ok(Math.hypot(...centered.camera.target.map((v,i)=>v-selected.camera.target[i]))>.01);
    });
    await step('手动缩放和平移后重开',async()=>{
      const host=await page.locator('.spatial-canvas-host').boundingBox();
      await page.mouse.move(host.x+host.width*.55,host.y+host.height*.55);
      await page.mouse.wheel(0,-220);await page.waitForTimeout(800);
      const zoomed=await capture('travel-zoomed');
      assert.ok(Math.abs(zoomed.camera.zoom-observations['travel-double'].camera.zoom)>.01,'滚轮应改变尺度');
      await button('移动').click();
      await panBlank();
      await page.waitForTimeout(500);const before=await capture('travel-manual');
      assert.ok(Math.hypot(...before.camera.target.map((v,i)=>v-zoomed.camera.target[i]))>.01,'拖动应改变镜头位置');
      await home();await resume(id);await heading('预估：交通400元、住宿300元、餐饮300元、门票及机动200元').waitFor();
      sameCamera(before,await capture('travel-manual-resumed'));
      assert.equal(await hash(),original,'原始项目文件应保持不变');
    });
    await step('旧版位置记录没有镜头时仍定位原主题',async()=>{
      await home();
      await page.evaluate(id=>{
        const key='mailuo.work-location.v1:'+id,value=JSON.parse(localStorage.getItem(key));
        delete value.camera;localStorage.setItem(key,JSON.stringify(value));
      },id);
      await resume(id);await heading('预估：交通400元、住宿300元、餐饮300元、门票及机动200元').waitFor();
      const result=await page.evaluate(()=>{
        const label=[...document.querySelectorAll('.spatial-label')].find(el=>el.querySelector('.spatial-label-text')?.textContent==='预估：交通400元、住宿300元、餐饮300元、门票及机动200元');
        const n=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===label?.dataset.renderId);
        return {target:window.__spatialDebug.snapshot().camera.target,position:n?.projectionPosition};
      });
      assert.ok(result.position);result.target.forEach((v,i)=>almost(v,result.position[i]));
      await home();
    });
  }
  let sevenId;
  await step('新建七主题项目并适配',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    sevenId=new URL(page.url()).searchParams.get('project-session');assert.ok(sevenId);
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    await dialog.getByRole('textbox',{name:'大纲内容'}).fill('- 城市里的树与雨\n  - 资料一：街道树荫观察\n  - 资料二：社区雨水花园访谈\n  - 共同主题：用绿色空间改善街道\n  - 比较：降温与滞蓄雨水\n  - 我的文章思路\n  - 待核实与补充');
    await button('添加',dialog).click();await dialog.waitFor({state:'hidden'});
    await button('适配视图').click();await settle(page);
    await page.mouse.click(...await center('资料一：街道树荫观察'));
    await heading('资料一：街道树荫观察').waitFor();await capture('seven-before');
  });
  await step('写笔记并提炼子主题，保留尺度并显示新主题及上级',async()=>{
    await button('写笔记').click();const writing=page.getByRole('dialog',{name:'主题写作'});
    await writing.getByLabel('主题笔记').fill('观察树荫和街道使用体验。');
    await button('保存笔记',writing).click();await writing.getByText('已存本机',{exact:true}).waitFor();
    await button('提炼子主题',writing).click();
    await writing.getByLabel('主题名称').fill('树荫影响停留体验');
    await writing.getByLabel('主题笔记').fill('需要实测才能判断。');
    await button('创建子主题',writing).click();await heading('树荫影响停留体验').waitFor();
    const after=await capture('seven-after'),before=observations['seven-before'];
    almost(before.camera.distance,after.camera.distance);
    const parent=before.nodes.find(n=>n.name==='资料一：街道树荫观察');assert.ok(parent);
    for(const p of [after.nodes.find(n=>n.id===parent.id),after.nodes.find(n=>n.name==='树荫影响停留体验')])
      assert.ok(p?.inFront&&p.x>=0&&p.x<after.viewport.width&&p.y>=0&&p.y<after.viewport.height,`新主题或上级离开画布 ${JSON.stringify(p)}`);
  });
  await step('继续追加子主题，保持尺度并显示上级',async()=>{
    const before=await capture('append-before');
    await page.keyboard.press('Tab');
    const dialog=page.getByRole('dialog',{name:'添加子主题'});
    await dialog.getByRole('textbox',{name:'主题名称'}).fill('继续核实');
    await button('添加',dialog).click();await dialog.waitFor({state:'hidden'});
    await heading('继续核实').waitFor();
    const after=await capture('append-after');almost(before.camera.distance,after.camera.distance);
    for(const name of ['树荫影响停留体验','继续核实']){
      const p=after.nodes.find(n=>n.name===name);
      assert.ok(p?.inFront&&p.x>=0&&p.x<after.viewport.width&&p.y>=0&&p.y<after.viewport.height,`${name} 离开画布`);
    }
  });
  await step('新建项目适配后返回首页续开',async()=>{
    await button('适配视图').click();const before=await capture('seven-fit-before-home');
    await home();await resume(sevenId);await heading('继续核实').waitFor();
    sameCamera(before,await capture('seven-fit-resumed'));
  });
  await step('新建项目手动缩放和平移后续开',async()=>{
    const initial=await capture('seven-manual-initial'),host=await page.locator('.spatial-canvas-host').boundingBox();
    await page.evaluate(()=>{
      const set=Storage.prototype.setItem;window.__workLocationWrites=0;
      Storage.prototype.setItem=function(key,value){if(key.startsWith('mailuo.work-location.v1:'))window.__workLocationWrites++;return set.call(this,key,value);};
    });
    await page.mouse.move(host.x+host.width*.5,host.y+host.height*.6);await page.mouse.wheel(0,-200);
    await page.waitForTimeout(700);const zoomed=await capture('seven-zoomed');
    assert.ok(Math.abs(initial.camera.zoom-zoomed.camera.zoom)>.01);
    await button('移动').click();await panBlank();await page.waitForTimeout(400);
    const before=await capture('seven-manual-before-home');
    assert.ok(Math.hypot(...before.camera.target.map((v,i)=>v-zoomed.camera.target[i]))>.01);
    assert.equal(await page.evaluate(()=>window.__workLocationWrites),0,'镜头动画和拖动期间不应逐帧写入');
    await home();await resume(sevenId);await heading('继续核实').waitFor();
    sameCamera(before,await capture('seven-manual-resumed'));
  });
}
