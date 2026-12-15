// Change a cited relation's recipient, including the separate impact review.
import assert from 'node:assert/strict';
import {constants,copyFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  return runParticipantEdit(ctx);
}
export async function runParticipantEdit(ctx,hold=false){
  const {page,button,step,openProject,dir}=ctx,measure=edgeResponse(ctx,{collect:!hold});
  const source=new URL('../../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
  const copy=join(dir,'带引文的关系副本.mlproj');await copyFile(source,copy,constants.COPYFILE_EXCL);const bytes=await readFile(copy);
  const save=async name=>{const w=await download(ctx,name);await button('关闭项目文件').click();return w;};
  const panel=page.getByRole('region',{name:'关系详情'}),form=page.getByRole('complementary',{name:'研究编辑器'});
  const impact=page.getByRole('dialog',{name:'关系参与者影响'});
  const confirmations=[];
  if(hold){
    page.on('request',request=>{
      const operation=new URL(request.url()).pathname.split('/').at(-1);
      if(operation==='preview-participants'||operation==='commit-participants')
        confirmations.push({operation,payload:request.postDataJSON()});
    });
    if(process.env.MAILUO_LEGACY_PARTICIPANTS==='1'){
      await page.route('**/preview-participants',async route=>{
        const response=await route.fetch(),body=await response.json();
        delete body.resolveOnCommit;
        await route.fulfill({response,json:body});
      });
    }
  }
  await openProject(copy);let before,after;
  await step('下载原关系并通过画布打开详情',async()=>{
    before=await save('参与者修改前');await settle(page);const frame=await inspectLayer(page,before,'通信');
    assert.deepEqual(frame.errors,[]);assert.deepEqual(frame.missing,[]);const point=frame.relations[0].click;assert.ok(point);
    const canvas=page.locator('.spatial-canvas-host canvas:visible').first();
    await measure(canvas,{name:'关系参与者 · 打开详情',event:'click',complete:{kind:'visible',selector:'[aria-label="关系详情"]'}},
      ()=>page.mouse.click(point.x,point.y));
  });
  await step('打开关系编辑并移除原收件人',async()=>{
    const open=button('编辑该关系',panel);
    await measure(open,{name:'关系参与者 · 打开编辑',event:'click',complete:{kind:'visible',selector:'[aria-label="收件人参与者"]'}},()=>open.click());
    const remove=button('移除收件人「乙」',form);
    await measure(remove,{name:'关系参与者 · 移除乙',event:'click',complete:{all:[
      {kind:'hidden',selector:'button[aria-label="移除收件人「乙」"]'},
      {kind:'text',selector:'[aria-label="收件人参与者"] [role="status"]',text:'缺 1'}]}},()=>remove.click());
  });
  await step('选择丙作为新收件人',async()=>{
    const choice=form.getByLabel('选择收件人记录',{exact:true});
    assert.equal((await choice.locator('option').allTextContents()).at(-1),'丙');await choice.click();await page.keyboard.press('Escape');
    await measure(choice,{name:'关系参与者 · 选择丙',event:'keydown',key:'End',
      complete:{kind:'button',label:'移除收件人「丙」'}},()=>page.keyboard.press('End'));
  });
  await step('保存参与者，查看影响确认',async()=>{
    const submit=button('保存参与者',form);
    await measure(submit,{name:'关系参与者 · 打开影响确认',event:'click',
      complete:{kind:'visible',selector:'dialog[open][aria-label="关系参与者影响"]'}},()=>submit.click());
    await impact.getByLabel('通信 · 收件人 · 乙').waitFor();
    if(hold)assert.ok(await button('确认修改',impact).isDisabled());
  });
  const select=async()=>{
    const choice=impact.getByLabel('通信 · 收件人 · 乙');await choice.click();await page.keyboard.press('Escape');
    await measure(choice,{name:'关系参与者 · 选择显示方式',event:'keydown',key:'ArrowDown',
      complete:{kind:'value',selector:'select[aria-label="通信 · 收件人 · 乙"]',value:'__hide__'}},()=>page.keyboard.press('ArrowDown'));
    return choice;
  };
  if(hold){
    const gate=Promise.withResolvers();
    await page.route('**/commit-participants',async route=>{await gate.promise;await route.continue();});
    try{
      await step('暂扣确认请求，检查选择、取消与重复提交状态',async()=>{
        const choice=await select(),confirm=button('确认修改',impact);
        await Promise.all([page.waitForRequest('**/commit-participants'),confirm.click()]);
        await page.keyboard.press('Escape');
        assert.ok(await impact.isVisible());
        assert.ok(await choice.isDisabled());assert.ok(await button('取消',impact).isDisabled());
        assert.equal(await confirm.getAttribute('aria-busy'),'true');
        assert.equal(await choice.inputValue(),'__hide__');
        const legacy=process.env.MAILUO_LEGACY_PARTICIPANTS==='1';
        assert.deepEqual(confirmations.map(c=>c.operation),legacy?['preview-participants','preview-participants','commit-participants']:['preview-participants','commit-participants']);
        const commit=confirmations.at(-1).payload;
        assert.equal(commit.requestId,confirmations.at(-2).payload.requestId);
        assert.deepEqual(Object.values(legacy?commit.intent.choices:commit.resolutions),['__hide__']);
      });
    }finally{gate.resolve();}
    await step('放行请求，结果只提交一次',async()=>{
      await impact.waitFor({state:'hidden'});
      await page.getByRole('status').filter({hasText:'已保存关系'}).waitFor();
      assert.equal(confirmations.filter(c=>c.operation==='commit-participants').length,1);
    });
  }else await step('选择该层暂不显示，确认更改',async()=>{
    await select();
    const confirm=button('确认修改',impact);
    const sample=await measure(confirm,{name:'关系参与者 · 确认',event:'click',complete:{all:[
      {kind:'hidden',selector:'dialog[open][aria-label="关系参与者影响"]'},
      {kind:'text',selector:'[role="status"]',text:'已保存关系'},
      {kind:'button',label:'下载副本',enabled:true},{kind:'scene',newFrame:true,newProjection:true}
    ]}},()=>confirm.click());
    if(process.env.MAILUO_REQUIRE_PARTICIPANT_CONFIRMATION==='1')
      assert.deepEqual(sample.requests.filter(r=>r.operation.endsWith('-participants')).map(r=>r.operation),['commit-participants']);
  });
  await step('下载并核对参与者、分支与引文',async()=>{
    await button('关闭编辑面板').click();after=await save('参与者修改后');
    const expected=structuredClone(before),relation=expected.relations[0],actual=after.relations[0];
    relation.roles.recipient=['person:c'];relation.revision=actual.revision;
    const display=config(expected).relationDisplays[0];display.branches=display.branches.filter(branch=>branch.role==='sender');
    assert.deepEqual(after,expected);
  });
  await step('撤销并重做，核对两层分支和引文',async()=>{
    await button('撤销').click();await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();assert.deepEqual(await save('撤销参与者'),before);
    await button('重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();assert.deepEqual(await save('重做参与者'),after);
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(copy),bytes);
  });
}
