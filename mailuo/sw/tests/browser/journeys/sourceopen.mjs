import assert from 'node:assert/strict';

// Hold an external navigation before the target has produced a document.
// The reader reports the request, without inferring that the link works.
export async function run({openProject,page,step,button}){
  await openProject('newton',{read:true});
  const title='《原理》1687 初版';
  const reader=page.getByRole('region',{name:'记录内容'});
  const link=reader.getByRole('link',{name:/哈雷致牛顿，1686 年 5 月 22 日/});
  const status=page.getByRole('status').filter({hasText:'已请求在新标签页打开'});
  const release=Promise.withResolvers();
  const context=page.context(),source='https://rcin.org.pl/Content/235304/6087.pdf';
  let attempts=0;
  await context.route(source+'*',async route=>{
    attempts++;
    await release.promise;
    await route.fulfill({status:403,contentType:'text/plain',body:'Unavailable'});
  });
  let opened,request;
  await step('从记录详情找到哈雷来信的直接链接',async()=>{
    await button('搜索').click();await page.getByLabel('搜索知识对象').fill(title);
    const first=page.getByRole('region',{name:'搜索结果'}).getByRole('button').first();
    await first.click();await reader.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.equal(await link.getAttribute('href'),source+'#page=168');
    await link.scrollIntoViewIfNeeded();
  });
  try{
    await step('点击一次，外站尚未回应时就能确认浏览器已发出打开请求',async()=>{
      opened=page.waitForEvent('popup');
      request=context.waitForEvent('request',req=>req.url().startsWith(source));
      await link.click();await status.waitFor();
      assert.ok((await request).isNavigationRequest());
      assert.equal(attempts,1);
      assert.equal(await link.getAttribute('data-source-requested'),'true');
      assert.ok(await status.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>0&&r.bottom<innerHeight&&r.left>=0&&r.right<=innerWidth;}));
    });
  }finally{release.resolve();}
  await step('外站拒绝访问，保留当前记录且不声称已读到来源',async()=>{
    const tab=await opened;
    await tab.waitForLoadState();
    assert.equal(await tab.locator('body').innerText(),'Unavailable');
    assert.equal(await tab.evaluate(()=>window.opener),null);
    assert.equal((await request).headers().referer,undefined);
    assert.equal(attempts,1);
    await tab.close();
    await status.waitFor({state:'hidden'});
    assert.equal(await link.getAttribute('data-source-requested'),null);
    assert.ok(await reader.getByRole('heading',{name:title,exact:true}).isVisible());
  });
}
