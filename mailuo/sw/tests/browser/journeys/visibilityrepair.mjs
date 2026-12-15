// Exercise the actual browser-side checksum path. Corrupt the transport only
// after the real service has committed. A checksum mismatch is repaired with
// a read at the same revision, never a second mutation.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,button,dir,openProject}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const original=await load(file),shown=structuredClone(original);
  const view=shown.views[0],layer=view.authoredDisplay.layers.find(l=>l.name==='小事件');
  assert.equal(layer.visible,false);
  layer.visible=true;
  await openProject('newton');
  const path='**/commit-layer-visibility',requests=[],replies=[];
  const show=button('显示「小事件」'),hide=button('隐藏「小事件」');
  const record=request=>{
    const operation=new URL(request.url()).pathname.split('/').at(-1);
    if(operation==='snapshot'||operation.startsWith('commit')||operation==='preview-layer-action')
      requests.push({operation,method:request.method(),format:request.headers()['x-mailuo-workspace'],
        input:request.method()==='POST'?request.postDataJSON():undefined});
  };
  async function compare(name,expected){
    assert.deepEqual(await download(ctx,name),expected);
    await button('关闭项目文件').click();
  }
  function check(index,visible){
    const request=requests[index],reply=replies[index];
    assert.equal(request.operation,'commit-layer-visibility');
    assert.equal(request.format,'delta-v1');
    assert.deepEqual(request.input,{expectedRevision:index,requestId:reply.receipt.requestId,
      intent:{viewId:view.id,action:{type:'visibility',id:layer.id,visible}}});
    assert.equal(reply.status,'committed');
    assert.equal(reply.revision,index+1);
    assert.equal(reply.receipt.committedRevision,index+1);
    assert.equal(reply.receipt.replayed,false);
    assert.equal(reply.workspaceDelta?.baseRevision,index);
    assert.match(reply.workspaceDelta.sha256,/^[0-9a-f]{64}$/);
    assert.ok(!Object.hasOwn(reply,'workspace'));
  }
  page.on('request',record);
  try{
    await step('正常显示小事件，仅一次增量回复即可还原整图',async()=>{
      const [response]=await Promise.all([page.waitForResponse(path),show.click()]);
      replies.push(await response.json());
      await hide.waitFor();
      assert.equal(requests.length,1);
      check(0,true);
      await compare('显示小事件',shown);
    });
    await step('服务已隐藏图层，传回的校验和故意损坏，自动补读同一版本',async()=>{
      await page.route(path,async route=>{
        const response=await route.fetch();
        const value=await response.json();
        replies.push(value);
        const delta=value.workspaceDelta;
        // Keep the digest syntactically valid so verification must compare
        // the reconstructed bytes with the digest received by the browser.
        const sha256=(delta.sha256[0]==='0'?'1':'0')+delta.sha256.slice(1);
        await route.fulfill({status:response.status(),json:{...value,workspaceDelta:{...delta,sha256}}});
      },{times:1});
      const [response]=await Promise.all([page.waitForResponse('**/snapshot'),hide.click()]);
      const repair=await response.json();
      assert.equal(repair.revision,2);
      assert.deepEqual(repair.workspace,original);
      await show.waitFor();
      check(1,false);
      assert.notEqual(requests[0].input.requestId,requests[1].input.requestId);
      assert.deepEqual(requests.map(r=>r.operation),['commit-layer-visibility','commit-layer-visibility','snapshot']);
      assert.equal(requests[2].method,'GET');
      assert.equal(await button('重新读取项目').count(),0);
      await compare('校验失败补读后',original);
    });
    await step('只撤销一次即回到显示状态，核对没有重复提交',async()=>{
      await button('撤销').click();await hide.waitFor();
      assert.equal(requests.length,4);
      assert.equal(requests[3].operation,'commit');
      assert.equal(requests[3].input.expectedRevision,2);
      assert.equal(requests[3].input.action.kind,'undo');
      await compare('撤销后',shown);
    });
  }finally{
    await page.unrouteAll({behavior:'wait'});page.off('request',record);
    await writeFile(join(dir,'requests.json'),JSON.stringify({requests,replies},null,2));
  }
}
