import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx;
  const {heading,fullTitle}=readingMap(ctx);
  const root='城市漫游',themes=['出发准备','参观展览','预约门票','确认开放时间'],next='雨天备选';
  const path=page.getByRole('navigation',{name:'上级主题路径'}),canvas=page.locator('main canvas:focus');
  const distance=()=>page.evaluate(()=>window.__spatialDebug.snapshot().camera.distance);
  async function create(name){
    await canvas.waitFor();
    await page.keyboard.press('Tab');
    const input=page.getByLabel('主题名称',{exact:true});
    await input.fill(name);await input.press('Enter');
    await heading(name).waitFor();await canvas.waitFor();await settle(page);
  }
  await step('新建主主题后，沿同一分支连续写作',async()=>{
    await button('新建项目').click();await button('新建节点').click();
    const field=page.getByLabel('名称',{exact:true});await field.fill(root);await field.press('Enter');
    await canvas.waitFor();await button('关闭编辑面板').click();await heading(root).waitFor();
    await create(themes[0]);
  });
  let zoom;
  await step('四层深处直接看到根和上级，核对文字没有挤出面板',async()=>{
    for(const name of themes.slice(1))await create(name);
    assert.deepEqual(await path.getByRole('button').allTextContents(),[root,themes[2]]);
    for(const name of [root,themes[2]]){
      const info=await button(name,path).evaluate(el=>{
        const b=el.getBoundingClientRect();
        return {width:b.width,height:b.height,hit:el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))};
      });
      assert.ok(info.hit&&info.width>32&&info.height>=19,JSON.stringify(info));
    }
    zoom=await distance();
  });
  await step('点上级后再回根主题，不改缩放',async()=>{
    for(const name of [themes[2],root]){
      await button(name,path).click();await heading(name).waitFor();await canvas.waitFor();
      await settle(page);await fullTitle(name,'selected');assert.ok(Math.abs(await distance()-zoom)<.05);
    }
    assert.equal(await path.count(),0);
  });
  await step('直接按 Tab 写第二条分支，下载核对全部上级',async()=>{
    await create(next);
    const w=await download(ctx,'城市漫游');
    const nodes=config(w).nodeDisplays;
    const byName=name=>nodes.find(n=>n.entityId===w.records.find(r=>r.fields.name===name).id);
    assert.equal(nodes.length,6);assert.equal(w.relations.length,0);
    assert.equal(byName(next).mailuoParentDisplayId,byName(root).id);
    for(const [i,name] of themes.entries())assert.equal(byName(name).mailuoParentDisplayId,byName(themes[i-1]??root).id);
  });
}
