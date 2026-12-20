import assert from 'node:assert/strict';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {startLayerMeaning} from './layermeaning.mjs';

export async function run(ctx){
  const {page,button,step,openProject,dir}=ctx;
  const {baseline,display,draw,meaning,captions}=await startLayerMeaning(ctx);
  const inspector=page.getByRole('region',{name:'关系详情'});
  const choose=button('选择本处显示的判断',inspector);
  const selection=page.getByRole('dialog',{name:'选择本处显示的判断'});
  const latest='联手破案',original='互不信任',later='分道扬镳';
  const history=async name=>{await button(name).click();await settle(page);};
  const opening=()=>meaning.getByRole('checkbox',{name:/图层0/});
  const here=()=>meaning.getByRole('checkbox',{name:/调查线/});
  const check=async expected=>{
    await page.mouse.move(8,96);await settle(page);
    await captions.filter({hasText:expected}).first().waitFor({timeout:4500});
    assert.deepEqual(await captions.allTextContents(),[expected]);
  };
  const inspect=async()=>{
    await captions.first().click();await inspector.waitFor();await settle(page);
  };
  const pin=async()=>{await choose.click();await selection.waitFor();};
  const confirm=async()=>{
    await button('应用',selection).click();await selection.waitFor({state:'hidden'});await settle(page);
  };
  const add=async()=>{
    await button('确认添加',meaning).click();await meaning.waitFor({state:'hidden'});await settle(page);
  };
  let paired,frozen,final;
  await step('反向连线，在调查线写下联手破案，原图继续只画互不信任',async()=>{
    await draw();
    assert.ok(await opening().isChecked());await opening().uncheck();
    assert.ok(await display.getByRole('radio',{name:'全部判断'}).isChecked());
    await display.getByRole('radio',{name:'仅本次判断'}).check();
  });
  await step('核对画面、角色和两个显示，隐藏的判断不出现在这处线的提示里',async()=>{
    await add();await check(latest);
    await captions.first().hover();await settle(page);
    const description=await captions.first().getAttribute('aria-description');
    assert.ok(description?.includes(latest)&&!description.includes(original),description);
    await page.mouse.move(8,96);
    paired=await download(ctx,'两章各有判断');
    const [r]=paired.relations;
    assert.equal(paired.relations.length,1);assert.equal(r.mailuoSemantics.items.length,2);
    assert.deepEqual(config(paired).relationDisplays.map(d=>d.mailuoVisibleSemanticIds),r.mailuoSemantics.items.map(item=>[item.id]));
    for(const d of config(paired).relationDisplays){
      assert.equal(d.relationId,r.id);assert.equal(d.branches.length,4);
    }
  });
  await step('一次撤销同时还原两处选择、关系、新类型和引用，再重做',async()=>{
    await history('撤销');
    const undone=await download(ctx,'撤销后');
    assert.deepEqual(config(undone),config(baseline));assert.deepEqual(undone.relations,baseline.relations);
    assert.deepEqual(undone.schema,baseline.schema);
    await history('重做');await check(latest);
    const redone=await download(ctx,'重做后');
    assert.deepEqual(config(redone),config(paired));assert.deepEqual(redone.relations,paired.relations);
  });
  await step('核对删除保护，取消唯一勾选后不能保存空连线，按 Esc 内容不变',async()=>{
    await inspect();
    const row=inspector.locator('.semantic-item').filter({hasText:latest});
    await row.locator('summary').click();
    await button('移除判断',row).click();
    const remove=page.getByRole('dialog',{name:'移除判断'});
    assert.match(await remove.getByRole('alert').innerText(),/调查线.*只显示/);
    assert.ok(await button('确认移除',remove).isDisabled());
    await button('取消',remove).click();
    await pin();
    await selection.getByRole('checkbox',{name:/联手破案/}).uncheck();
    assert.ok(await button('应用',selection).isDisabled());
    await selection.getByRole('alert').waitFor();
    await page.keyboard.press('Escape');await selection.waitFor({state:'hidden'});
    await check(latest);assert.deepEqual(await download(ctx,'取消后'),paired);
  });
  await step('在调查线也勾选互不信任，固定当前两项',async()=>{
    await pin();await selection.getByRole('checkbox',{name:/互不信任/}).check();
    assert.ok(await selection.getByRole('radio',{name:'仅所选判断'}).isChecked());
  });
  await step('两项合并显示，撤销和重做只改变本处范围',async()=>{
    await confirm();await check(original+' · '+latest);
    frozen=await download(ctx,'固定两项');
    assert.deepEqual(frozen.relations,paired.relations);
    assert.deepEqual(config(frozen).relationDisplays[0],config(paired).relationDisplays[0]);
    assert.equal(config(frozen).relationDisplays[1].mailuoVisibleSemanticIds.length,2);
    await history('撤销');await check(latest);
    await history('重做');await check(original+' · '+latest);
  });
  await step('新增第三项判断，两处均未自动勾选，只让原图显示新判断',async()=>{
    await inspect();
    await button('再加一种关系',inspector).click();await meaning.waitFor();
    await meaning.getByText('原有连线显示新判断 · 0 / 2',{exact:true}).click();
    assert.equal(await opening().isChecked(),false);assert.equal(await here().isChecked(),false);
    await opening().check();
    await button('自定义名称',meaning).click();await meaning.getByLabel('类型名称').fill(later);
  });
  await step('原图多一项，调查线仍然只画两项，核对下载的三组角色',async()=>{
    await add();await check(original+' · '+latest);
    const saved=await download(ctx,'三项共享判断'),[r]=saved.relations;
    assert.equal(saved.relations.length,1);
    const [a,b,c]=r.mailuoSemantics.items.map(i=>i.id);
    assert.deepEqual(config(saved).relationDisplays.map(d=>d.mailuoVisibleSemanticIds),[[a,c],[a,b]]);
    assert.deepEqual(config(saved).relationDisplays.map(d=>d.branches.length),[6,6]);
  });
  await step('让调查线恢复自动显示全部，原图继续保留自己的两项',async()=>{
    await inspect();await pin();
    await selection.getByRole('radio',{name:/含以后新增/}).check();
    await confirm();await check([original,latest,later].join(' · '));
    const restored=await download(ctx,'自动显示');
    assert.equal(config(restored).relationDisplays[1].mailuoVisibleSemanticIds,undefined);
    assert.equal(config(restored).relationDisplays[0].mailuoVisibleSemanticIds.length,2);
    await history('撤销');await check(original+' · '+latest);
  });
  await step('单独显示第一章，在预览前核对第一章标题',async()=>{
    await button('显示「图层0」').click();await button('隐藏「调查线」').click();
    await button('选择「图层0」').click();await button('适配视图').click();
    await check(original+' · '+later);
    final=await download(ctx,'分章终稿');
  });
  const preview=async()=>{
    await button('预览').click();await button('查看「图层0」图层').click();
    await check(original+' · '+later);await inspect();
    const text=await inspector.innerText();
    assert.ok(text.includes(original)&&text.includes(later)&&!text.includes(latest),text);
    assert.equal(await choose.count(),0);
  };
  await step('读者点线核对两项判断，详情中也没有调查线专属内容',preview);
  await step('从项目文件返回首页',async()=>{
    await button('返回编辑').click();await button('返回工作区首页').click();
    const warning=button('返回首页');await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await warning.click();await button('新建项目').waitFor();
  });
  await openProject(join(dir,'分章终稿.mlproj'));
  await step('重新打开下载的文件，核对范围和原始共享关系',async()=>{
    await button('选择「图层0」').click();await button('适配视图').click();
    await check(original+' · '+later);
    await page.locator('.project-unsaved-state').filter({hasText:'与原文件内容相同'}).waitFor();
  });
  const status=page.locator('.project-unsaved-state');
  await step('打开另一章的显示，顶栏应明确仅图层显隐与原文件不同',async()=>{
    await button('显示「调查线」').click();await button('隐藏「调查线」').waitFor();
    await status.filter({hasText:'仅图层显隐与原文件不同'}).waitFor({timeout:3200});
    assert.ok(await status.evaluate(el=>el.scrollWidth<=el.clientWidth),'文件状态应完整可见');
  });
  await step('文件面板与离开确认均说明改动范围，取消后继续',async()=>{
    await button('项目文件').click();
    await page.getByRole('status',{name:'文件状态'}).getByText('仅图层显隐与当前内容不同',{exact:true}).waitFor();
    await button('关闭项目文件').click();await button('返回工作区首页').click();
    const guard=page.getByRole('dialog',{name:'未保存的修改'});
    await guard.getByText('仅图层显隐未写回',{exact:true}).waitFor();
    await button('取消',guard).click();
  });
  await step('撤销显隐后与原文件同步，下载内容与重开前一致',async()=>{
    await history('撤销');await status.filter({hasText:'与原文件内容相同'}).waitFor({timeout:3200});
    assert.deepEqual(await download(ctx,'重开副本'),final);
  });
  await step('临时查看隐藏图层后从文件菜单打开副本，编辑目标和画布都应回到可见层',async()=>{
    await button('选择「调查线」').click();
    await button('保留显示「调查线」').waitFor();
    assert.equal(await button('选择「调查线」').getAttribute('aria-pressed'),'true');
    await button('项目文件').click();
    const chooser=page.waitForEvent('filechooser');
    await button('打开项目').click();
    await (await chooser).setFiles(join(dir,'重开副本.mlproj'));
    await page.getByRole('status',{name:'文件状态'}).getByText('重开副本.mlproj',{exact:true}).waitFor();
    await button('关闭项目文件').click();
    if(await button('进入编辑').isVisible()){await button('进入编辑').click();await button('预览').waitFor();}
    await button('显示「调查线」').waitFor();
    await check(original+' · '+later);
    assert.equal(await button('选择「图层0」').getAttribute('aria-pressed'),'true');
    assert.equal(await button('选择「调查线」').getAttribute('aria-pressed'),'false');
    assert.deepEqual(await download(ctx,'临时查看后打开副本'),final);
  });
  await step('第三章引用共享关系前选择一项，下载后原两章和共享判断不变',async()=>{
    await button('新建图层').click();
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    await panel.getByLabel('新图层名称').fill('尾声');await button('添加图层',panel).click();
    const status=panel.getByRole('status').filter({hasText:'尾声'});
    for(const [i,name] of ['林舟','顾寒'].entries()){
      await panel.getByLabel('引用已有记录').selectOption({label:name});await button('添加节点',panel).click();
      await status.getByText(new RegExp((i+1)+' 个节点')).waitFor();
    }
    await panel.getByLabel('引用已有关系').selectOption(final.relations[0].id);
    await panel.getByText('全部判断',{exact:true}).waitFor();
    await button('选择本处显示的判断',panel).click();
    for(const name of [latest,original])await selection.getByRole('checkbox',{name:new RegExp(name)}).uncheck();
    await confirm();await panel.getByText('仅所选 1 / 3',{exact:true}).waitFor();
    await button('添加连线',panel).click();await status.getByText(/2 个节点 · 1 条关系/).waitFor();
    await button('关闭编辑面板').click();
    const saved=await download(ctx,'尾声引用一项');
    assert.deepEqual(saved.relations,final.relations);
    const previous=config(final).relationDisplays,after=config(saved);
    const id=after.layers.find(layer=>layer.name==='尾声').id;
    assert.deepEqual(after.relationDisplays.filter(d=>d.layerId!==id),previous);
    const newLines=after.relationDisplays.filter(d=>d.layerId===id);
    assert.equal(newLines.length,1);
    assert.deepEqual(newLines[0].mailuoVisibleSemanticIds,[final.relations[0].mailuoSemantics.items[2].id]);
    assert.equal(newLines[0].branches.length,6);
  });
}
