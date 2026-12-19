import assert from 'node:assert/strict';
import {download,load} from '../authoring/files.mjs';
import {dragText} from './recordquote.mjs';

// A reader uses "转到编辑" from a search result. The action opens the field
// editor directly, bypassing the author selection panel.
export async function run(ctx){
  const {page,step,openProject,button}=ctx;
  const title='汉弗莱的回忆信',phrase='before it went to the Press';
  const original=await load(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
  const record=original.records.find(r=>r.fields.name===title);
  const reader=page.getByRole('region',{name:'记录内容'});
  const editor=page.getByRole('region',{name:'研究编辑器'});
  const read=page.getByRole('dialog',{name:'查看原文'});
  const edit=page.getByRole('dialog',{name:'摘引原文'});
  await openProject('newton',{read:true});
  await step('读者搜索汉弗莱，点开回忆信并查看正文',async()=>{
    await button('层级').click();
    await page.getByLabel('搜索知识对象').fill('汉弗莱');
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:/^汉弗莱的回忆信/}).first().click();
    await reader.getByRole('heading',{name:title}).waitFor();
    await button('查看原文',reader).click();
    await read.getByText(phrase,{exact:false}).waitFor();
    assert.equal(await read.getByRole('textbox').count(),0);
    assert.equal(await button('摘引原文').count(),0);
  });
  await step('关闭只读正文，转到编辑，留在该记录的字段表单',async()=>{
    await button('关闭',read).click();
    await button('转到编辑',reader).click();
    await button('摘引原文',editor).waitFor();
    assert.equal(await editor.locator('#field-name').inputValue(),title);
    assert.equal(await button('撤销').isEnabled(),false);
  });
  await step('修改题名并直接摘引后半句，不离开表单',async()=>{
    await editor.locator('#field-name').fill(title+'（试作）');
    await button('摘引原文',editor).click();
    await dragText(page,edit.locator('.citation-page'),phrase);
    assert.equal(await edit.getByLabel('引文摘录').inputValue(),phrase);
    await button('引用选文',edit).click();
    await edit.getByRole('status').filter({hasText:'已引用 1 处'}).waitFor();
    await button('完成',edit).click();
    await editor.locator('summary').filter({hasText:'记录引文'}).click();
    await editor.getByText('待人工确认').waitFor();
    assert.equal(await editor.locator('mark').textContent(),phrase);
  });
  await step('核对记录引文，下载确认字段修改已保存且关系引文未变',async()=>{
    await button('核对定位',editor).click();
    await button('确认当前定位',editor).click();
    await editor.getByText('已确认绑定位置').waitFor();
    const saved=await download(ctx,'读者转作者练习');
    const added=saved.citations.at(-1);
    assert.deepEqual(added.target,{kind:'record',id:record.id});
    assert.equal(added.locator.excerpt,phrase);
    assert.equal(added.status,'verified');
    assert.deepEqual(saved.citations.slice(0,-1),original.citations);
    const current=saved.records.find(r=>r.id===record.id);
    assert.deepEqual(current.fields,{...record.fields,name:title+'（试作）'});
    assert.deepEqual(current.mailuoFieldSources,record.mailuoFieldSources);
    for(const key of ['sources','sourceVersions','relations','contexts','views'])assert.deepEqual(saved[key],original[key],key);
  });
  const titles=['回忆的内容','手稿誊写','送印之前','其他工作','史料核对','成信时间'];
  const main=page.getByRole('main');
  await step('在临时显示的回忆信下粘贴六项提纲',async()=>{
    await button('关闭项目文件').click();
    await button('关闭编辑面板').click();
    await button('添加大纲').click();
    const dialog=page.getByRole('dialog',{name:'添加大纲'});
    const input=dialog.getByLabel('大纲内容');
    await input.fill(titles.map((title,i)=>'  '.repeat([0,1,2,1,0,1][i])+title).join('\n'));
    await input.press('Control+a');await input.press('Control+x');await input.press('Control+v');
    await button('添加',dialog).click();
    await reader.getByRole('heading',{name:titles[0],exact:true}).waitFor();
    await main.getByText(/(?:^10 个可见节点|共 10 个)$/).waitFor();
  });
  await step('当前视野能看到整组新主题，临时图层没有被永久打开',async()=>{
    const surface=await main.locator('canvas:visible').first().boundingBox();
    for(const name of [title,...titles]){
      const marker=main.locator('.spatial-label').filter({hasText:name}).first();
      await marker.waitFor();
      const rect=await marker.boundingBox();
      assert.ok(rect&&rect.x>=surface.x&&rect.y>=surface.y&&rect.x+rect.width<=surface.x+surface.width&&
        rect.y+rect.height<=surface.y+surface.height,name+' 应在画布内');
    }
    const w=await download(ctx,'回忆信与提纲');
    assert.deepEqual(w.views[0].authoredDisplay.layers,original.views[0].authoredDisplay.layers);
    assert.deepEqual(w.records.slice(-6).map(r=>r.fields.name),titles);
    assert.equal(w.citations.at(-1).status,'verified');
    await button('关闭项目文件').click();
  });
  await step('折叠只收起当前子树，展开恢复整组',async()=>{
    await page.getByRole('button',{name:/^折叠分支/}).click();
    await main.getByText(/(?:^7 个可见节点|共 7 个)$/).waitFor();
    await main.locator('.spatial-label').filter({hasText:titles[2]}).waitFor({state:'hidden'});
    await page.getByRole('button',{name:/^展开分支/}).click();
    await main.locator('.spatial-label').filter({hasText:titles[2]}).waitFor();
    await main.getByText(/(?:^10 个可见节点|共 10 个)$/).waitFor();
  });
}
