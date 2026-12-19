import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {titles} from './readingdensity.mjs';
import {readingMap} from './linked.mjs';
import {storyOutline,storyLinks} from '../fixtures/story-outline.mjs';
import {settle,download} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,step,dir,width}=ctx,{heading,center,panel}=readingMap(ctx);
  const states=[];
  function sameScale(before,after){
    for(const key of ['yaw','pitch','distance','fitDistance','extraZoom']){
      assert.ok(Math.abs(before.camera[key]-after.camera[key])<.005,after.name+' '+key);
    }
  }
  const capture=async (name,count,selected)=>{
    await settle(page);
    const view=await page.evaluate(()=>{
      const r=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const titles=[...document.querySelectorAll('.spatial-label')];
      const nodes=window.__spatialDebug.diagnose().nodes.filter(n=>n.kind==='record').map(n=>{
        const el=titles.find(el=>el.dataset.renderId===n.renderId);
        const style=el&&getComputedStyle(el);
        const alpha=Number(style?.opacity);
        const bg=[5,7,10];
        const luminance=channels=>channels.map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
          .reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
        const rgb=style?.color.match(/[0-9]+/g)?.slice(0,3).map(Number);
        const contrast=rgb?(luminance(rgb.map((c,i)=>bg[i]+(c-bg[i])*alpha))+.05)/(luminance(bg)+.05):null;
        return {alpha,contrast,rgb,topic:el?.dataset.topic,id:n.renderId,x:n.screen.x,y:n.screen.y,world:n.frame?.position,
          selected:el?.dataset.selected==='true',visible:!!n.frame?.visible&&n.screen.inFront&&n.screen.x>=0&&n.screen.x<=r.width&&n.screen.y>=0&&n.screen.y<=r.height,
          displayed:el?.dataset.visible==='true',name:el?.querySelector('.spatial-label-text')?.textContent};
      });
      return {camera:window.__spatialDebug.snapshot().camera,width:r.width,height:r.height,nodes};
    });
    const text=await titles(page);
    for(const node of view.nodes)node.complete=!!text.find(t=>t.id===node.id)?.complete;
    view.name=name;
    states.push(view);
    await writeFile(join(dir,'geometry.json'),JSON.stringify(states,null,2));
    if(count){
      assert.equal(view.nodes.length,count,name);
      for(const n of view.nodes)assert.ok(n.visible&&n.displayed&&n.complete,name+' '+JSON.stringify(n));
    }
    if(selected){
      const marker=view.nodes.find(n=>n.selected);
      assert.equal(marker?.name,selected);
      assert.ok(Math.min(marker.x,marker.y,view.width-marker.x,view.height-marker.y)>=15,
        '选中光圈不能被裁切 '+JSON.stringify(marker));
    }
    return view;
  };
  await button('新建项目').click();
  if(width===1024){
    const root='星桥街图书馆搬迁：服务与家庭阅读';
    await step('添加资料并提炼首个主题',async()=>{
      await button('添加资料').click();
      await page.getByLabel('来源标题',{exact:true}).fill('图书馆搬迁通告');
      await page.getByLabel('正文',{exact:true}).fill('新馆一楼 5 月先行开放，6 月起每周六有绘本共读。');
      await button('创建来源').click();
      await button('提炼主题').click();
      const writing=page.getByRole('dialog',{name:'主题写作'});
      const field=writing.getByRole('textbox',{name:'资料一正文'});
      await field.click();await field.press('Control+a');await button('收下选文',writing).click();
      await writing.getByLabel('主题名称',{exact:true}).fill(root);
      await button('创建主题',writing).click();await heading(root).waitFor();
      await capture('root',1,root);
    });
    for(const child of ['从旧馆到新馆：分阶段开放','每周六共读：家庭走进新馆']){
      await step('从同一份资料提炼另一条分支 · '+child,async()=>{
        await chooseCommand(button,'资料','管理来源');
        const entry=page.locator('.source-entry').first();
        const start=button('从原文提炼主题',entry);
        if(!await start.isVisible())await entry.locator('summary').first().click();
        await start.click();
        const writing=page.getByRole('dialog',{name:'主题写作'});
        const field=writing.getByRole('textbox',{name:'资料一正文'});
        await field.click();await field.press('Control+a');await button('收下选文',writing).click();
        await writing.getByLabel('主题名称',{exact:true}).fill(child);
        const parent=writing.getByLabel('上级主题',{exact:true});
        await parent.focus();await parent.press('Home');await parent.press('ArrowDown');
        assert.equal(await parent.locator('option:checked').innerText(),root);
        await button('创建子主题',writing).click();
        await heading(child).waitFor();
        const current=await capture(child,states.length+1,child);
        assert.ok(Math.abs(current.nodes.find(n=>n.name===root).x-current.width/2)<1);
        if(current.nodes.length===3)sameScale(states[1],current);
      });
    }
    const outline='港口供电排查',power='备用电源接通时间',cause='闸门交接时的位置';
    await step('从空项目提炼第一条线索，再建两条同级主题',async()=>{
      await button('返回工作区首页').click();
      const leave=button('返回首页');
      await leave.or(button('新建项目')).first().waitFor();
      if(await leave.isVisible())await leave.click();
      await button('新建项目').click();await button('添加资料').click();
      await page.getByLabel('来源标题',{exact:true}).fill('港口交接簿');
      await page.getByLabel('正文',{exact:true}).fill('晚间交接时，南闸报警。需要核对备用电源接通时间。');
      await button('创建来源').click();await button('提炼主题').click();
      const writing=page.getByRole('dialog',{name:'主题写作'});
      const field=writing.getByRole('textbox',{name:'资料一正文'});
      await field.click();await field.press('Control+a');await button('收下选文',writing).click();
      await writing.getByLabel('主题名称',{exact:true}).fill(cause);
      await button('创建主题',writing).click();await heading(cause).waitFor();
      for(const name of [power,outline]){
        await button('添加同级主题',panel).click();
        const input=page.getByLabel('主题名称',{exact:true});
        await input.fill(name);await input.press('Enter');await heading(name).waitFor();await settle(page);
      }
      const parallel=await capture('parallel',3,outline);
      for(const n of parallel.nodes){
        assert.ok(n.contrast>=4.5,'建立层级之前也须读清标题 '+JSON.stringify(n));
        if(n.name!==outline)assert.ok(n.contrast<parallel.nodes.find(node=>node.name===outline).contrast);
      }
    });
    const attach=async name=>{
      await page.mouse.click(...await center(name));await heading(name).waitFor();
      await button('设置上级',panel).click();
      const dialog=page.getByRole('dialog',{name:'更改上级主题'});
      const select=dialog.getByRole('combobox');
      await select.focus();await select.press('End');
      assert.equal(await select.locator('option:checked').innerText(),outline);
      await button('确定',dialog).click();await dialog.waitFor({state:'hidden'});
      await button('更改上级 · '+outline,panel).waitFor();
    };
    let firstAttachment;
    await step('将已创建的供电记录放到排查主题下',async()=>{
      await attach(power);firstAttachment=await capture('attach-first',3,power);
      for(const n of firstAttachment.nodes)assert.ok(n.contrast>=4.5,'另一根节点仍可辨认 '+JSON.stringify(n));
    });
    await step('将第二条线索归入同一主题，保持父级和两个子级可读',async()=>{
      await attach(cause);
      const second=await capture('attach-second',3,cause);
      sameScale(firstAttachment,second);
    });
    await step('另建项目，手动放大后添加首个分支，保留工作比例',async()=>{
      await button('返回工作区首页').click();
      const leave=button('返回首页');
      await leave.or(button('新建项目')).first().waitFor();
      if(await leave.isVisible())await leave.click();
      await button('新建项目').click();await button('新建节点').click();
      const field=page.getByLabel('名称',{exact:true});
      const name='科普展览',theme='亲子实验活动';
      await field.fill(name);await field.press('Enter');
      const active=page.locator('main canvas:focus');
      await active.waitFor();await button('关闭编辑面板').click();await heading(name).waitFor();
      const initial=await capture('single',1,name);
      await page.mouse.move(...await center(name));await page.mouse.wheel(0,-230);
      await page.waitForTimeout(900);
      const manual=await capture('zoom',1,name);
      assert.ok(manual.camera.zoom>initial.camera.zoom+.01);
      await active.waitFor();await page.keyboard.press('Tab');
      const input=page.getByLabel('主题名称',{exact:true});
      await input.fill(theme);await input.press('Enter');await heading(theme).waitFor();
      const child=await capture('manual',null,theme);
      assert.equal(child.nodes.length,2);
      assert.ok(child.nodes.find(n=>n.selected).complete);
      sameScale(manual,child);
    });
    return;
  }
  await page.setViewportSize({width:1280,height:800});
  await step('从大纲建故事',async()=>{
    await button('从大纲建图').click();
    const d=page.getByRole('dialog',{name:'添加大纲'});
    await d.getByLabel('大纲内容',{exact:true}).fill(storyOutline);
    await button('添加',d).click();await heading('雨城旧书店的秘密').waitFor();
    await storyLinks(ctx);await button('退出连线').click();
    await capture('overview',18);
  });
  await step('从「场景」添加地下室',async()=>{
    await page.mouse.click(...await center('场景'));await heading('场景').waitFor();await page.keyboard.press('Tab');
    const input=page.getByLabel('主题名称',{exact:true});
    const next='书店地下室：藏着母亲留下的录音';await input.fill(next);await input.press('Enter');
    await heading(next).waitFor();sameScale(states[0],await capture('room',19,next));
  });
  await step('把追查的情节放到借阅卡之下',async()=>{
    await page.mouse.click(...await center('沿借阅卡追查'));await heading('沿借阅卡追查').waitFor();
    await button('更改上级 · 情节',panel).click();
    const d=page.getByRole('dialog',{name:'更改上级主题'}),pick=d.getByRole('combobox');
    const option=await pick.locator('option').allInnerTexts(),n=option.findIndex(s=>s.includes('被撕掉一页的借阅卡'));
    assert.ok(n>=0);
    await pick.press('Home');for(let k=0;k<n;k++)await pick.press('ArrowDown');
    await button('确定',d).click();await d.waitFor({state:'hidden'});await button('更改上级 · 被撕掉一页的借阅卡',panel).waitFor();
    sameScale(states[1],await capture('pursuit',19,'沿借阅卡追查'));
  });
  await step('适配后再扩写结局',async()=>{
    await button('适配视图').click();const fit=await capture('fit',19);
    await page.mouse.click(...await center('真相在车站揭晓'));await heading('真相在车站揭晓').waitFor();
    await page.keyboard.press('Tab');
    const input=page.getByLabel('主题名称',{exact:true});
    const next='录音揭示母亲主动隐居，店主代为守信';
    await input.fill(next);await input.press('Enter');
    await heading(next).waitFor();sameScale(fit,await capture('ending',20,next));
    const work=await download(ctx,'ending');
    assert.equal(work.records.length,20);
    assert.equal(work.relations.length,2);
  });
}
