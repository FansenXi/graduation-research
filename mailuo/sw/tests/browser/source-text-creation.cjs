'use strict';
// Real homepage-to-project journey. The project and both texts are synthetic.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5181/';
const dir=process.env.MAILUO_BROWSER_EVIDENCE;if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');fs.mkdirSync(dir,{recursive:true});
const button=(host,name)=>host.getByRole('button',{name,exact:true});
(async()=>{
  const {decodeProject}=await import('../../dist/project-files/src/index.js');
  const browser=await chromium.launch({headless:true,executablePath:process.env.MAILUO_EDGE||'/usr/bin/chromium',args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce',acceptDownloads:true});
  await context.addInitScript(()=>{Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    // Slow only this fixture's browser file read to exercise the race deterministically.
    const read=File.prototype.arrayBuffer;File.prototype.arrayBuffer=async function(){if(this.name==='慢速.txt')await new Promise(resolve=>setTimeout(resolve,1500));return read.call(this);};
  });
  const page=await context.newPage();page.setDefaultTimeout(20000);
  const status=text=>page.getByRole('status').filter({hasText:text});
  const title=page.getByLabel('来源标题',{exact:true}),location=page.getByLabel('链接或档案定位',{exact:true}),body=page.getByLabel('正文',{exact:true}),file=page.getByLabel('选择文本文件');
  const text1='  甲的虚构手稿\r\n\r\n第二段 🌱。  \r\n',text2='乙的虚构记录。\n  换行后的内容。';
  async function download(name){const [d]=await Promise.all([page.waitForEvent('download'),button(page,'下载副本').click()]);const target=path.join(dir,name+'.mlproj');await d.saveAs(target);const close=button(page,'关闭项目文件');if(await close.isVisible())await close.click();return (await decodeProject(fs.readFileSync(target))).workspace;}
  async function history(action){await button(page,action).click();await status('已'+action).waitFor();}
  async function capture(name){await page.screenshot({path:path.join(dir,name+'.png')});}
  try{
    await page.goto(base);await button(page,'新建项目').click();await page.getByRole('heading',{name:'空工作区'}).waitFor();await button(page,'资料').click();await button(page,'管理来源').click();
    // An invalid file never replaces the current fields; cancelled drafts leave no source.
    await title.fill('保留的草稿');await location.fill('虚构档案 1');await body.fill('未提交的草稿');
    await file.setInputFiles({name:'替换.txt',mimeType:'text/plain',buffer:Buffer.from('不得覆盖')});await status('请先清空正文').waitFor();assert.equal(await body.inputValue(),'未提交的草稿');
    await button(page,'取消').click();assert.equal(await title.inputValue(),'');assert.equal(await body.inputValue(),'');
    await file.setInputFiles({name:'慢速.txt',mimeType:'text/plain',buffer:Buffer.from('旧文件内容')});await page.getByText('正在读取 慢速.txt',{exact:true}).waitFor();assert.ok(await button(page,'创建来源').isDisabled());await body.fill('读取期间写入');await page.waitForTimeout(1800);assert.equal(await body.inputValue(),'读取期间写入');await button(page,'取消').click();
    await file.setInputFiles({name:'慢速.txt',mimeType:'text/plain',buffer:Buffer.from('旧项目内容')});await button(page,'返回工作区首页').click();const discard=button(page,'放弃草稿并返回首页');if(await discard.isVisible())await discard.click();await button(page,'新建项目').click();await button(page,'资料').click();await button(page,'管理来源').click();await page.waitForTimeout(1800);assert.equal(await body.inputValue(),'');assert.equal(await title.inputValue(),'');
    await title.fill('文件失败后保留');await location.fill('失败前的定位');
    await file.setInputFiles({name:'错误.txt',mimeType:'text/plain',buffer:Buffer.from([0xff,0xfe,0x61])});await status('有效的 UTF-8').waitFor();assert.equal(await body.inputValue(),'');assert.equal(await title.inputValue(),'文件失败后保留');assert.equal(await location.inputValue(),'失败前的定位');
    await file.setInputFiles({name:'空白.md',mimeType:'text/plain',buffer:Buffer.from(' \n\t')});await status('文件正文为空').waitFor();assert.equal(await title.inputValue(),'文件失败后保留');await button(page,'取消').click();
    await title.fill('目录来源');await button(page,'创建来源').click();await page.locator('.source-entry').filter({hasText:'目录来源'}).waitFor();await history('撤销');
    await page.getByText('批量导入来源',{exact:true}).click();await page.getByLabel('来源 JSONL').fill('{"id":"source:test-jsonl","title":"JSONL 来源"}');await button(page,'导入来源').click();await page.locator('.source-entry').filter({hasText:'JSONL 来源'}).waitFor();await history('撤销');await page.getByText('批量导入来源',{exact:true}).click();
    const preview=page.waitForEvent('filechooser');
    await button(page,'选择文本文件').click();
    await (await preview).setFiles({name:'未采用.md',mimeType:'text/plain',buffer:Buffer.from('未采用的文稿')});
    await button(page,'确认添加资料').waitFor();
    assert.equal(await page.getByText('待添加',{exact:true}).count(),1);
    await button(page,'取消').click();
    assert.equal(await body.inputValue(),'');
    assert.equal(await title.inputValue(),'');
    assert.equal(await page.getByText('未采用.md',{exact:true}).count(),0);
    const chooser1=page.waitForEvent('filechooser');
    await button(page,'选择文本文件').click();
    await (await chooser1).setFiles({name:'虚构甲.txt',mimeType:'text/plain',buffer:Buffer.from(text1)});
    await page.getByText('虚构甲.txt',{exact:true}).waitFor();
    assert.equal(await title.inputValue(),'虚构甲');
    assert.equal(await file.isVisible(),false,'the browser file input resets after reading and should not contradict the loaded file');
    assert.equal(await body.inputValue(),text1.replace(/\r\n/g,'\n'));
    await capture('file-loaded');
    await title.fill('虚构甲修订标题');await location.fill('虚构档案甲');await body.focus();await body.press('Control+End');await body.type('丙');await button(page,'确认添加资料').click();await page.locator('.source-entry').filter({hasText:'虚构甲修订标题'}).waitFor();
    assert.equal(await page.getByText('虚构甲.txt',{exact:true}).count(),0);
    const first=await download('first');assert.ok(!first.sources.some(s=>s.title==='未采用'));let s1=first.sources.find(s=>s.title==='虚构甲修订标题');assert.ok(s1);assert.equal(s1.uri,'虚构档案甲');assert.equal(first.sourceVersions.find(v=>v.sourceId===s1.id).pages[0].text,text1+'丙');
    await capture('first');await history('撤销');let undone=await download('undo-first');assert.equal(undone.sources.some(s=>s.id===s1.id),false);assert.equal((undone.sourceVersions||[]).some(v=>v.sourceId===s1.id),false);
    await history('重做');let redone=await download('redo-first');assert.deepEqual(redone,first);
    // A second source enters through paste and can be edited before creation.
    await title.fill('虚构乙');await location.fill('虚构档案乙');await body.fill(text2);await button(page,'创建来源').click();await page.locator('.source-entry').filter({hasText:'虚构乙'}).waitFor();
    const both=await download('both');const s2=both.sources.find(s=>s.title==='虚构乙');assert.ok(s2);assert.equal(both.sourceVersions.find(v=>v.sourceId===s2.id).pages[0].text,text2);
    await history('撤销');const one=await download('undo-second');assert.deepEqual(one,first);await history('重做');assert.deepEqual(await download('redo-second'),both);
    // Cancel one writing attempt, then select and take text to create a topic.
    const entry=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:'虚构甲修订标题'})});
    if(await entry.getAttribute('open')===null)await entry.locator(':scope > summary').click();
    if(await entry.locator('details.source-version-pages').getAttribute('open')===null){await entry.locator('details.source-version-pages > summary').click();}
    await button(entry,'从原文提炼主题').click();let writing=page.getByRole('dialog',{name:'主题写作'});await writing.waitFor();await button(writing,'关闭').click();await writing.waitFor({state:'hidden'});
    await button(entry,'从原文提炼主题').click();await writing.waitFor();const excerpt=writing.getByRole('textbox',{name:'资料一正文'});await excerpt.click();await excerpt.press('Control+A');await button(writing,'收下选文').click();await writing.getByLabel('主题名称').fill('虚构资料主题');await writing.getByLabel('主题笔记').fill('根据虚构资料整理。');await button(writing,'创建主题').click();await status('已创建主题').waitFor();
    const extracted=await download('extracted');const record=extracted.records.find(r=>r.fields.name==='虚构资料主题');assert.ok(record);const quote=extracted.citations.find(c=>c.target.id===record.id);assert.ok(quote);assert.equal(quote.locator.sourceId,s1.id);assert.equal(quote.locator.excerpt,text1+'丙');assert.deepEqual(quote.locator.range,{start:0,end:Array.from(text1+'丙').length});
    await history('撤销');assert.deepEqual(await download('undo-extraction'),both);await history('重做');assert.deepEqual(await download('redo-extraction'),extracted);await capture('extracted');
    await button(page,'返回工作区首页').click();const dialog=page.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'返回首页').click();await page.getByRole('heading',{name:'打开项目'}).waitFor();
    const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();await (await chooser).setFiles(path.join(dir,'redo-extraction.mlproj'));await button(page,'资料').click();await button(page,'管理来源').click();await page.getByText('虚构乙',{exact:true}).click();await page.getByText('初版 · 正文',{exact:true}).last().click();await page.getByText('乙的虚构记录。',{exact:false}).waitFor();await capture('reopened');
    console.log('PASS source text creation, validation, cancel, atomic history, extraction and reopening');
  }catch(error){await page.screenshot({path:path.join(dir,'failure.png')});fs.writeFileSync(path.join(dir,'failure.txt'),await page.locator('body').innerText());throw error;}finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
