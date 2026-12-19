import assert from 'node:assert/strict';
import {config,download,settle} from '../authoring/files.mjs';
import {readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,button,step}=ctx,{center,heading,count}=readingMap(ctx);
  const a='预订展览门票',b='参观美术馆',c='乘地铁回家',d='雨天备选';
  const click=async name=>page.mouse.click(...await center(name));
  const origin=page.locator('.canvas-link-status__origin');
  const naming=page.getByRole('dialog',{name:'命名连线'});
  const pair=naming.getByRole('group',{name:'连线方向'});
  const pickStart=page.getByText('请选择起点。',{exact:true});
  async function fresh(){
    await button('连线').click();
    await pickStart.or(origin).waitFor();
    assert.equal(await origin.count(),0,'编辑后保留的高亮不能替用户指定连线起点');
    await pickStart.waitFor();
  }
  async function nameLink(from,to,title){
    await click(to);await naming.waitFor();
    await page.getByRole('status').filter({hasText:'已建立关系，尚未命名'}).waitFor();
    assert.deepEqual(await pair.locator('b').allTextContents(),[from,to]);
    await naming.getByLabel('连线名称').fill(title);
    await button('保存名称',naming).click();await naming.waitFor({state:'hidden'});
    await pickStart.waitFor();await button('退出连线').click();await settle(page);
  }
  await step('从空白图录入出游大纲，选中返程并用 F2 改名',async()=>{
    await button('新建项目').click();await button('从大纲建图').click();
    const outline=page.getByRole('dialog',{name:'添加大纲'});
    await outline.getByLabel('大纲内容').fill(['周末出游','  出发前准备','    '+a,'  下午看展','    '+b,'  返程'].join('\n'));
    await button('添加',outline).click();await heading('周末出游').waitFor();await button('适配视图').click();
    await count(6);await settle(page);await click('返程');await heading('返程').waitFor();await page.keyboard.press('F2');
    const name=page.getByRole('dialog',{name:'重命名节点'}).getByRole('textbox',{name:'节点名称'});
    await name.fill(c);await name.press('Enter');await heading(c).waitFor();await button('适配视图').click();await settle(page);
  });
  await step('连线工具等待选择起点，改名后的高亮不生成关系',fresh);
  await step('第一次点击只选中订票，第二次点击才创建到美术馆的关系',async()=>{
    await click(a);await page.getByText('起点：'+a,{exact:true}).waitFor();
    assert.equal(await naming.count(),0);
    await nameLink(a,b,'提前准备');
  });
  await step('添加同级主题后也从空起点开始，允许取消后重新选',async()=>{
    await click(c);await heading(c).waitFor();await page.keyboard.press('Enter');
    const input=page.getByLabel('主题名称',{exact:true});await input.fill(d);await input.press('Enter');await heading(d).waitFor();
    await button('适配视图').click();await count(7);await settle(page);await fresh();await click(d);
    await button('取消起点（继续连线）').click();await pickStart.waitFor();
    await button('退出连线').click();await settle(page);
  });
  await step('主动选中美术馆再点连线，可直接选择返程作为终点',async()=>{
    await click(b);await heading(b).waitFor();await button('连线').click();
    await page.getByText('起点：'+b,{exact:true}).waitFor();
    await nameLink(b,c,'看展结束后');
  });
  await step('下载并核对仅写入两条指定的有向关系',async()=>{
    const w=await download(ctx,'出游');
    const id=title=>w.records.find(r=>r.fields.name===title).id;
    assert.equal(config(w).relationDisplays.length,2);
    assert.equal(w.relations.length,2);
    for(const [from,to] of [[a,b],[b,c]]){
      const edge=w.relations.find(r=>r.roles.source?.[0]===id(from));
      assert.deepEqual(edge?.roles,{source:[id(from)],target:[id(to)]});
    }
  });
}
