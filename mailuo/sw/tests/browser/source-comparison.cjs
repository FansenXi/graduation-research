'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function run(){
  const {createServer}=await import('vite');
  const root=path.resolve(__dirname,'../..');
  const tempRoot=fs.realpathSync(os.tmpdir());
  const cacheDir=fs.mkdtempSync(path.join(tempRoot,'source-comparison-vite-'));
  const server=await createServer({configFile:false,root,cacheDir,server:{host:'127.0.0.1',port:0}});
  await server.listen();
  const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1200,height:800},locale:'zh-CN'});
  const errors=[];page.on('pageerror',error=>errors.push(String(error)));page.setDefaultTimeout(6000);
  const quotes=async()=>JSON.parse(await page.locator('#quotes').innerText());
  try{
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html`);
    const first=page.getByRole('region',{name:'资料一'});
    const firstText=first.getByRole('textbox',{name:'资料一正文'});
    await firstText.waitFor();
    assert.equal(await first.getByLabel('资料一来源').inputValue(),'a');
    assert.equal(await first.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await first.getByLabel('资料一页面').inputValue(),'p1');
    assert.equal(await first.getByRole('button',{name:'收下选文'}).isDisabled(),true);

    // The same visible phrase occurs twice with distinct original newlines.
    await first.getByLabel('资料一查找原句').fill('相同🌙句子\n接续');
    assert.match(await first.getByLabel('资料一匹配位置').innerText(),/1 \/ 2/);
    await first.getByRole('button',{name:'资料一下一处'}).click();
    assert.match(await first.getByLabel('资料一匹配位置').innerText(),/2 \/ 2/);
    await first.getByRole('button',{name:'收下选文'}).click();
    const [saved]=await quotes();
    assert.equal(saved.excerpt,'相同🌙句子\n接续');
    assert.equal(await first.getByRole('button',{name:'收下选文'}).isDisabled(),true);
    assert.equal(await first.getByText('已收下').count(),1);
    await first.getByRole('button',{name:'资料一上一处'}).click();
    await first.getByRole('button',{name:'收下选文'}).click();
    assert.equal((await quotes())[1].excerpt,'相同🌙句子\r\n接续');
    assert.notEqual((await quotes())[0].range.start,(await quotes())[1].range.start);

    // Each pane has its own location and keyboard selection.
    await page.getByRole('button',{name:'对照资料'}).click();
    const second=page.getByRole('region',{name:'资料二'});
    assert.equal(await second.getByLabel('资料二来源').inputValue(),'b');
    const secondText=second.getByRole('textbox',{name:'资料二正文'});
    assert.equal(await secondText.getAttribute('aria-readonly'),'true');
    await secondText.click();await page.keyboard.press('End');
    await page.keyboard.down('Shift');
    for(let i=0;i<4;i++)await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    assert.equal(await secondText.evaluate(element=>element.value.slice(element.selectionStart,element.selectionEnd)),'原文末尾');
    await second.getByRole('button',{name:'收下选文'}).click();
    assert.equal((await quotes())[2].excerpt,'原文末尾');
    assert.equal((await quotes())[2].sourceId,'b');
    await secondText.focus();
    await page.keyboard.insertText('不应写入');await page.keyboard.press('Backspace');await page.keyboard.press('Delete');
    assert.equal(await secondText.inputValue(),'资料乙的原文末尾');
    const box=await secondText.boundingBox();
    await page.mouse.move(box.x+11,box.y+18);await page.mouse.down();
    await page.mouse.move(box.x+54,box.y+18,{steps:6});await page.mouse.up();
    const mouseText=await secondText.evaluate(element=>element.value.slice(element.selectionStart,element.selectionEnd));
    assert.ok(mouseText.length>0,'mouse drag makes a selection');
    assert.equal(await second.getByLabel('资料二查找原句').inputValue(),mouseText);
    await second.getByRole('button',{name:'收下选文'}).click();
    assert.equal((await quotes())[3].excerpt,mouseText);
    await second.getByLabel('资料二来源').selectOption('a');
    await second.getByLabel('资料二版本').selectOption('a2');
    assert.equal(await first.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await secondText.inputValue(),'修订版本。');

    // A saved occurrence navigates back to its exact version/page and scrolls
    // that occurrence into the reader without moving the other pane.
    await first.getByLabel('资料一页面').selectOption('p2');
    await page.getByRole('button',{name:'回到原文 1'}).click();
    assert.equal(await first.getByLabel('资料一页面').inputValue(),'p1');
    assert.equal(await first.getByLabel('资料一查找原句').inputValue(),'相同🌙句子\n接续');
    const highlighted=first.locator('.source-comparison__mirror mark');
    assert.equal(await highlighted.innerText(),'相同🌙句子\n接续');
    const geometry=await first.evaluate(element=>{
      const mark=element.querySelector('mark').getBoundingClientRect();
      const reader=element.querySelector('.source-comparison__reader').getBoundingClientRect();
      const field=element.querySelector('.source-comparison__text');
      return {markTop:mark.top,markBottom:mark.bottom,readerTop:reader.top,readerBottom:reader.bottom,scrollTop:field.scrollTop};
    });
    assert.ok(geometry.scrollTop>0&&geometry.markBottom>geometry.readerTop&&geometry.markTop<geometry.readerBottom,JSON.stringify(geometry));
    assert.equal(await second.getByLabel('资料二版本').inputValue(),'a2');

    for(const width of [660,390]){
      await page.setViewportSize({width,height:800});
      assert.equal(await page.locator('#frame').evaluate(element=>element.scrollWidth<=element.clientWidth),true,`no horizontal overflow at ${width}`);
    }
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?one`);
    assert.equal(await page.getByRole('button',{name:'对照资料'}).isDisabled(),true);
    await page.getByLabel('资料一查找原句').fill('开头');
    assert.equal(await page.getByRole('button',{name:'收下选文'}).isEnabled(),true);
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?pages`);
    await page.getByRole('button',{name:'对照资料'}).click();
    assert.equal(await page.getByLabel('资料二版本').inputValue(),'a1');
    assert.equal(await page.getByLabel('资料二页面').inputValue(),'p2');
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?versions`);
    await page.getByRole('button',{name:'对照资料'}).click();
    assert.equal(await page.getByLabel('资料二版本').inputValue(),'a2');
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?scopedone`);
    assert.equal(await page.getByLabel('资料一来源').inputValue(),'a');
    assert.equal(await page.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await page.getByLabel('资料一页面').inputValue(),'p1');
    await page.getByRole('button',{name:'与项目资料对照'}).click();
    assert.equal(await page.getByLabel('资料一来源').inputValue(),'a');
    assert.equal(await page.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await page.getByLabel('资料一页面').inputValue(),'p1');
    assert.equal(await page.getByLabel('资料二来源').inputValue(),'b');
    assert.equal(await page.getByText('原文 · 全项目').isVisible(),true);
    await page.getByRole('button',{name:'返回当前主题'}).click();
    assert.equal(await page.getByLabel('资料一来源').inputValue(),'a');
    assert.equal(await page.getByRole('region',{name:'资料二'}).count(),0);
    await page.getByRole('button',{name:'查看全项目'}).click();
    await page.getByRole('button',{name:'对照资料'}).click();
    assert.equal(await page.getByLabel('资料二来源').inputValue(),'b');
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?scopedlink`);
    await page.getByLabel('资料一版本').selectOption('a1');
    await page.getByLabel('资料一页面').selectOption('p2');
    await page.getByRole('button',{name:'查看全项目'}).click();
    assert.equal(await page.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await page.getByLabel('资料一页面').inputValue(),'p2');
    await page.getByRole('button',{name:'返回当前主题'}).click();
    assert.equal(await page.getByLabel('资料一版本').inputValue(),'a1');
    assert.equal(await page.getByLabel('资料一页面').inputValue(),'p2');
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?scopedblank`);
    assert.equal(await page.getByText('当前主题暂无收录的正文。').isVisible(),true);
    assert.equal(await page.getByRole('button',{name:'与项目资料对照'}).count(),0);
    await page.getByRole('button',{name:'查看全项目'}).click();
    assert.equal(await page.getByLabel('资料一来源').inputValue(),'b');
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/tests/browser/source-comparison.html?scoped`);
    assert.equal(await page.getByText('当前主题暂无收录的正文。').isVisible(),true);
    assert.equal(await page.getByLabel('资料一正文').count(),0);
    await page.getByRole('button',{name:'查看全项目'}).click();
    assert.equal(await page.getByLabel('资料一来源').inputValue(),'a');
    await page.getByRole('button',{name:'返回当前主题'}).click();
    assert.equal(await page.getByText('当前主题暂无收录的正文。').isVisible(),true);
    assert.deepEqual(errors,[]);
    console.log('PASS source comparison search, exact Unicode and newline positions, keyboard, duplicate prevention, independent panes, reveal and narrow layout');
  }catch(error){if(errors.length)console.error('Browser errors:',errors);throw error;}finally{
    await browser.close();await server.close();fs.rmSync(cacheDir,{recursive:true,force:true});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
