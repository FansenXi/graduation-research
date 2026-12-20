import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';

// No scripted route changes or direct application commands. Every action
// starts from the same visible controls as the reader and the author.
export async function run(ctx){
  const {page,step,button,openProject,dir,width,height}=ctx;
  const bar=page.getByRole('navigation',{name:'工作模式',exact:true});
  const menu=name=>button(name,bar);
  const panel=name=>page.getByRole('group',{name:name==='窗口'?'窗口布局':name+'菜单',exact:true});
  const focused=async locator=>assert.ok(await locator.evaluate(el=>el===document.activeElement),
    'current focus: '+await page.evaluate(()=>document.activeElement.outerHTML.slice(0,165)));
  const closed=async()=>{
    await bar.locator('button[aria-expanded=true]').waitFor({state:'hidden'});
    assert.equal(await page.locator('.workbench-menu').count(),0);
  };
  const unique=async name=>{
    await panel(name).waitFor();
    assert.equal(await menu(name).getAttribute('aria-expanded'),'true');
    assert.equal(await page.locator('.workbench-menu').count(),1);
    assert.equal(await button('关闭项目文件').isVisible(),false);
  };
  let baseline;
  await openProject('newton');
  await step('检查菜单、状态和切换视图是否被顶栏裁切',async()=>{
    baseline=await download(ctx,'检查前');await closed();
    const measurements=[];
    for(const w of [900,960,1024,1152,1280,1440,width]){
      await page.setViewportSize({width:w,height});
      const result=await page.evaluate(()=>{
        const root=document.querySelector('.bar');
        const box=root.getBoundingClientRect();
        const groups=Array.from(root.children,el=>({
          id:el.className,hidden:el.scrollWidth-el.clientWidth,width:el.getBoundingClientRect().width,
        }));
        const missing=Array.from(root.querySelectorAll('button, select'),el=>{
          const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
          if(r.width&&(r.left<box.left-1||r.right>box.right+1||r.bottom>box.bottom+1||
              !el.contains(document.elementFromPoint(x,y))))return el.getAttribute('aria-label')||el.textContent;
        }).filter(Boolean);
        return {width:innerWidth,missing,groups};
      });
      measurements.push(result);
    }
    await writeFile(join(dir,'geometry.json'),JSON.stringify(measurements,null,2));
    for(const result of measurements){
      assert.deepEqual(result.missing,[],JSON.stringify(result));
      for(const group of result.groups.filter(g=>['app-menus','bar-tools','global-actions'].includes(g.id)))
        assert.ok(group.hidden<2,JSON.stringify(result));
    }
    await settle(page);
  });
  await step('点击菜单切换或再次点击收起，点标题和滚动条内侧不应关闭',async()=>{
    await menu('资料').click();await unique('资料');
    await panel('资料').getByRole('region',{name:'来源',exact:true}).locator('.resource-total').click();
    await unique('资料');await menu('关系').click();await unique('关系');
    await menu('关系').click();await closed();
    await menu('记录').click();await unique('记录');
    await page.locator('.project-unsaved-state').click();await closed();
    await menu('项目文件').click();await button('关闭项目文件').waitFor();
    await menu('窗口').click();await unique('窗口');
  });
  await step('Escape 恢复按钮焦点，键盘从文件逐项切换到关系',async()=>{
    await page.keyboard.press('Escape');await closed();await focused(menu('窗口'));
    await page.keyboard.press('ArrowRight');await focused(menu('项目文件'));
    await page.keyboard.press('ArrowDown');await focused(button('下载项目副本'));
    await page.keyboard.press('ArrowRight');await unique('编辑');
    await page.keyboard.press('ArrowRight');await unique('记录');
    await page.keyboard.press('ArrowRight');await unique('关系');
    await focused(button('新建关系'));
  });
  await step('键盘移动、搜索、空结果和焦点离开',async()=>{
    await page.keyboard.press('End');
    await focused(panel('关系').getByRole('button').last());
    await page.keyboard.press('Home');await focused(button('新建关系'));
    await page.keyboard.press('ArrowDown');
    await focused(button('引用已有关系',panel('关系')));await page.keyboard.press('ArrowDown');
    await focused(button('关系类型',panel('关系')));await page.keyboard.press('ArrowDown');
    const input=panel('关系').getByRole('searchbox');await focused(input);
    await page.keyboard.insertText('无此人物');await input.press('ArrowLeft');
    await unique('关系');
    assert.equal(await input.evaluate(el=>el.selectionStart),3);
    await page.keyboard.press('Tab');await closed();await focused(menu('资料'));
    await page.keyboard.press('ArrowUp');await unique('资料');
    await focused(panel('资料').getByRole('button').last());
    await page.keyboard.press('Shift+Tab');await closed();await focused(menu('关系'));
  });
  await step('跨菜单键盘切换后只留当前菜单，浏览器焦点丢失时收起',async()=>{
    await page.keyboard.press('Enter');await unique('关系');
    await page.keyboard.press('ArrowLeft');await unique('记录');
    await page.keyboard.press('ArrowLeft');await unique('编辑');
    await page.keyboard.press('ArrowLeft');await focused(button('下载项目副本'));
    await page.keyboard.press('Escape');await closed();await focused(menu('项目文件'));
    // Playwright keeps background tabs focused unless focus emulation is
    // disabled on both tabs. Let Chromium itself generate the focus events.
    const context=page.context(),second=await context.newPage();
    const first=await context.newCDPSession(page),other=await context.newCDPSession(second);
    const log=[];
    try{
      await Promise.all([first,other].map(c=>c.send('Emulation.setFocusEmulationEnabled',{enabled:false})));
      await page.bringToFront();
      for(const name of ['项目文件','编辑','记录','关系','资料','视图','窗口']){
        await menu(name).click();
        assert.equal(await menu(name).getAttribute('aria-expanded'),'true');
        const probe=await page.evaluateHandle(()=>{
          const result={focused:document.hasFocus(),trusted:false};
          window.addEventListener('blur',event=>{result.trusted=event.isTrusted;},{once:true});
          return result;
        });
        await second.bringToFront();
        await closed();
        const state=await probe.evaluate(result=>({...result,left:!document.hasFocus()}));
        await probe.dispose();
        assert.deepEqual(state,{focused:true,trusted:true,left:true},name);
        log.push({name,...state});
        await page.bringToFront();await closed();
      }
      await writeFile(join(dir,'focus.json'),JSON.stringify(log,null,2));
    }finally{
      await first.send('Emulation.setFocusEmulationEnabled',{enabled:true});
      await second.close();await first.detach();
    }
    await menu('视图').click();await unique('视图');
  });
  await step('执行命令关闭菜单，再次显示层级，不改变项目',async()=>{
    assert.equal(await panel('视图').getByRole('button',{name:/层级/}).count(),0);
    await button('适配视图',panel('视图')).click();await closed();
    const hierarchy=panel('窗口').getByRole('group',{name:'层级面板布局'});
    await menu('窗口').click();await button('关闭',hierarchy).click();await closed();
    const dock=page.getByRole('complementary',{name:'层级面板'});
    await dock.waitFor({state:'hidden'});
    await menu('窗口').click();assert.equal(await button('关闭',hierarchy).getAttribute('aria-pressed'),'true');
    await button('停靠左侧',hierarchy).click();await closed();
    await dock.waitFor();await settle(page);
    assert.deepEqual(await download(ctx,'检查后'),baseline);
  });
  await step('快捷下载失败时显示原因，从文件菜单重试后收起',async()=>{
    await page.route('**/export',route=>route.fulfill({status:409,json:{error:'暂时无法导出'}}),{times:1});
    await button('下载副本').click();
    const files=page.getByRole('region',{name:'项目文件'});
    await files.getByRole('alert').filter({hasText:'无法下载项目副本'}).waitFor({timeout:5000});
    const [file]=await Promise.all([page.waitForEvent('download'),button('下载项目副本',files).click()]);
    await file.saveAs(join(dir,'重试副本.mlproj'));
    assert.equal(await files.getByRole('alert').count(),0);
    await page.keyboard.press('Escape');await closed();
  });
  const types=async kind=>{
    await menu(kind).click();await unique(kind);
    await button(kind+'类型',panel(kind)).click();await closed();
  };
  const record=page.getByLabel('类型名称',{exact:true}),relation=page.getByLabel('关系类型名称',{exact:true});
  const pending=page.getByRole('dialog',{name:'未应用的编辑'}),draft='未发布的口述史';
  await step('从记录菜单打开记录类型，填写名称，重复进入时保留草稿',async()=>{
    await types('记录');await record.fill(draft);
    assert.equal(await relation.count(),0);
    await types('记录');assert.equal(await record.inputValue(),draft);
    assert.equal(await pending.count(),0);
  });
  await step('同一套类型管理切换到关系，也须先处理记录草稿',async()=>{
    await types('关系');await pending.waitFor();await button('继续编辑',pending).click();
    assert.equal(await record.inputValue(),draft);assert.equal(await relation.count(),0);
    await types('关系');await button('放弃并切换',pending).click();
    await relation.waitFor();
    assert.equal(await record.count(),0);
    assert.equal(await page.getByLabel('角色 1 名称').inputValue(),'起点');
    assert.equal(await page.getByLabel('角色 2 名称').inputValue(),'终点');
    await relation.fill('人物访谈');
  });
  await step('反向切换也保护角色和名称，放弃后新表单干净，项目未改变',async()=>{
    const role=page.getByLabel('角色 1 名称');
    await role.fill('采访人');await types('记录');await button('继续编辑',pending).click();
    assert.equal(await relation.inputValue(),'人物访谈');assert.equal(await role.inputValue(),'采访人');
    await types('记录');await button('放弃并切换',pending).click();
    assert.equal(await record.inputValue(),'');await types('关系');
    assert.equal(await relation.inputValue(),'');assert.equal(await role.inputValue(),'起点');
    await button('关闭编辑面板').click();assert.deepEqual(await download(ctx,'放弃类型草稿'),baseline);
  });
}
