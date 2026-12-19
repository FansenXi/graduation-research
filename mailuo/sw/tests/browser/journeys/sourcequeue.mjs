import {chooseCommand} from '../authoring/menus.mjs';
// Keep typing while the server has committed but its reply has not arrived.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download} from '../authoring/files.mjs';

export async function run(ctx,{lostReply=false,legacy=false}={}){
  const {page,button,step,dir}=ctx;
  const title=page.getByLabel('来源标题',{exact:true}),uri=page.getByLabel('链接或档案定位',{exact:true});
  const create=button('创建来源'),first=['Archive A','Box 1'],second=['Archive B','Box 2'];
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  const fill=async pair=>{
    for(const [field,value] of [[title,pair[0]],[uri,pair[1]]]){
      await field.click();await page.keyboard.press('Control+a');await page.keyboard.type(value);
    }
  };
  const draft=async()=>[await title.inputValue(),await uri.inputValue()];
  const data={requests:[]};
  const save=()=>writeFile(join(dir,'source-requests.json'),JSON.stringify(data,null,2));
  // Simulate an older handshake. The actual writes, history and all later
  // responses still come from the running project service.
  if(legacy)await page.route('**/api/sessions',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const response=await route.fetch(),snapshot=await response.json();
    // A pre-capability service already omits the entire handshake object.
    delete snapshot.capabilities?.directSourceCreation;
    await route.fulfill({response,json:snapshot});
  });
  await step('从首页新建空项目，在来源面板输入第一条资料',async()=>{
    await button('新建项目').click();await button('新建节点').waitFor();
    await chooseCommand(button,'资料','管理来源');await fill(first);assert.deepEqual(await draft(),first);
  });
  const handled=Promise.withResolvers(),release=Promise.withResolvers();
  page.on('request',request=>{
    const op=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview-source-authoring','commit-source-authoring'].includes(op))return;
    const {requestId,expectedRevision,direct,intent}=request.postDataJSON();
    data.requests.push({op,requestId,expectedRevision,direct:direct===true,title:intent.value.title});
  });
  await page.route('**/commit-source-authoring',async route=>{
    try{
      const response=await route.fetch();
      handled.resolve(response.status());await release.promise;
      if(lostReply)await route.fulfill({status:503,json:{error:'回执不可用'}});
      else await route.fulfill({response});
    }catch(e){handled.reject(e);throw e;}
  },{times:1});
  try{
    await step('暂扣第一条的实际提交回执，输入下一条资料',async()=>{
      let timer;
      try{
        await create.click();
        const status=await Promise.race([handled.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('未收到来源提交')),20000);})]);
        assert.equal(status,200);
      }finally{clearTimeout(timer);}
      assert.equal(await create.getAttribute('aria-busy'),'true');
      await fill(second);data.during=await draft();await save();assert.deepEqual(data.during,second);
    });
    await step(lostReply?'丢弃成功回执，重新读取项目并检查第二条草稿':'放行回执，核对已创建的第一条和仍在表单里的第二条',async()=>{
      release.resolve();
      if(lostReply)await button('重新读取项目').click();
      await page.locator('details.source-entry summary').filter({hasText:first[0]}).first().waitFor();
      await page.locator('button[aria-busy="true"]').filter({hasText:'创建来源'}).waitFor({state:'hidden'});
      data.after=await draft();await save();assert.deepEqual(data.after,second);
      assert.ok(await create.isVisible());
    });
    await step('按回车提交第二条，核对两次写入和撤销边界',async()=>{
      await uri.press('Enter');
      await page.locator('details.source-entry summary').filter({hasText:second[0]}).first().waitFor();
      await ready();assert.deepEqual(await draft(),['','']);
      const copy=async label=>{const w=await download(ctx,label);await button('关闭项目文件').click();return w;};
      const both=await copy('两条来源');
      assert.deepEqual(both.sources.map(s=>[s.title,s.uri]),[first,second]);
      assert.notEqual(both.sources[0].id,both.sources[1].id);
      await button('撤销').click();await ready();
      assert.deepEqual((await copy('一次撤销')).sources,[both.sources[0]]);
      await button('重做').click();await ready();
      assert.deepEqual(await copy('一次重做'),both);
      const commits=data.requests.filter(x=>x.op==='commit-source-authoring');
      assert.deepEqual(commits.map(x=>x.title),lostReply?[first[0],first[0],second[0]]:[first[0],second[0]]);
      if(lostReply)assert.deepEqual(commits[0],commits[1]);
      assert.notEqual(commits[0].requestId,commits.at(-1).requestId);
      if(legacy){
        assert.equal(data.requests.filter(x=>x.op==='preview-source-authoring').length,2);
        assert.ok(commits.every(r=>!r.direct));
      }else if(process.env.MAILUO_REQUIRE_DIRECT_SOURCES==='1'){
        assert.equal(data.requests.length,lostReply?3:2);
        assert.ok(commits.every(r=>r.direct));
      }
    });
  }finally{release.resolve();await page.unrouteAll({behavior:'wait'});await save();}
}
