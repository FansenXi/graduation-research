import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,openProject,button,dir}=ctx;
  const work=page.getByRole('navigation',{name:'工作模式'}),form=page.getByRole('complementary',{name:'研究编辑器'});
  const shelf=page.getByRole('region',{name:'项目资源',exact:true});
  const openList=button('关系',work);
  const list=shelf.getByRole('region',{name:'语义关系',exact:true});
  const entries=list.getByRole('button');
  const sizes={};
  async function record(name){
    await settle(page);
    const snapshot=await page.evaluate(()=>{
      const views=['.global-actions','.project-title','.bar-tools','.app-menus'].map(s=>{
        const el=document.querySelector(s),r=el.getBoundingClientRect();
        const missing=[...el.querySelectorAll('button,select')].filter(e=>{
          const b=e.getBoundingClientRect();
          return b.width>0&&(b.left<r.left-1||b.right>r.right+1||b.right>innerWidth+1);
        }).map(e=>e.getAttribute('aria-label')||e.innerText);
        return {view:s,w:r.width,scroll:el.scrollWidth-el.clientWidth,missing};
      });
      const entries=[...document.querySelectorAll('.project-resources button')].map(b=>({text:b.innerText,disabled:b.disabled}));
      return {views,entries};
    });
    sizes[name]=snapshot;
    await writeFile(join(dir,'shelf.json'),JSON.stringify(sizes,null,2));
    for(const view of snapshot.views){
      assert.deepEqual(view.missing,[],view.view);
      assert.ok(view.scroll<2,JSON.stringify(view));
    }
    return snapshot;
  }
  const confirm=page.getByRole('dialog',{name:'未应用的编辑'});
  const source=page.getByLabel('来源标题',{exact:true});
  let project;
  await openProject('demo');
  await step('核对项目工具栏入口',async()=>{
    project=await download(ctx,'original');
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    await record('tools');
    const names=await work.getByRole('button').allTextContents();
    assert.deepEqual(names,['文件','编辑','记录','关系','资料','视图','窗口']);
    assert.equal(await shelf.count(),0,'lists are lazy');
  });
  await step('打开关系列表，核对条数和参与者',async()=>{
    await openList.click();await list.waitFor();
    const info=await record('relations');
    assert.equal(info.entries.length,project.relations.length);
    assert.ok(info.entries.length>0&&info.entries.every(e=>!e.disabled));
    assert.equal(await form.isVisible(),false);
  });
  const close=button('关闭关系详情');
  const inspect=async()=>{
    await entries.first().click();await close.waitFor();await form.waitFor({state:'hidden'});
    assert.equal(await confirm.isVisible(),false);
    const details=page.getByRole('region',{name:'关系详情'});
    for(const name of ['叶宁','陈冬'])assert.ok((await details.innerText()).includes(name));
    assert.equal(await openList.getAttribute('aria-expanded'),'false');
    await list.waitFor({state:'hidden'});
  };
  await step('从菜单直达已有关系，点击后列表关闭',inspect);
  await step('选择新建关系，空表单可切换到已有关系',async()=>{
    await close.click();await openList.click();await button('新建关系').click();
    await button('建立关系',form).waitFor();
    await openList.click();await list.waitFor();
    await inspect();
  });
  await step('填写发信人后查看其他关系，继续编辑保留发信人',async()=>{
    await close.click();await openList.click();await button('新建关系').click();
    await form.getByLabel('选择发信人记录').selectOption({label:'叶宁'});
    await openList.click();await entries.first().click();await confirm.waitFor();
    await button('继续编辑',confirm).click();
    await button('移除发信人「叶宁」',form).waitFor();
    assert.equal(await close.isVisible(),false);
    assert.ok(await button('下载副本').isDisabled());
  });
  await step('明确放弃草稿后才切换，原有关系不变',async()=>{
    if(!await list.isVisible())await openList.click();
    await entries.first().click();await confirm.waitFor();
    await button('放弃并切换',confirm).click();
    await close.waitFor();await form.waitFor({state:'hidden'});
    assert.equal(await confirm.isVisible(),false);
  });
  await step('同在来源编辑器内，更换来源也先保护未应用的标题',async()=>{
    await close.click();await button('资料',work).click();await button('管理来源').click();
    const draft='另一个来源的未保存标题';
    await source.fill(draft);
    const group=button('资料',work);
    const target=shelf.getByRole('region',{name:'来源',exact:true}).getByRole('button').first();
    await group.click();await target.click();await confirm.waitFor();
    await button('继续编辑',confirm).click();assert.equal(await source.inputValue(),draft);
    if(!await target.isVisible())await group.click();
    await target.click();await button('放弃并切换',confirm).click();await confirm.waitFor({state:'hidden'});
    assert.equal(await source.inputValue(),project.sources[0].title);
  });
  await step('退出检查，下载项目核对记录、参与者和来源完整',async()=>{
    await button('关闭编辑面板').click();await settle(page);
    assert.deepEqual(await download(ctx,'after'),project);
  });
}
