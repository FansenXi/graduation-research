// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs historydepth <new-directory> 1440
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {download,load} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,button,dir,openProject,step}=ctx;
  const original=await load(new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url));
  const details=page.getByRole('region',{name:'关系详情'});
  const teaching=details.locator('details').filter({has:page.locator('summary').filter({hasText:'师生'})});
  const summary=teaching.locator('summary');
  const editor=page.getByRole('dialog',{name:'编辑语义',exact:true});
  const description=editor.getByLabel('简述');
  const title=n=>n?'天文学讲义第'+n+'讲':'讲授天文学';
  const trace=[];
  let current=title(0);
  async function check(action,value,undo,redo){
    await summary.filter({hasText:value}).waitFor();
    await page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
    const text=await summary.innerText();
    assert.ok(text.includes(value),text);
    current=value;
    const observed={action,value,undo:await button('撤销').isEnabled(),redo:await button('重做').isEnabled()};
    trace.push({...observed,text});
    await writeFile(join(dir,'history.json'),JSON.stringify(trace,null,2));
    assert.deepEqual(observed,{action,value,undo,redo});
  }
  async function showTeaching(){
    await page.getByRole('button',{name:/查看 3 条语义/}).click();
    await summary.click();
  }
  async function edit(value){
    const change=button('编辑语义',teaching);
    if(!await change.isVisible())await summary.click();
    await change.click();
    assert.equal(await description.inputValue(),current);
    await description.fill(value);
    await button('保存更改',editor).click();
    await editor.waitFor({state:'hidden'});
    await check('保存语义',value,true,false);
  }
  async function inspect(name,depth){
    const expected=structuredClone(original);
    const [relation]=expected.relations;
    relation.revision+=depth;
    relation.mailuoSemantics.items.find(item=>item.relationTypeId==='fixture.teaching').fields.alias=current;
    assert.deepEqual(await download(ctx,name),expected);
  }
  async function travel(action,start,end,label){
    await step(label+'，逐条核对简述和撤销重做状态',async()=>{
      for(let n=start;n!==end;){
        n+=action==='撤销'?-1:1;
        await button(action).click();
        await check(action,title(n),n>0,n<20);
      }
      await inspect(label,end);
    });
  }

  await openProject('demo');
  await step('打开三条语义，核对师生关系的原始简述',async()=>{
    await showTeaching();await check('打开',current,false,false);
  });
  let saved=0;
  for(const end of [5,10,15,16,20])await step('逐条保存讲义简述至第'+end+'讲',async()=>{
    while(saved<end)await edit(title(++saved));
    if(end===20)await inspect('第20讲',end);
  });
  await travel('撤销',20,15,'撤销至第15讲');
  const recent=page.getByRole('region',{name:'项目',exact:true}).getByRole('link',{name:/^打开项目/});
  await step('返回首页，在最近项目中找到原会话',async()=>{
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(recent).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await recent.waitFor();
  });
  await step('重新打开会话，确认仍在第15讲且可以撤销和重做',async()=>{
    await recent.click();await showTeaching();await check('重开',title(15),true,true);
  });
  await travel('撤销',15,0,'撤销至原始简述');
  await travel('重做',0,16,'重做至第16讲');
  await travel('重做',16,20,'重做至第20讲');
  await travel('撤销',20,15,'再次撤销至第15讲');
  await step('从第15讲改写简述，撤销后只允许重做新分支',async()=>{
    const branch='天文观测实习';
    await edit(branch);
    await button('撤销').click();await check('撤销',title(15),true,true);
    await button('重做').click();await check('重做',branch,true,false);
    await inspect('新分支',16);
  });
}
