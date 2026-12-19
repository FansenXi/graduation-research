import {chooseCommand} from '../authoring/menus.mjs';
// The catalog, session and snapshots come from real UI actions. Only the
// first attempted creation after returning home is held and rejected.
import assert from 'node:assert/strict';

export async function run({page,step,button}){
  const create=button('新建项目');
  const region=page.getByRole('region',{name:'项目',exact:true});
  const rows=region.locator('.project-row');
  const history=rows.locator('.history-branches');
  const topic='第一章';
  let id;
  await step('新建项目并保存两个命名快照',async()=>{
    await create.click();await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(topic);
    await button('创建节点').click();
    await page.getByRole('main').getByText(topic,{exact:true}).first().waitFor();
    await button('关闭编辑面板').click();
    id=new URL(page.url()).searchParams.get('project-session');
    assert.ok(id);
    await button('项目文件').click();
    await page.getByRole('status',{name:'文件状态'}).getByText('本机 · 最近项目',{exact:true}).waitFor();
    assert.equal(await button('写回原文件').count(),0);
    assert.equal(await button('下载项目副本').isEnabled(),true);
    await chooseCommand(button,'项目文件','版本快照');
    for(const label of ['初稿','清样']){
      await page.getByLabel('快照名称').fill(label);
      await button('保存命名快照').click();
      await page.getByRole('button',{name:new RegExp('^预览快照 '+label+' · 修订 ')}).waitFor();
    }
    await button('关闭版本快照').click();
  });
  await step('从项目返回首页，展开历史分支并查看会话身份',async()=>{
    await button('返回工作区首页').click();
    const alert=page.getByRole('dialog',{name:'未保存的修改'});
    await alert.or(region).first().waitFor();
    if(await alert.isVisible())await button('返回首页',alert).click();
    await history.locator('summary').waitFor();
    assert.equal(await history.locator('.session-node').count(),0);
    await history.locator('summary').click();
    await history.getByRole('link',{name:/^预览快照 初稿/}).waitFor();
    assert.equal(await history.locator('.checkpoint-content').count(),2);
    await history.locator('.session-technical summary').click();
    await history.getByText('会话 ID：'+id,{exact:true}).waitFor();
  });
  let release,attempts=0;
  const held=new Promise(resolve=>{release=resolve;});
  const intercept=async route=>{
    if(route.request().method()!=='POST')return route.continue();
    attempts++;
    await held;
    await route.fulfill({status:503,json:{error:'验收时模拟创建失败'}});
  };
  await page.route('**/api/sessions',intercept);
  try{
    await step('暂扣新建请求，确认已有项目仍展开且不会误入会话',async()=>{
      const posted=page.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/api/sessions'));
      await create.click();await posted;
      await page.getByRole('status').filter({hasText:'正在准备项目'}).waitFor();
      assert.ok(await create.isDisabled());
      await page.locator('.saved-workspaces[inert] .history-branches[open] .session-technical[open]').waitFor();
    });
    await step('创建失败，查看原先展开的快照和身份，核对只提交一次',async()=>{
      release();await page.getByRole('alert').waitFor();
      assert.equal(attempts,1);assert.ok(await create.isEnabled());
      await history.getByText('会话 ID：'+id,{exact:true}).waitFor();
      await history.getByRole('link',{name:/^预览快照 清样/}).waitFor();
      await history.locator('summary').first().click();
      await history.locator('.session-node').waitFor({state:'detached'});
    });
  }finally{release();await page.unroute('**/api/sessions',intercept);}
  await step('再次展开历史并从原会话链接打开，复核首节点和撤销',async()=>{
    await history.locator('summary').first().press('Enter');
    assert.equal(await history.locator('.session-node').count(),1);
    await history.getByRole('link',{name:/^打开/}).click();
    await page.getByRole('main').getByText(topic,{exact:true}).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get('project-session'),id);
    assert.ok(await button('撤销').isEnabled());
  });
}
