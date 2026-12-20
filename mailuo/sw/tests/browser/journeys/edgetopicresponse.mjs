// Three generations made through the visible editor. Time opening and changing
// a parent; verify the committed structure in downloads and history.
import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';
import {edgeResponse} from './edge-response-probe.mjs';

export async function run(ctx){
  const {page,step,button}=ctx,{center,count,heading}=readingMap(ctx),measure=edgeResponse(ctx);
  const root='周六环湖骑行',prep='出发前准备',stop='途中停靠',tire='检查胎压',meet='南门集合',east='东岸',water='补水';
  const names=[root,prep,stop,tire,meet,east,water];
  const nodes=w=>config(w).nodeDisplays;
  const byName=(w,name)=>nodes(w).find(n=>w.records.find(r=>r.id===n.entityId)?.fields.name===name);
  const fit=async n=>{await button('适配视图').click();await count(n);await settle(page);};
  const select=async name=>{await page.mouse.click(...await center(name));await heading(name).waitFor();};
  const add=async(anchor,command,name,n)=>{
    await select(anchor);await button(command).click();const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(name);await input.press('Enter');await heading(name).waitFor();await fit(n);
  };
  const save=async name=>{const w=await download(ctx,name);return w;};
  await step('从首页建立三代骑行主题',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const input=page.getByLabel('名称',{exact:true});await input.fill(root);await input.press('Enter');await count(1);
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();await fit(1);
    for(const args of [[root,'添加子主题',prep,2],[prep,'添加同级主题',stop,3],[prep,'添加子主题',tire,4],
      [tire,'添加同级主题',meet,5],[stop,'添加子主题',east,6],[east,'添加同级主题',water,7]])await add(...args);
  });
  let before;
  await step('保存原有父子结构并选中检查胎压',async()=>{
    before=await save('改上级前');
    for(const [child,parent] of [[root,null],[prep,root],[stop,root],[tire,prep],[meet,prep],[east,stop],[water,stop]])
      assert.equal(byName(before,child).mailuoParentDisplayId,parent?byName(before,parent).id:undefined);
    await select(tire);
  });
  const change=page.getByRole('dialog',{name:'更改上级主题'}),open=page.getByRole('button',{name:'更改上级 · '+prep,exact:true});
  await step('打开更改上级主题',async()=>{
    await measure(open,{name:'打开更改上级',event:'click',complete:{kind:'visible',selector:'dialog[open] select[aria-label="上级主题"]'}},()=>open.click());
    const parent=change.getByRole('combobox',{name:'上级主题'});
    assert.equal(await parent.locator('option:checked').innerText(),prep);
    const labels=await parent.locator('option:enabled').allTextContents(),index=labels.indexOf(stop);assert.ok(index>=0);
    await parent.click();await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');assert.equal(await parent.locator('option:checked').innerText(),stop);
  });
  let after;
  await step('确认将检查胎压移到途中停靠下',async()=>{
    const confirm=button('确定',change);
    await measure(confirm,{name:'确认更改上级',event:'click',
      pendingSelector:'dialog[open] button[type="submit"]',
      complete:{all:[{kind:'hidden',selector:'dialog[open]'},{kind:'text',selector:'nav[aria-label="上级主题路径"] button',text:stop,exact:true},
        {kind:'scene',count:7,names:[tire],newFrame:true,newProjection:true}]}},()=>confirm.click());
    await fit(7);after=await save('改上级后');
    const expected=structuredClone(before);byName(expected,tire).mailuoParentDisplayId=byName(expected,stop).id;
    assert.deepEqual(after,expected);
  });
  for(const [action,expected] of [['撤销',before],['重做',()=>after]])await step(action+'后下载核对全部主题',async()=>{
    await button(action).click();await page.getByRole('status').filter({hasText:'已'+action}).waitFor();await fit(7);
    assert.deepEqual(await save(action+'改上级'),typeof expected==='function'?expected():expected);
  });
}
