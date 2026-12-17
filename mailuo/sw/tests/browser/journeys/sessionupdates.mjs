import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

// Two independent service clients, both opened through the home screen.
// Observe the actual requests. Neither client injects a project revision.
export async function run(ctx){
  const {page,step,button,dir}=ctx;
  const root='标本目录',addition='第二批采集',draft='尚未确认的分类';
  const {count}=readingMap(ctx);
  const name=page.getByRole('textbox',{name:'节点名称'});
  const form=page.getByRole('form',{name:'新建节点'});
  const requests=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname.split('/').at(-1);
    if(path==='snapshot'||path==='revision')requests.push({path,ms:performance.now()});
  });
  await step('新建标本目录，进入画布建点',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const title=page.getByLabel('名称',{exact:true});
    await title.fill(root);await title.press('Enter');
    await count(1);await button('关闭编辑面板').click();
    await button('画布建点').click();await settle(page);
  });
  await step('留下未提交的节点名称',async()=>{
    const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
    const box=await canvas.boundingBox();
    await page.mouse.click(box.x+box.width*.25,box.y+box.height*.32);
    await name.fill(draft);
  });
  const prior=requests.filter(r=>r.path==='snapshot').length;
  const peer=await page.context().browser().newPage({viewport:page.viewportSize(),locale:'zh-CN'});
  peer.setDefaultTimeout(15000);
  const errors=[];
  const other=readingMap({...ctx,page:peer});
  peer.on('pageerror',e=>errors.push(e.message));
  try{
    await step('另一窗口从首页进入同一会话，新增同级主题',async()=>{
      await peer.goto(new URL('/',page.url()).href);
      await peer.getByRole('link',{name:'打开项目'+root,exact:true}).click();
      await other.count(1);await settle(peer);
      await peer.mouse.click(...await other.center(root));await other.heading(root).waitFor();
      await button('添加同级主题',peer).click();
      const title=peer.getByLabel('主题名称',{exact:true});
      await title.fill(addition);await title.press('Enter');
      await other.heading(addition).waitFor();await other.count(2);
      await peer.screenshot({path:join(dir,'另一个窗口.png')});
    });
    await step('当前窗口看到版本提示，原草稿和画布都保留',async()=>{
      await page.getByRole('status').filter({hasText:'当前会话有新修改。请先处理当前输入'}).waitFor();
      assert.equal(await name.inputValue(),draft);
      await count(1);
      assert.equal(requests.filter(r=>r.path==='snapshot').length,prior);
    });
    await step('取消草稿，自动读入另一窗口的主题',async()=>{
      await button('取消',form).click();
      await count(2);
      assert.equal(await form.count(),0);
      assert.equal(requests.filter(r=>r.path==='snapshot').length,prior+1);
      await page.keyboard.press('Escape');
    });
    await step('另一窗口撤销，当前窗口无需额外操作即可看到结果',async()=>{
      await button('撤销',peer).click();await other.count(1);
      await count(1);
      assert.equal(requests.filter(r=>r.path==='snapshot').length,prior+2);
      const contents=await download(ctx,'核对两窗口同步');
      assert.deepEqual(contents.records.map(r=>r.fields.name),[root]);
      assert.deepEqual(errors,[]);
    });
  }finally{
    await peer.close();
    await writeFile(join(dir,'revision-requests.json'),JSON.stringify(requests,null,2));
  }
}
