// node tests/browser/journeys/run.mjs crossviewcut /tmp/view-cut 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

export async function run({page,button,step,openProject,dir}){
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),sample=join(dir,'牛顿跨视图副本.mlproj');
  await writeFile(sample,bytes,{flag:'wx'});
  const name='波义耳矿物清单',origin='三项发现 · 分类阅读',target='《原理》从手稿到初版';
  const books='著作、书信与手稿',intro='开卷 · 牛顿时代的三个问题';
  const view=page.getByRole('combobox',{name:'当前视图',exact:true});
  const paste=page.getByRole('complementary',{name:'剪切并粘贴节点'});
  const panel=page.getByRole('region',{name:'选中节点操作'});
  const layer=label=>page.getByRole('region',{name:'「'+label+'」的节点和关系'});
  const display=(workspace,label)=>workspace.views.find(v=>v.label===label).authoredDisplay;
  const wait={timeout:60000};
  async function switchTo(label,first){
    const index=(await view.locator('option').allTextContents()).indexOf(label);
    assert.ok(index>=0);
    await view.click();await page.keyboard.press('Home');
    for(let i=0;i<index;i++)await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await button('选择「'+first+'」').waitFor(wait);
    assert.equal(await view.locator('option:checked').innerText(),label);
  }
  async function download(title){
    const path=join(dir,title+'.mlproj');
    const [d]=await Promise.all([page.waitForEvent('download',wait),button('下载副本').click(wait)]);
    await d.saveAs(path);await button('关闭项目文件').click();
    return (await decodeProject(await readFile(path))).workspace;
  }
  async function history(action,expected){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor(wait);
    assert.deepEqual(await download(action+'跨视图剪切'),expected);
  }

  await openProject(sample);
  let before,after;
  await step('在分类阅读中显示书稿层，选择波义耳矿物清单',async()=>{
    await button('显示「'+books+'」').click();
    await button('隐藏「'+books+'」').waitFor(wait);
    await button('展开「'+books+'」的内容').click();
    await button(name,layer(books)).click();
    await button('剪切此显示',panel).waitFor();
    before=await download('剪切前');
    const destination=display(before,target);
    const opening=destination.layers.find(l=>l.name===intro);
    assert.equal(opening.mailuoLayoutMode,undefined);
    assert.ok(destination.nodeDisplays.some(n=>n.layerId===opening.id&&n.fixed&&n.position));
  });
  await step('剪切书稿显示，保留原记录',async()=>{
    await button('剪切此显示',panel).click();
    await button('粘贴已剪切节点').waitFor();
    assert.ok(await button(name,layer(books)).isVisible());
  });
  await step('切换到手稿视图，打开粘贴面板',async()=>{
    await switchTo(target,intro);
    await button('粘贴已剪切节点').click();
    await paste.getByText(name+' · '+books,{exact:true}).waitFor();
    assert.equal(await paste.getByLabel('目标图层').locator('option:checked').innerText(),intro);
  });
  await step('预览迁入开卷层，确认没有待迁移的连线或层间对应',async()=>{
    await paste.getByLabel('水平位移').fill('25');
    await button('预览粘贴',paste).click();
    await button('确认粘贴',paste).waitFor(wait);
    assert.match(await paste.innerText(),/移动 1 个节点显示，影响 0 条关系显示和 0 个层间对应/);
    assert.ok(await button('确认粘贴',paste).isEnabled());
  });
  await step('确认跨视图粘贴，开卷层已有手动点位，无需再次确认',async()=>{
    const manual=page.getByRole('dialog',{name:'切换为手动排布'});
    const pasted=page.getByRole('status').filter({hasText:'已粘贴'});
    await button('确认粘贴',paste).click();
    await manual.or(pasted).first().waitFor(wait);
    assert.equal(await manual.isVisible(),false,'开卷层已有手动点位，粘贴无需切换排布');
    await paste.waitFor({state:'hidden',timeout:60000});
  });
  await step('点开迁入的书稿，下载核对其余节点、图层排布和来源均未变',async()=>{
    await button('展开「'+intro+'」的内容').click();
    await button(name,layer(intro)).click();
    await panel.getByRole('heading',{name,exact:true}).waitFor();
    after=await download('跨视图粘贴后');
    const id=before.records.find(r=>r.fields.name===name).id;
    const from=display(before,origin),to=display(after,target);
    const current=from.nodeDisplays.find(n=>n.entityId===id);
    assert.deepEqual(display(after,origin).nodeDisplays,from.nodeDisplays.filter(n=>n.id!==current.id));
    const moved=to.nodeDisplays.filter(n=>n.entityId===id);
    assert.equal(moved.length,1);
    assert.equal(moved[0].layerId,to.layers.find(l=>l.name===intro).id);
    assert.deepEqual(moved[0].position,{x:current.position.x+25,y:current.position.y});
    assert.deepEqual(to.nodeDisplays.filter(n=>n.id!==moved[0].id),display(before,target).nodeDisplays);
    for(const key of ['records','relations','sources'])assert.deepEqual(after[key],before[key]);
    for(const v of before.views){
      const actual=after.views.find(item=>item.id===v.id);
      if(v.label!==origin&&v.label!==target)assert.deepEqual(actual,v);
      else{
        assert.deepEqual(actual.authoredDisplay.layers,v.authoredDisplay.layers);
        assert.deepEqual(actual.authoredDisplay.relationDisplays,v.authoredDisplay.relationDisplays);
      }
    }
  });
  await step('一次撤销，下载核对两个视图完整恢复',()=>history('撤销',before));
  await step('回到分类阅读，确认书稿回到原层',async()=>{
    await switchTo(origin,'科学发现');
    if(!await layer(books).isVisible())await button('展开「'+books+'」的内容').click();
    await button(name,layer(books)).waitFor();
  });
  await step('在原视图重做，核对书稿移出及全部数据',async()=>{
    await history('重做',after);
    assert.equal(await button(name,layer(books)).count(),0);
  });
  assert.deepEqual(await readFile(file),bytes);
  assert.deepEqual(await readFile(sample),bytes);
}
