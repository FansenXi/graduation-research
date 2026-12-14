// A committed visibility response is lost after the service has published it.
// Recovery must ask about that same request and restore the one undoable edit.
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {writeFile} from 'node:fs/promises';
import {download,load} from '../authoring/files.mjs';

export async function run(ctx){
  const {button,page,step,openProject,dir}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const original=await load(file),shown=structuredClone(original);
  const layer=shown.views[0].authoredDisplay.layers.find(l=>l.name==='小事件');
  assert.equal(layer.visible,false);
  layer.visible=true;
  await openProject('newton');
  const path='**/commit-layer-visibility',history=[],receipts=[];
  function record(request){
    const operation=new URL(request.url()).pathname.split('/').at(-1);
    if(operation.startsWith('commit')||operation==='preview-layer-action')
      history.push({operation,request:request.postDataJSON()});
  }
  const recover=button('重新读取项目'),show=button('显示「小事件」'),hide=button('隐藏「小事件」');
  page.on('request',record);
  try{
    await step('显示小事件，服务已提交但客户端未收到回复',async()=>{
      await page.route(path,async route=>{
        const response=await route.fetch();
        const {status,revision,receipt}=await response.json();
        receipts.push({status,revision,receipt});
        await route.abort('failed');
      },{times:1});
      await show.click();
      await recover.waitFor();
      assert.equal(history.length,1);
      assert.equal(history[0].operation,'commit-layer-visibility');
      const {requestId,expectedRevision}=history[0].request;
      assert.equal(expectedRevision,0);
      assert.deepEqual(receipts,[{status:'committed',revision:1,receipt:{requestId,committedRevision:1,replayed:false}}]);
    });
    await step('点击重新读取项目，核对同一请求的持久回执',async()=>{
      const [response]=await Promise.all([page.waitForResponse(path),recover.click()]);
      const {status,revision,receipt}=await response.json();
      receipts.push({status,revision,receipt});
      assert.equal(history.length,2);
      assert.deepEqual(history[1],history[0]);
      assert.deepEqual(receipts[1],{...receipts[0],receipt:{...receipts[0].receipt,replayed:true}});
      await recover.waitFor({state:'hidden'});
      await hide.waitFor();
      assert.equal(await hide.getAttribute('aria-pressed'),'true');
      assert.deepEqual(await download(ctx,'补查回执后'),shown);
      await button('关闭项目文件').click();
    });
    await step('一次撤销回到原图，下载核对无重复历史',async()=>{
      await button('撤销').click();
      await show.waitFor();
      assert.equal(history.length,3);
      assert.equal(history[2].request.expectedRevision,1);
      assert.equal(history[2].request.action.kind,'undo');
      assert.equal(await button('撤销').isEnabled(),false);
      assert.deepEqual(await download(ctx,'撤销后'),original);
    });
  }finally{
    await page.unrouteAll({behavior:'wait'});page.off('request',record);
    await writeFile(join(dir,'requests.json'),JSON.stringify({history,receipts},null,2));
  }
}
