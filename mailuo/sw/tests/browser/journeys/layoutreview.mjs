// Pause genuine authority replies and change their order/content. Exercise
// both decision orders, then compare the download to an untouched baseline.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,openProject,step,dir}=ctx;
  const editor=page.getByRole('complementary',{name:'图层编辑器'});
  const box=editor.getByRole('checkbox',{name:'自动排布',exact:true});
  const modal=page.getByRole('dialog',{name:'启用自动排布'});
  const confirm=button('启用自动排布',modal);
  const save=async name=>{
    const data=await download(ctx,name);await button('关闭项目文件').click();return data;
  };
  await openProject('newton');
  const initial=await save('操作前'),c=config(initial);
  const layer=c.layers.find(l=>l.visible&&c.nodeDisplays.some(n=>n.layerId===l.id&&n.position));
  const trials=['cancel','stale','changed','early','ok'].map(mode=>({
    mode,ready:Promise.withResolvers(),release:Promise.withResolvers(),sent:Promise.withResolvers(),
  }));
  let index=0;
  const report={previews:[],commits:[]};
  page.on('request',r=>{
    if(new URL(r.url()).pathname.endsWith('/commit-layer-action')){
      const {previewId,requestId,confirmManualLayout}=r.postDataJSON();
      report.commits.push({previewId,requestId,confirmManualLayout});
    }
  });
  await page.route('**/preview-layer-action',async route=>{
    const {requestId}=route.request().postDataJSON(),trial=trials[index++];
    const response=await route.fetch(),json=await response.json();
    report.previews.push({requestId,previewId:json.previewId,mode:trial.mode});
    trial.ready.resolve(response.status());await trial.release.promise;
    if(trial.mode==='stale')json.revision++;
    if(trial.mode==='changed')json.requiresConfirmation[0].name+='（已更名）';
    if(trial.mode==='early')json.requiresConfirmation=[];
    await route.fulfill({response,json});trial.sent.resolve();
  });
  const start=async trial=>{
    await box.click();await modal.waitFor();
    assert.equal(await trial.ready.promise,200);
    assert.ok((await modal.innerText()).includes(layer.name));
    assert.equal(report.commits.length,0);
  };
  const reject=async message=>{
    await modal.waitFor({state:'hidden'});
    await editor.getByRole('alert').filter({hasText:message}).waitFor();
    assert.equal(await box.isChecked(),false);assert.ok(await box.isEnabled());
    assert.equal(report.commits.length,0);
  };
  const [cancel,stale,changed,early,ok]=trials;
  try{
    await step('服务已生成预览，回复仍在途中，勾选后能立即决定',async()=>{
      await button('「'+layer.name+'」的更多操作').click();
      await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
      await start(cancel);
    });
    await step('取消后立即重新勾选，让上次回复迟到',async()=>{
      await button('取消',modal).click();await modal.waitFor({state:'hidden'});
      await start(stale);cancel.release.resolve();await cancel.sent.promise;
      assert.ok(await modal.isVisible());
    });
    await step('过期回复关闭自己的弹窗，保留手动坐标',async()=>{
      stale.release.resolve();await reject('工作区已变化');
    });
    await step('预览中图层名称已变化，原来的决定失效',async()=>{
      await start(changed);changed.release.resolve();await reject('图层或影响内容已变化');
    });
    await step('先确认再收到不匹配的删除范围，核对没有写入',async()=>{
      await start(early);await confirm.click();await modal.waitFor({state:'hidden'});
      assert.ok(await box.isDisabled());assert.equal(report.commits.length,0);
      early.release.resolve();await reject('图层或影响内容已变化');
      await button('关闭编辑面板').click();
      assert.deepEqual(await save('四次均未提交'),initial);
    });
    await step('确认成功仍需等待本次预览的核验',async()=>{
      await button('「'+layer.name+'」的更多操作').click();
      await page.getByRole('menuitem',{name:'编辑名称和定义'}).click();
      await start(ok);await confirm.click();await modal.waitFor({state:'hidden'});
      assert.ok(await box.isDisabled());assert.equal(report.commits.length,0);
    });
    await step('有效回复到达后只提交一次，撤销恢复原文件',async()=>{
      assert.equal(report.commits.length,0);
      const reply=page.waitForResponse('**/commit-layer-action');
      ok.release.resolve();assert.equal((await reply).status(),200);
      await editor.getByRole('checkbox',{name:'自动排布',exact:true,checked:true,disabled:false}).waitFor();
      await button('关闭编辑面板').click();await settle(page);
      const edited=await save('只提交最后一次');
      assert.equal(config(edited).layers.find(l=>l.id===layer.id).mailuoLayoutMode,'auto');
      const {previewId,requestId}=report.previews.at(-1);
      assert.equal(report.previews.length,trials.length);
      assert.deepEqual(report.commits,[{previewId,requestId,confirmManualLayout:true}]);
      await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
      assert.deepEqual(await save('撤销之后'),initial);
    });
  }finally{
    for(const trial of trials)trial.release.resolve();
    await page.unrouteAll({behavior:'wait'});
    await writeFile(join(dir,'decisions.json'),JSON.stringify(report,null,2));
  }
}
