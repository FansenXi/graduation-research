// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs backtrack /tmp/backtrack 1440
import assert from 'node:assert/strict';
import {settle} from '../authoring/files.mjs';
import {gravity,printing,halley} from './linked.mjs';

export async function run({page,step,button,openProject}){
  const isaac='艾萨克·牛顿',comet='预言彗星再次回归';
  const up=button('沿来路返回'),down=button('向下读'),back=button('返回上一视点');
  const toolbar=page.getByRole('group',{name:'画布工具',exact:true});
  async function checkToolbarReturn(name){
    const target=toolbar.getByRole('button',{name,exact:true});
    assert.equal(await button(name).count(),1);
    assert.ok(await target.isVisible());
    const rect=await target.boundingBox(),fit=await toolbar.getByRole('button',{name:'适配视图'}).boundingBox();
    assert.ok(rect&&fit&&rect.x>=0&&rect.x+rect.width<=page.viewportSize().width);
    assert.ok(rect.y>fit.y+fit.height/2||rect.x>=fit.x+fit.width,'来路入口应紧跟适配视图，窄屏允许换行');
  }
  const heading=name=>page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name,exact:true});
  const mode=name=>page.getByRole('button',{name,exact:true,pressed:true});
  const view=page.getByRole('combobox',{name:'当前视图',exact:true});
  const camera=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera);

  // Read only the on-screen coordinates. All navigation goes through the UI.
  async function marker(id){
    const point=await page.evaluate(id=>{
      const rect=document.querySelector('.spatial-canvas-host').getBoundingClientRect();
      const node=window.__spatialDebug.diagnose().nodes.find(n=>
        n.kind==='record'&&n.entityId===id&&n.frame?.visible&&n.screen.inFront&&
        n.screen.x>=0&&n.screen.x<rect.width&&n.screen.y>=0&&n.screen.y<rect.height);
      if(node)return [rect.left+node.screen.x,rect.top+node.screen.y];
    },id);
    assert.ok(point,'画布内缺少节点 '+id);
    return point;
  }
  async function check(name,previous){
    await page.mouse.move(5,100);
    await heading(name).waitFor();
    await settle(page);
    await up.waitFor();
    assert.equal(await up.isEnabled(),!!previous,name+' 的返回状态');
    assert.equal(await back.count(),0,'分层阅读只保留一个返回入口');
    if(previous)assert.ok((await up.innerText()).includes(previous),'沿来路返回没有直接显示原记录');
    if(previous)for(const attr of ['title','aria-description']){
      const label=await up.getAttribute(attr);
      assert.ok(label?.includes(previous),attr+' 未指向「'+previous+'」：'+label);
    }
  }
  async function pick(id,name,previous){
    const before=await camera();
    await page.mouse.click(...await marker(id));
    await check(name,previous);
    assert.deepEqual(await camera(),before,'单击只改变选择');
  }
  async function navigate(control,name,previous){
    await control.click();
    await check(name,previous);
  }
  async function openReader(){
    await openProject('newton',{read:true});
    await step('逐层展开，打开详情',async()=>{
      await mode('逐层展开').waitFor();
      const details=button('详情');
      if(await details.getAttribute('aria-expanded')!=='true')await details.click();
      await settle(page);
    });
  }

  await openReader();
  await step('第一次单击引力，没有来路',()=>pick('guide:gravity',gravity));
  await step('跳过事件层单击牛顿，来处是引力',()=>pick('r:isaac',isaac,gravity));
  await step('沿来路返回直接返回引力，不经过棱镜实验',async()=>{
    const links=page.getByRole('group',{name:'层间导航'});
    assert.ok(await links.getByRole('button',{name:/^前往 .*棱镜/}).count()>0,'仍可主动查看其他事件');
    assert.doesNotMatch(await links.innerText(),/[↑↓]/,'关联目录不应显示额外的上行选项');
    await navigate(up,gravity);
  });
  await step('同层改选彗星，来处仍是引力',()=>pick('guide:comet',comet,gravity));
  await step('沿来路返回返回同层的引力',()=>navigate(up,gravity));
  await step('取消后重选引力，来路里没有重复的引力',async()=>{
    const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    await page.mouse.click(canvas.x+18,canvas.y+canvas.height-35);
    await heading(gravity).waitFor({state:'hidden'});
    await settle(page);
    assert.equal(await up.isEnabled(),true);
    await pick('guide:gravity',gravity);
  });
  await step('再次直接选牛顿',()=>pick('r:isaac',isaac,gravity));
  await step('滚轮拉远，沿来路回到引力',async()=>{
    await page.mouse.move(...await marker('r:isaac'));
    for(let i=0;i<8&&!await heading(gravity).isVisible();i++){
      await page.mouse.wheel(0,110);
      await page.waitForTimeout(240);
    }
    await check(gravity);
  });
  await step('切换俯视，仍在引力',async()=>{
    await button('俯视').click();
    await mode('俯视').waitFor();
    await check(gravity);
  });
  await step('向下读到呈交与印刷决定',()=>navigate(down,printing,gravity));
  await step('再向下读到哈雷',()=>navigate(down,halley,printing));
  const origin=await view.inputValue();
  const originView=await view.locator('option:checked').innerText();
  await step('从哈雷详情进入「从观测到出版」，命名图层只提供返回上一视点',async()=>{
    const locations=page.getByRole('group',{name:'其他视图中的同一记录'});
    await locations.waitFor();
    const target=locations.getByRole('button',{name:/在「从观测到出版」中查看/}).first();
    if(!await target.isVisible())await locations.locator('summary').click();
    await target.click();
    await page.getByRole('button',{name:'聚焦',pressed:false,exact:true}).waitFor();
    await heading(halley).waitFor();
    await settle(page);
    assert.equal(await view.inputValue(),'view:network');
    assert.equal(await up.count(),0);
    assert.ok(await back.isEnabled());
    await checkToolbarReturn('返回上一视点');
    const text=await back.innerText();
    assert.ok(text.includes(originView)&&text.includes(halley),'返回按钮应同时展示原视图与记录');
    assert.ok((await back.getAttribute('aria-description'))?.includes(originView));
  });
  await step('切换全图与聚焦，保留当前记录和跨视图来路',async()=>{
    await button('全图').click();
    await mode('全图').waitFor();
    await heading(halley).waitFor();
    await settle(page);
    await button('聚焦').click();
    await mode('聚焦').waitFor();
    await heading(halley).waitFor();
    await settle(page);
    assert.equal(await view.inputValue(),'view:network');
    assert.ok((await back.innerText()).includes(originView));
  });
  await step('返回上一视点，恢复原视图中的哈雷及其来路',async()=>{
    await navigate(back,halley,printing);
    await mode('俯视').waitFor();
    await checkToolbarReturn('沿来路返回');
    assert.equal(await view.inputValue(),origin);
  });
  await step('沿来路返回回到呈交与印刷决定',()=>navigate(up,printing,gravity));
  await step('再沿来路返回回到引力，来路已走完',()=>navigate(up,gravity));
  await step('回首页，重新开始阅读',async()=>{
    await button('返回工作区首页').click();
    await button('打开项目').waitFor();
  });
  await openReader();
  await step('第一次直接选人物牛顿，有相连的上层节点也不能返回',()=>pick('r:isaac',isaac));

  const event='1758 年末再次观测到彗星',edit='把 GK 改为 ½GK';
  await step('换到彗星预言，沿向下读进入观测',async()=>{
    await pick('guide:comet',comet,isaac);
    await navigate(down,event,comet);
    // Only the prediction and the observer are linked to this event
    // on this layer. The opposite end can be on another layer.
    const captions=page.locator('[data-relation-caption]:visible');
    assert.deepEqual((await captions.allTextContents()).sort(),['预言与后来的观测','帕利奇再次观测'].sort());
  });
  await step('从人物层的哈雷打开校改事件，核对来路和下层指向同一处',async()=>{
    await pick('r:halley',halley,event);
    await button('前往 小事件 · '+edit).click();
    await heading(edit).waitFor();await page.mouse.move(5,100);await settle(page);
    for(const action of [up,down]){
      assert.ok(await action.isEnabled());
      assert.ok((await action.getAttribute('aria-description')).includes(halley));
    }
    assert.match(await up.innerText(),/返回原视点/);
    assert.equal((await toolbar.innerText()).split(halley).length-1,1);
    assert.ok((await down.innerText()).includes(halley));
  });
  await step('向下读保留校改事件，再返回两次恢复哈雷原来的来路',async()=>{
    await navigate(down,halley,edit);
    await up.click();await heading(edit).waitFor();await settle(page);
    await navigate(up,halley,event);
  });
}
