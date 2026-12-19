import assert from 'node:assert/strict';
import {download} from '../authoring/files.mjs';

// Check actual hit targets before Playwright can reveal an offscreen control.
async function exposed(locator){
  await locator.waitFor();
  const bounds=await locator.evaluate(el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return {x,y,width,height,hit:[2,height/2,height-2].every(d=>el.contains(document.elementFromPoint(x+width/2,y+d)))};
  });
  assert.ok(bounds.hit,await locator.innerText()+' '+JSON.stringify(bounds));
}
export async function run(ctx){
  const {page,step,button,width}=ctx;
  const files=[
    ['渡口访谈','居民口述（虚构材料）\n渡船停航后，原来的小屋改成了阅览室。\n孩子们放学后常来读书。'],
    ['地方简报','河岸简报（虚构材料）\n东岸渡口于春季停用。\n次年秋天，临河阅览室向公众开放。'],
  ];
  const choose=button('选择文本文件'),save=button('确认添加资料');
  const body=page.getByLabel('正文',{exact:true}),title=page.getByLabel('来源标题',{exact:true});
  const start=page.getByRole('region',{name:/^(空工作区|空白画布)$/});
  const enter=button('添加资料',start),pick=start.getByLabel('提炼主题的来源'),write=button('提炼主题',start);
  await step('新建项目，先核对入口能辨认支持的文本格式',async()=>{
    if(width===1440)await page.setViewportSize({width:1280,height:800});
    await button('新建项目').click();
    await exposed(enter);assert.ok(!await write.isVisible());
    await exposed(enter.getByText('粘贴文本',{exact:true}));
    await exposed(enter.getByText('TXT / MD',{exact:true}));
  });
  await step('在空白项目直接选择添加资料',async()=>{
    await enter.click();await exposed(choose);
    assert.equal(await page.locator('.source-text-picker input[type=file]').getAttribute('accept'),'.txt,.md');
  });
  for(const [name,text] of files){
    await step('选取「'+name+'」，不用翻过其他来源就能提交',async()=>{
      await exposed(choose);
      const opening=page.waitForEvent('filechooser');await choose.click();
      await (await opening).setFiles({name:name+'.txt',mimeType:'text/plain',buffer:Buffer.from(text)});
      await page.getByText(name+'.txt',{exact:true}).waitFor();
      assert.equal(await title.inputValue(),name);assert.equal(await body.inputValue(),text);
      await exposed(page.getByText('待添加',{exact:true}));
      assert.ok(!await choose.isVisible());
      assert.equal(await page.locator('.source-entry').getByText(name,{exact:true}).count(),0);
      await exposed(save);
    });
    await step('保存「'+name+'」，从新录入的原文继续',async()=>{
      await save.click();await start.getByRole('heading',{name:'空白画布'}).waitFor();
      const entry=page.locator('.source-entry').first();
      await entry.getByText(name,{exact:true}).waitFor();
      assert.equal(await entry.locator('.citation-page').innerText(),text);
      assert.equal(await title.inputValue(),'');
      assert.equal(await page.getByText('待添加',{exact:true}).count(),0);
      await exposed(choose);
      await exposed(button('从原文提炼主题',entry));
    });
  }
  await step('从空白图选择另一份原文，进入写作，关闭后可继续选',async()=>{
    await exposed(pick);await exposed(write);
    assert.equal(await pick.locator('option:checked').innerText(),files[1][0]);
    await pick.press('Home');
    assert.equal(await pick.locator('option:checked').innerText(),files[0][0]);
    await write.click();
    const writing=page.getByRole('dialog',{name:'主题写作'});
    assert.equal(await writing.getByRole('textbox',{name:'资料一正文'}).inputValue(),files[0][1]);
    await button('关闭',writing).click();
    await writing.waitFor({state:'hidden'});
  });
  await step('用第二份材料提炼首个主题，核对来源和正文',async()=>{
    await page.getByText('新增来源',{exact:true}).click();
    assert.ok(!await choose.isVisible());
    const extract=button('从原文提炼主题',page.locator('.source-entry').first());
    await exposed(extract);await extract.click();
    const writing=page.getByRole('dialog',{name:'主题写作'});
    const excerpt=writing.getByRole('textbox',{name:'资料一正文'});
    assert.equal(await excerpt.inputValue(),files[1][1]);
    await excerpt.click();await excerpt.press('Control+A');await button('收下选文',writing).click();
    await writing.getByLabel('主题名称').fill('渡口的新用途');
    await button('创建主题',writing).click();
    await page.getByRole('status').filter({hasText:'已创建主题'}).waitFor();
    const w=await download(ctx,'渡口');
    assert.equal(w.records.length,1);
    assert.deepEqual(w.sources.map(s=>s.title),files.map(f=>f[0]));
    assert.equal(w.sourceVersions.length,2);
    assert.equal(w.citations.length,1);
    assert.equal(w.citations[0].target.id,w.records[0].id);
    assert.equal(w.citations[0].locator.sourceId,w.sources[1].id);
    assert.equal(w.citations[0].locator.excerpt,files[1][1]);
  });
  await button('关闭项目文件').click();
  const pickSource=async([label,text])=>{
    await button('资料').click();
    await button(label,page.getByRole('group',{name:'资料菜单'})).click();
    await title.waitFor();assert.equal(await title.inputValue(),label);
    const first=page.locator('.source-entry').first();
    assert.equal(await first.locator('summary').first().innerText(),label);
    const pageText=first.locator('.citation-page');
    await pageText.waitFor({timeout:4000});assert.equal(await pageText.innerText(),text);
    assert.equal(await page.locator('.source-entry[open] > summary').count(),1);
  };
  await step('资料菜单选第一份访谈，标题和展开的正文都跟随选择',async()=>{
    await pickSource(files[0]);
  });
  await step('切回简报，手动折叠后重新从菜单打开同一来源',async()=>{
    await pickSource(files[1]);
    const entry=page.locator('.source-entry').first();
    await entry.locator('.source-version-pages summary').click();
    await entry.locator('summary').first().click();
    await pickSource(files[1]);
    await button('从原文提炼主题',entry).click();
    const writing=page.getByRole('dialog',{name:'主题写作'});
    assert.equal(await writing.getByRole('textbox',{name:'资料一正文'}).inputValue(),files[1][1]);
  });
}
