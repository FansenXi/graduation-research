'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const baseUrl = (process.env.MAILUO_BASE_URL || 'http://127.0.0.1:5173').replace(/\/$/,'');
const evidenceDir = process.env.MAILUO_BROWSER_EVIDENCE;

async function newInstrumentedPage(browser,hasTouch=false,mobile=false){
  const context = await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},isMobile:mobile,locale:'zh-CN',hasTouch});
  return {page:await context.newPage()};
}

async function screenshot(page,name){
  if(!evidenceDir)return;
  fs.mkdirSync(evidenceDir,{recursive:true});
  await page.screenshot({path:path.join(evidenceDir,name+'.png')});
}

async function verifyCreation(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  const importedSource={id:'source:research-utrecht-edition',title:'乌得勒支塔钟改装合同 · 惠更斯全集第 XVII 卷',url:'https://www.dbnl.org/tekst/huyg003oeuv17_01/huyg003oeuv17_01_0010.php',note:'附录 III，第 77 页'};
  await page.getByRole('button',{name:'来源',exact:true}).click();
  await page.getByText('乌得勒支塔钟改装合同抄录',{exact:true}).waitFor();
  await page.getByText('批量导入来源',{exact:true}).click();
  const input=page.getByLabel('来源 JSONL');
  const importButton=page.getByRole('button',{name:'导入来源',exact:true});
  await input.fill([importedSource,{...importedSource,id:'source:utrecht-clock-contract'}].map(source=>JSON.stringify(source)).join('\n'));
  await importButton.click();
  await page.getByRole('status').filter({hasText:'来源 ID 已存在'}).waitFor();
  assert.equal(await page.getByText(importedSource.title,{exact:true}).count(),0);
  await input.fill(JSON.stringify(importedSource));
  await importButton.click();
  await page.getByText(importedSource.title,{exact:true}).click();
  assert.equal(await page.getByRole('link',{name:importedSource.url,exact:true}).getAttribute('href'),importedSource.url);
  await page.getByText(importedSource.note,{exact:true}).waitFor();
  console.log('PASS source JSONL imports with a citation locator and rejects a conflicting batch atomically');
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByRole('button',{name:'新建专题',exact:true}).click();
  await page.getByLabel('专题名称').fill('乌得勒支塔钟改装研究');
  await page.getByLabel('专题范围').fill('核查科斯特承接改装的合同条款。');
  await page.getByLabel(/宏观锚点/).selectOption(['pendulum','craft']);
  await page.getByLabel(/专题来源/).selectOption(['source:utrecht-clock-contract',importedSource.id]);
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 1',exact:true}).fill('制造与合同');
  await page.getByLabel('研究单元 1 的成员').selectOption('utrecht-clock-contracting');
  await page.getByLabel('研究单元 1 的返回区域').selectOption('craft');
  await page.getByLabel('关系引用 · 科斯特承接塔钟改装',{exact:true}).selectOption('seed:mb04:8');
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 2',exact:true}).fill('履约核查');
  await page.getByLabel('所属研究单元 · 科斯特承接塔钟改装',{exact:true}).selectOption({label:'履约核查'});
  await page.getByLabel('研究单元 2 的返回区域').selectOption('craft');
  await page.getByLabel('作为研究活动 · 科斯特承接塔钟改装',{exact:true}).check();
  await page.getByLabel('研究单元 2 的成员').selectOption('utrecht-clock-contract');
  await page.getByRole('button',{name:'添加阅读路径'}).click();
  await page.getByLabel('路径名称').fill('从制造到证据');
  await page.getByLabel('添加阅读单元').selectOption({label:'制造与合同'});
  await page.getByRole('button',{name:'保存专题'}).click();
  await page.getByText('版本 1 · 本地研究者',{exact:true}).waitFor({timeout:5000});
  const id=await page.getByLabel('专题',{exact:true}).inputValue();
  assert.match(id,/^context:/);
  await page.reload();
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption(id);
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await page.getByLabel('专题名称').inputValue(),'乌得勒支塔钟改装研究');
  assert.deepEqual(await page.getByLabel(/宏观锚点/).locator('option:checked').evaluateAll(options=>options.map(option=>option.value).sort()),['craft','pendulum']);
  assert.deepEqual(await page.getByLabel(/专题来源/).locator('option:checked').evaluateAll(options=>options.map(option=>option.value).sort()),[importedSource.id,'source:utrecht-clock-contract']);
  await page.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('路径名称').inputValue(),'从制造到证据');
  console.log('PASS create research context, source, anchors, membership, reading path and reload');
  assert.equal(await page.getByLabel('研究单元 1 的返回区域').inputValue(),'craft');
  assert.ok(await page.getByLabel('作为研究活动 · 科斯特承接塔钟改装',{exact:true}).isChecked());
  assert.equal(await page.getByLabel('关系引用 · 科斯特承接塔钟改装',{exact:true}).inputValue(),'seed:mb04:8');
  assert.equal(await page.getByLabel('所属研究单元 · 科斯特承接塔钟改装',{exact:true})
    .locator('option:checked').textContent(),'履约核查');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  const scale=page.getByRole('slider',{name:'缩放比例'});
  const sliderBox=await scale.boundingBox();
  const {min,max}=await scale.evaluate(input=>({min:Number(input.min),max:Number(input.max)}));
  const targetX=8+(sliderBox.width-16)*(1.8-min)/(max-min);
  await scale.click({position:{x:targetX,y:sliderBox.height/2}});
  await page.getByRole('button',{name:'科斯特承接塔钟改装',exact:true}).waitFor();
  assert.ok(Number(await scale.inputValue())<2.1,'activity should be visible before the evidence scale');
  assert.equal(await page.getByRole('button',{name:'乌得勒支塔钟改装合同',exact:true}).count(),0);
  await scale.press('End');
  await page.getByRole('button',{name:'乌得勒支塔钟改装合同',exact:true}).waitFor();
  await page.getByRole('button',{name:'科斯特承接塔钟改装',exact:true}).click();
  await scale.focus();
  await scale.press('Home');
  await page.getByText(/科斯特承接塔钟改装 → /).waitFor({timeout:5000});
  const trace=await page.getByLabel('跨尺度导航路径').innerText();
  assert.equal(trace,'科斯特承接塔钟改装 → 工匠制造');
  console.log('PASS newly authored section remaps to its saved craft anchor',trace);
  await screenshot(page,'g1-create');
  const bundle=await downloadWorkspace(page);
  const {page:restored}=await newInstrumentedPage(browser);
  await restored.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await restored.locator('input[type=file]').setInputFiles({name:bundle.name,mimeType:'application/zip',buffer:bundle.bytes});
  await restored.getByRole('status').filter({hasText:'已导入'}).waitFor();
  await restored.getByRole('button',{name:'研究语境',exact:true}).click();
  await restored.getByLabel('专题',{exact:true}).selectOption(id);
  await restored.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.deepEqual(await restored.getByLabel(/专题来源/).locator('option:checked')
    .evaluateAll(options=>options.map(option=>option.value).sort()),[importedSource.id,'source:utrecht-clock-contract']);
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const sources=JSON.parse(decodeZip((await downloadWorkspace(restored)).bytes)['sources.json']);
  assert.deepEqual(sources.find(source=>source.id===importedSource.id),{...importedSource,reviewStatus:'unverified'});
  await restored.context().close();
  console.log('PASS imported citation and its context reference survive ZIP restore in an independent workspace');
  await page.context().close();
}

async function downloadWorkspace(page){
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 ZIP'}).click();
  const download=await pending;
  return {name:download.suggestedFilename(),bytes:fs.readFileSync(await download.path())};
}

function verifyHistoryEquals(expected,actual){
  for(const file of ['schema.json','records.json','relations.json','sources.json']){
    assert.ok(Object.hasOwn(expected,file),file+' must be present');
    assert.deepEqual(JSON.parse(actual[file]),JSON.parse(expected[file]),file+' must be unchanged');
  }
  assert.equal(actual['organization.json'],expected['organization.json'],'organization must be unchanged');
}

async function verifyContextCommandParity(browser){
  const {page}=await newInstrumentedPage(browser);
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-context-parity-'));
  const input=path.join(directory,'base.json'),output=path.join(directory,'edited.json');
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const now='2026-11-19T12:00:00.000Z';
  const title='机械设计、钟表作坊与航海试验';
  try{
    await page.clock.setFixedTime(new Date(now));
    await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
    await page.getByRole('button',{name:'研究语境',exact:true}).click();
    await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    const archive=decodeZip((await downloadWorkspace(page)).bytes);
    const base={format:'mailuo-workspace',formatVersion:'0.5.1',id:JSON.parse(archive['manifest.json']).packId};
    for(const key of ['schema','records','relations','sources','views','contexts','organization']){
      if(archive[key+'.json']!==undefined)base[key]=JSON.parse(archive[key+'.json']);
    }
    if(archive['context-versions.json']!==undefined)base.contextVersions=JSON.parse(archive['context-versions.json']);
    const before=base.contexts.find(item=>item.context.id==='context:timekeeping');
    const document=structuredClone(before);
    const version=before.context.version+1;
    const history=[...before.context.revisionHistory,{
      revision:version,author:before.context.author,at:now,summary:'编辑研究语境',ops:1,
    }];
    Object.assign(document.context,{label:title,version,updatedAt:now,revisionHistory:history});
    const operation={type:'context.upsert',expectedVersion:before.context.version,document};
    fs.writeFileSync(input,JSON.stringify(base));
    execFileSync(process.execPath,[path.resolve(__dirname,'../../tools/workspace-edit.mjs'),'apply',
      '--workspace',input,'--operations','-','--output',output],{input:JSON.stringify([operation])});
    const expected=JSON.parse(fs.readFileSync(output,'utf8'));

    await page.getByRole('button',{name:'编辑专题',exact:true}).click();
    await page.getByLabel('专题名称').fill(title);
    await page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(){
        IDBObjectStore.prototype.put=put;
        throw new DOMException('专题存储测试失败','QuotaExceededError');
      };
    });
    await page.getByRole('button',{name:'保存专题',exact:true}).click();
    await page.getByRole('alert').filter({hasText:'专题存储测试失败'}).waitFor();
    assert.equal(await page.getByLabel('专题名称').inputValue(),title);
    const preserved=decodeZip((await downloadWorkspace(page)).bytes);
    assert.equal(preserved['contexts.json'],archive['contexts.json']);
    assert.equal(preserved['context-versions.json'],archive['context-versions.json']);

    await page.getByRole('button',{name:'保存专题',exact:true}).click();
    await page.getByText(`版本 ${version} · ${before.context.author}`,{exact:true}).waitFor();
    async function compare(expectedContexts){
      const saved=decodeZip((await downloadWorkspace(page)).bytes);
      assert.deepEqual(JSON.parse(saved['contexts.json']),expectedContexts);
      assert.deepEqual(JSON.parse(saved['context-versions.json']),expected.contextVersions);
      verifyHistoryEquals(archive,saved);
      assert.equal(saved['views.json'],archive['views.json']);
    }
    await compare(expected.contexts);
    await page.getByRole('button',{name:'撤销专题编辑',exact:true}).click();
    await page.getByText(`版本 ${before.context.version} · ${before.context.author}`,{exact:true}).waitFor();
    await compare(base.contexts);
    await page.getByRole('button',{name:'重做专题编辑',exact:true}).click();
    await page.getByText(`版本 ${version} · ${before.context.author}`,{exact:true}).waitFor();
    await compare(expected.contexts);
    await page.reload();
    await page.getByRole('button',{name:'研究语境',exact:true}).click();
    await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
    await page.getByText(`版本 ${version} · ${before.context.author}`,{exact:true}).waitFor();
    await compare(expected.contexts);
    console.log('PASS same context revision through GUI and CLI, failed save draft, undo/redo and reload');
  }finally{
    await page.context().close();
    for(const file of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,file));
    fs.rmdirSync(directory);
  }
}

async function verifyArchiveVersions(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  const {decodeZip,encodeZip}=await import('../../dist/archive-engine/src/index.js');
  const original=decodeZip((await downloadWorkspace(page)).bytes);
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  await page.getByLabel('专题名称').fill('摆钟与精密计时验收');
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 5',exact:true}).fill('传播候选研究单元');
  await page.getByLabel('研究单元 5 的成员').selectOption('utrecht-clock-contracting');
  await page.getByLabel('添加阅读单元').selectOption({label:'传播候选研究单元'});
  await page.getByRole('button',{name:'上移阅读步骤 5',exact:true}).click();
  await page.getByRole('button',{name:'保存专题'}).click();
  await page.getByText('版本 4 · 脉络项目').waitFor({timeout:2000});
  await page.reload();
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await page.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.equal(await page.getByRole('textbox',{name:'研究单元 5',exact:true}).inputValue(),'传播候选研究单元');
  await page.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  console.log('PASS timekeeping form edit, cited record reference and reload');
  const zip=await downloadWorkspace(page);
  const edited=decodeZip(zip.bytes);
  verifyHistoryEquals(original,edited);
  assert.notEqual(edited['contexts.json'],original['contexts.json']);
  const {page:restored}=await newInstrumentedPage(browser);
  await restored.goto(baseUrl+'/?renderer=2d');
  await restored.getByRole('button',{name:'研究语境',exact:true}).click();
  await restored.locator('input[type=file]').setInputFiles({name:zip.name,mimeType:'application/zip',buffer:zip.bytes});
  await restored.getByRole('button',{name:'研究语境',exact:true}).click();
  await restored.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await restored.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await restored.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.equal(await restored.getByRole('textbox',{name:'研究单元 5',exact:true}).inputValue(),'传播候选研究单元');
  await restored.getByText('科斯特承接塔钟改装 · 专题成员',{exact:true}).waitFor();
  assert.match(await restored.locator('fieldset fieldset ol li').nth(3).innerText(),/传播候选研究单元/);
  console.log('PASS ZIP export and import in independent browser context, including reading order');
  await restored.getByRole('button',{name:'取消',exact:true}).click();
  await restored.getByText('专题版本',{exact:true}).click();
  await restored.getByRole('button',{name:'恢复版本 3 为新版本',exact:true}).click();
  await restored.getByText('版本 5 · 脉络项目',{exact:true}).waitFor();
  await restored.getByRole('button',{name:'恢复版本 4 为新版本',exact:true}).click();
  await restored.getByText('版本 6 · 脉络项目',{exact:true}).waitFor();
  await restored.getByRole('button',{name:'编辑专题',exact:true}).click();
  assert.equal(await restored.getByLabel('专题名称').inputValue(),'摆钟与精密计时验收');
  assert.match(await restored.locator('fieldset fieldset ol li').nth(3).innerText(),/传播候选研究单元/);
  console.log('PASS archived version 3 restored as 5, then version 4 as 6');
  const recovered=decodeZip((await downloadWorkspace(restored)).bytes);
  verifyHistoryEquals(original,recovered);
  assert.ok(recovered['context-versions.json']);
  console.log('PASS browser ZIP history equivalence before and after authoring, import and version restore');
  await screenshot(restored,'g1-restored');
  const damagedContexts=JSON.parse(recovered['contexts.json']);
  const damagedClock=damagedContexts.find(item=>item.context.id==='context:timekeeping');
  damagedClock.memberships[0].subject.id='test:missing-historical-record';
  const damaged=encodeZip({...recovered,'contexts.json':JSON.stringify(damagedContexts)});
  await restored.locator('input[type=file]').setInputFiles({
    name:'invalid-context.atlas.zip',mimeType:'application/zip',buffer:Buffer.from(damaged),
  });
  await restored.getByText(/导入未完成：.*missing record test:missing-historical-record/).waitFor();
  await restored.reload();
  await restored.locator('.atlas-canvas').waitFor();
  const preserved=decodeZip((await downloadWorkspace(restored)).bytes);
  for(const file of ['contexts.json','context-versions.json']){
    assert.deepEqual(JSON.parse(preserved[file]),JSON.parse(recovered[file]),file+' must survive rejected import');
  }
  verifyHistoryEquals(recovered,preserved);
  console.log('PASS structurally valid ZIP with an invalid context leaves saved workspace unchanged');
  await restored.context().close();
  await page.context().close();
}

async function verifyUserRecordExtension(browser){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  const label='验收用作坊活动';
  await page.getByRole('button',{name:'记录',exact:true}).click();
  await page.getByLabel('记录类型',{exact:true}).selectOption('history.event');
  await page.locator('#field-name').fill(label);
  await page.locator('#field-domain').fill('mb04');
  await page.locator('#field-tier').fill('micro');
  await page.locator('#field-review').fill('candidate');
  await page.getByRole('button',{name:'创建新记录',exact:true}).click();
  const snapshot=decodeZip((await downloadWorkspace(page)).bytes);
  const record=JSON.parse(snapshot['records.json']).find(item=>item.fields.name===label);
  assert.ok(record?.id.startsWith('user:'));
  await page.getByRole('button',{name:'关系',exact:true}).click();
  await page.locator('.inspector').getByLabel(/关系类型/).selectOption('history.rel.associated_with');
  await page.getByRole('combobox',{name:/^选择起点记录/}).selectOption(record.id);
  await page.getByRole('combobox',{name:/^选择终点记录/}).selectOption('craft');
  await page.locator('#field-description').fill('验收用候选关系');
  await page.locator('#field-layer').fill('micro');
  await page.locator('#field-status').fill('inference');
  await page.getByRole('button',{name:'建立关系',exact:true}).click();
  await page.getByRole('button',{name:'研究语境',exact:true}).click();
  await page.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  await page.getByRole('button',{name:'编辑专题',exact:true}).click();
  await page.getByRole('button',{name:'添加研究单元'}).click();
  await page.getByRole('textbox',{name:'研究单元 5',exact:true}).fill('验收扩展');
  await page.getByLabel('研究单元 5 的成员').selectOption(record.id);
  await page.getByLabel('作为研究活动 · '+label,{exact:true}).check();
  await page.getByLabel('研究单元 5 的返回区域').selectOption('craft');
  await page.getByRole('button',{name:'保存专题',exact:true}).click();
  await page.getByText('版本 4 · 脉络项目',{exact:true}).waitFor();
  const scale=page.getByRole('slider',{name:'缩放比例'});
  await scale.focus();
  await scale.press('End');
  await page.getByRole('button',{name:label,exact:true}).click();
  await scale.focus();
  await scale.press('Home');
  const trail=page.getByLabel('跨尺度导航路径');
  await trail.waitFor();
  assert.equal(await trail.innerText(),label+' → 工匠制造');
  const bundle=await downloadWorkspace(page);
  const output=decodeZip(bundle.bytes);
  const extension=JSON.parse(output['relations.json']).find(item=>item.roles.source?.includes(record.id)&&item.roles.target?.includes('craft'));
  assert.equal(extension?.fields.status,'inference');
  const {page:reopened}=await newInstrumentedPage(browser);
  await reopened.goto(baseUrl+'/?renderer=2d');
  await reopened.locator('input[type=file]').setInputFiles({
    name:bundle.name,mimeType:'application/zip',buffer:bundle.bytes,
  });
  await reopened.getByText(/^已导入 \d+ 条对象记录$/).waitFor();
  await reopened.reload();
  await reopened.getByRole('button',{name:'研究语境',exact:true}).click();
  await reopened.getByLabel('专题',{exact:true}).selectOption('context:timekeeping');
  const importedScale=reopened.getByRole('slider',{name:'缩放比例'});
  await importedScale.focus();
  await importedScale.press('End');
  await reopened.getByRole('button',{name:label,exact:true}).click();
  await importedScale.focus();
  await importedScale.press('Home');
  const importedTrail=reopened.getByLabel('跨尺度导航路径');
  await importedTrail.waitFor();
  assert.equal(await importedTrail.innerText(),label+' → 工匠制造');
  const restored=decodeZip((await downloadWorkspace(reopened)).bytes);
  verifyHistoryEquals(output,restored);
  assert.deepEqual(JSON.parse(restored['contexts.json']),JSON.parse(output['contexts.json']));
  await reopened.context().close();
  await page.context().close();
  console.log('PASS author a new record and candidate relation, restore in an independent workspace and remap');
}
async function verifyArchiveOrganization(browser){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-of-science&renderer=2d');
  await page.getByRole('button',{name:'导出 ZIP',exact:true}).waitFor();
  await page.locator('.atlas-canvas').waitFor();
  const zip=await downloadWorkspace(page);
  const original=decodeZip(zip.bytes);
  assert.ok(JSON.parse(original['organization.json']).lineages.length>0);
  const {page:restored}=await newInstrumentedPage(browser);
  await restored.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await restored.locator('input[type=file]').setInputFiles({name:zip.name,mimeType:'application/zip',buffer:zip.bytes});
  await restored.getByText(/^已导入 \d+ 条对象记录$/).waitFor();
  await restored.reload();
  await restored.locator('.atlas-canvas').waitFor();
  verifyHistoryEquals(original,decodeZip((await downloadWorkspace(restored)).bytes));
  await restored.locator('input[type=file]').setInputFiles({
    name:'broken.zip',mimeType:'application/zip',buffer:Buffer.from('broken archive'),
  });
  await restored.getByText(/^导入未完成：/).waitFor();
  verifyHistoryEquals(original,decodeZip((await downloadWorkspace(restored)).bytes));
  await restored.context().close();
  await page.context().close();
  console.log('PASS nonempty organization survives import in a different bundled corpus');
}
async function pinch(page,canvas,start,end,mobile=false){
  const box=await canvas.boundingBox();
  assert.ok(box);
  const cx=box.x+box.width*(mobile ? .58 : .48),cy=box.y+box.height*(mobile ? .32 : .56);
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,r)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:r===0?[]:[
    {x:cx-r,y:cy,id:1},{x:cx+r,y:cy,id:2},
  ]});
  try{
    await touch('touchStart',start);
    for(let step=1;step<=16;step++)await touch('touchMove',start+(end-start)*step/16);
    await touch('touchEnd',0);
  }finally{
    await cdp.detach();
  }
}
async function verifyAtlasNavigation(browser,hasTouch=false){
  const {page}=await newInstrumentedPage(browser,hasTouch);
  await page.goto(baseUrl+'/?pack=history-of-science&renderer=2d');
  await page.getByRole('link',{name:'打开摆钟等研究专题',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.get('pack')==='history-seed'&&url.searchParams.get('renderer')==='2d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  await page.getByRole('heading',{name:'摆钟与制造实践',exact:true}).waitFor();
  await page.getByRole('heading',{name:'作坊协作与技术传播',exact:true}).waitFor();
  const unit=page.getByRole('button',{name:'查看「作坊协作与技术传播」',exact:true});
  await unit.click();
  assert.equal(await unit.getAttribute('aria-pressed'),'true');
  const visibleCount=async()=>Number((await page.locator('.status-bar').innerText()).match(/(\d+) 个可见对象/)[1]);
  const scopedCount=await visibleCount();
  await page.getByRole('button',{name:'显示整个专题',exact:true}).click();
  assert.equal(await unit.getAttribute('aria-pressed'),'false');
  assert.ok(await visibleCount()>scopedCount,'whole topic should restore activities from other units');
  const scale=page.getByRole('slider',{name:'缩放比例'});
  await page.getByText('专题阅读路径',{exact:true}).click();
  await page.getByRole('button',{name:'航海应用与使用限制',exact:true}).click();
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).waitFor();
  assert.ok(Number(await scale.inputValue())<2.1,'reading path should open the activity before its evidence');
  await page.getByText('专题阅读路径',{exact:true}).click();
  await scale.focus();
  await scale.press('End');
  await page.getByRole('link',{name:/乌得勒支/}).first().waitFor({timeout:6000});
  const workshop=page.getByRole('link',{name:'科斯特与约翰·弗罗曼蒂尔的合同抄录',exact:true});
  await workshop.waitFor();
  assert.match(await workshop.getAttribute('href'),/huyg003oeuv17_01_0004/);
  assert.match(await page.getByLabel('证据定位',{exact:true}).last().innerText(),/不足以确定跨国技术传播路径/);
  assert.match(await page.getByLabel('证据定位',{exact:true}).first().innerText(),/第 77 页合同正文/);
  await page.getByText('关联关系',{exact:true}).first().click();
  await page.locator('details[open]').getByText('科斯特承接塔钟改装',{exact:true}).waitFor();
  await page.locator('details[open]').getByText('乌得勒支塔钟改装合同',{exact:true}).waitFor();
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).click();
  if(hasTouch){
    await pinch(page,page.locator('.atlas-canvas'),180,20);
  }else{
    await scale.focus();
    await scale.press('Home');
  }
  await page.locator('.status-bar').getByLabel('跨尺度导航路径').waitFor({timeout:5000});
  const trace=await page.getByLabel('跨尺度导航路径').innerText();
  if (!/航海计时与船体摇摆 → .+/.test(trace)||trace.endsWith('摆钟与精密计时')) throw Error(trace);
  if(evidenceDir)await page.waitForTimeout(500);
  await screenshot(page,hasTouch?'g1-remap-2d-touch':'g1-remap-2d');
  await page.getByRole('button',{name:'返回专题入口',exact:true}).click();
  await page.locator('.status-bar').getByText('摆钟与精密计时',{exact:true}).waitFor();
  console.log(hasTouch?'PASS simulated touch cross-anchor exit and explicit return:':'PASS 2D cross-anchor exit and explicit return:',trace);

  await page.context().close();
}

async function verifySharedRecordNavigation(browser,renderer='2d'){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer='+renderer);
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  const manufacturing=page.getByRole('button',{name:'查看「摆钟与制造实践」',exact:true});
  await manufacturing.click();
  if(renderer==='3d'){
    const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.move(box.x+box.width*.32,box.y+box.height*.52);
    await page.mouse.wheel(0,-320);
    await page.getByRole('link',{name:/乌得勒支/}).first().waitFor({timeout:8000});
  }
  else await page.getByRole('slider',{name:'缩放比例'}).press('End');
  const coster=page.locator('section').filter({has:page.getByRole('heading',{name:'摆钟与制造实践',exact:true})})
    .getByRole('button',{name:'萨洛蒙·科斯特',exact:true});
  await coster.click();
  const cameraAtCoster=async()=>{
    await page.waitForFunction(()=>{
      const view=window.__spatialDebug?.snapshot();
      return view?.selectedId==='coster'&&view.animating===false;
    });
    return page.evaluate(()=>window.__spatialDebug.snapshot().camera);
  };
  const before=renderer==='3d'?await cameraAtCoster():null;
  await page.getByRole('button',{name:'也见于「作坊协作与技术传播」',exact:true}).click();
  if(before)assert.deepEqual((await cameraAtCoster()).target,before.target,'shared record switch preserves the camera target');
  assert.equal(await page.getByRole('button',{name:'查看「作坊协作与技术传播」',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(await coster.getAttribute('aria-pressed'),'true');
  await page.getByRole('link',{name:'科斯特与约翰·弗罗曼蒂尔的合同抄录',exact:true}).waitFor();
  await page.getByRole('button',{name:'返回上一研究单元',exact:true}).click();
  assert.equal(await manufacturing.getAttribute('aria-pressed'),'true');
  assert.equal(await coster.getAttribute('aria-pressed'),'true');
  await page.getByLabel('沿关系查看其他研究单元').waitFor();
  await page.getByRole('button',{name:/参与活动 → 科斯特与弗罗曼蒂尔订立作坊合同 · 作坊协作与技术传播/}).click();
  assert.equal(await page.getByRole('button',{name:'科斯特与弗罗曼蒂尔订立作坊合同',exact:true}).getAttribute('aria-pressed'),'true');
  await page.getByRole('button',{name:'返回上一研究单元',exact:true}).click();
  assert.equal(await manufacturing.getAttribute('aria-pressed'),'true');
  assert.equal(await coster.getAttribute('aria-pressed'),'true');
  if(renderer==='3d'){
    await page.waitForFunction(()=>{
      const debug=window.__spatialDebug;
      const view=debug?.snapshot();
      const node=debug?.diagnose()?.nodes.find(node=>node.entityId==='coster');
      const canvas=document.querySelector('.spatial-canvas-host canvas')?.getBoundingClientRect();
      const panel=document.querySelector('.inspector')?.getBoundingClientRect();
      return view?.selectedId==='coster'&&!view.animating&&node?.frame?.visible&&node.screen.inFront&&
        canvas&&panel&&node.screen.x>24&&node.screen.x+canvas.left<panel.left-40;
    });
  }
  console.log(renderer,'PASS shared Coster record connects research units and preserves focus on return');
  await page.context().close();
}
async function verifyTelescopeRegression(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('望远镜');
  await page.getByRole('button',{name:'望远镜',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：望远镜、磨镜与观测实践',exact:true}).click();
  await page.getByRole('heading',{name:'磨镜讨论与书信传递',exact:true}).waitFor();
  const scale=page.getByRole('slider',{name:'缩放比例'});
  await scale.focus();
  await scale.press('End');
  const citation=page.getByRole('link',{name:'奥祖致奥尔登堡：评胡克磨镜机械',exact:true});
  await citation.waitFor();
  assert.match(await citation.getAttribute('href'),/makingscience\.royalsociety\.org\/items\/el_a_5\//);
  await page.getByRole('button',{name:'木星斑点与卫星观测',exact:true}).click();
  await scale.focus();
  await scale.press('Home');
  const trail=page.getByLabel('跨尺度导航路径');
  await trail.waitFor();
  assert.equal(await trail.innerText(),'木星斑点与卫星观测 → 望远镜天文观测');
  await page.getByRole('button',{name:'返回专题入口',exact:true}).click();
  await page.locator('.status-bar').getByText('望远镜',{exact:true}).waitFor();
  await screenshot(page,'g1-regression-telescope');
  await page.context().close();
  console.log('PASS telescope context overview, correspondence source, remap and return');
}

async function verifyTychoBibliography(browser){
  const {page}=await newInstrumentedPage(browser);
  try{
    await page.goto(baseUrl+'/?pack=history-seed&renderer=2d');
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('第谷精密观测');
    await page.getByRole('button',{name:'第谷精密观测',exact:true}).click();
    await page.getByRole('button',{name:'进入专题：第谷观测体系与鲁道夫星表',exact:true}).click();
    await page.getByRole('heading',{name:'仪器、助手与观测工作',exact:true}).waitFor();
    await page.getByRole('heading',{name:'数据整理与数学研究',exact:true}).waitFor();
    const initial=(await downloadWorkspace(page)).bytes;

    const scale=page.getByRole('slider',{name:'缩放比例'});
    await scale.focus();
    await scale.press('End');
    await page.locator('summary').filter({hasText:/^专题来源$/}).click();
    const source=page.getByRole('link',{name:'第谷、开普勒与鲁道夫星表 · 参考资料',exact:true});
    await source.waitFor();
    assert.match(await source.getAttribute('href'),/^https:\/\/sil\.si\.edu\//);
    await page.getByText('参考书目',{exact:true}).waitFor();
    await page.getByText(/具体引文位置与历史主张仍需核查/).waitFor();
    await screenshot(page,'g1-tycho-bibliography');
    await page.getByRole('button',{name:'星表中的对数计算',exact:true}).click();
    await scale.focus();
    await scale.press('Home');
    const trail=page.getByLabel('跨尺度导航路径');
    await trail.waitFor();
    assert.equal(await trail.innerText(),'星表中的对数计算 → 对数');
    await page.getByRole('button',{name:'返回专题入口',exact:true}).click();
    await page.locator('.status-bar').getByText('第谷精密观测',{exact:true}).waitFor();
    const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
    assert.deepEqual(decodeZip((await downloadWorkspace(page)).bytes),decodeZip(initial));
    console.log('PASS Tycho overview, bibliography classification, logarithm remap and explicit return without writes');
  }finally{
    await page.context().close();
  }
}

async function startSpatialTiming(page){
  if(!evidenceDir)return;
  await page.evaluate(()=>{
    const start=performance.now(),frames=[],longTasks=[],phases={};
    let previous=start,frame=0;
    const tick=now=>{
      if(now>previous)frames.push(now-previous);
      previous=now;
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    const observer=PerformanceObserver.supportedEntryTypes.includes('longtask')?
      new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(entry=>({at:entry.startTime-start,duration:entry.duration})))):
      undefined;
    observer?.observe({entryTypes:['longtask']});
    window.g1SpatialTiming={
      mark:name=>{phases[name]=performance.now()-start;},
      finish:()=>{
        cancelAnimationFrame(frame);
        observer?.disconnect();
        const snapshot=window.__spatialDebug.snapshot();
        const gl=document.querySelector('.spatial-canvas-host canvas')?.getContext('webgl2');
        const gpu=gl?.getExtension('WEBGL_debug_renderer_info');
        return {sampleMs:performance.now()-start,frames,longTasks,phases,
          viewport:[innerWidth,innerHeight],devicePixelRatio,userAgent:navigator.userAgent,
          renderer:gpu?gl.getParameter(gpu.UNMASKED_RENDERER_WEBGL):undefined,
          spatial:{quality:snapshot.quality,metrics:snapshot.metrics,stats:snapshot.stats,navigation:snapshot.navigation}};
      },
    };
  });
}

async function saveSpatialTiming(page,hasTouch){
  if(!evidenceDir)return;
  const evidence=await page.evaluate(()=>window.g1SpatialTiming.finish());
  assert.ok(evidence.frames.length>4,'navigation sample should contain several frames');
  const sorted=[...evidence.frames].sort((a,b)=>a-b);
  const at=p=>sorted[Math.ceil(sorted.length*p)-1];
  const summary={frames:sorted.length,p50Ms:at(.5),p95Ms:at(.95),maxMs:sorted.at(-1)};
  fs.mkdirSync(evidenceDir,{recursive:true});
  const route=hasTouch?'pinch':'wheel';
  fs.writeFileSync(path.join(evidenceDir,'g1-spatial-'+route+'.json'),JSON.stringify({input:route,summary,...evidence},null,2));
  console.log('G1 timing ('+route+')',summary);
}
async function verifySpatialInterruption(browser){
  const {page}=await newInstrumentedPage(browser);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=3d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  const box=await canvas.boundingBox();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===true);
  await page.mouse.move(box.x+box.width*.28,box.y+box.height*.52);
  await page.mouse.wheel(0,120);
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
  const reversed=await page.evaluate(()=>window.__spatialDebug.snapshot());
  await page.mouse.wheel(0,-120);
  await page.waitForFunction(previousZoom=>window.__spatialDebug?.snapshot()?.zoom>previousZoom,reversed.zoom);
  console.log('PASS 3D wheel takes over an active entry animation and accepts reverse input');
  await page.context().close();
}
async function verifySpatialNavigation(browser,hasTouch=false,mobile=false){
  const {page}=await newInstrumentedPage(browser,hasTouch,mobile);
  await page.goto(baseUrl+'/?pack=history-seed&renderer=3d');
  await page.getByRole('textbox',{name:'搜索知识对象'}).fill('摆钟与精密计时');
  await page.getByRole('button',{name:'摆钟与精密计时',exact:true}).click();
  await page.getByRole('button',{name:'进入专题：摆研究、钟表制造与航海计时',exact:true}).click();
  await page.getByRole('heading',{name:'摆钟与制造实践',exact:true}).waitFor();
  await page.getByRole('heading',{name:'作坊协作与技术传播',exact:true}).waitFor();
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  const box=await canvas.boundingBox();
  const wheel=async(delta)=>{await page.mouse.move(box.x+box.width*.32,box.y+box.height*.52);await page.mouse.wheel(0,delta);};
  const activate=async locator=>hasTouch?locator.tap():locator.click();
  const readingPath=page.getByText('专题阅读路径',{exact:true});
  await activate(readingPath);
  await activate(page.getByRole('button',{name:'航海应用与使用限制',exact:true}));
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).waitFor();
  await activate(readingPath);
  if(!mobile)await startSpatialTiming(page);
  if(hasTouch)await pinch(page,canvas,mobile?10:20,mobile?90:180,mobile);
  else await wheel(-500);
  await page.getByRole('link',{name:/乌得勒支/}).first().waitFor({timeout:8000});
  await page.evaluate(()=>window.g1SpatialTiming?.mark('evidenceVisible'));
  await page.getByRole('button',{name:'航海计时与船体摇摆',exact:true}).click();
  await page.evaluate(()=>window.g1SpatialTiming?.mark('focusClicked'));
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.selectedId==='sea-trial');
  await page.evaluate(()=>window.g1SpatialTiming?.mark('exitInput'));
  if(hasTouch)await pinch(page,canvas,mobile?90:180,mobile?10:20,mobile);
  else {
    // A single wheel event is clamped. Scroll across the exit threshold from the focused activity.
    await wheel(320);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.zoom<1.9);
    await wheel(320);
  }

  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.navigation?.lastMacroTarget==='navigation',null,{timeout:8000});
  await page.evaluate(()=>window.g1SpatialTiming?.mark('macroTargetSelected'));
  if(!mobile)await saveSpatialTiming(page,hasTouch);
  console.log(mobile?'PASS 390 x 844 mobile viewport, evidence and 3D pinch remap':hasTouch?'PASS 3D simulated pinch, source, focus and macro remap':'PASS 3D wheel, source, focus and macro remap');
  assert.equal(await page.locator('.spatial-warnings').count(),0);
  await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
  const remapped=await page.evaluate(()=>window.__spatialDebug.snapshot());
  assert.equal(remapped.navigation.entry,'pendulum');
  assert.ok(remapped.navigation.breadcrumbs.includes('sea-trial'));
  await page.getByLabel('访问路径').filter({hasText:'航海计时与船体摇摆'}).waitFor();
  await screenshot(page,mobile?'g1-remap-3d-mobile':hasTouch?'g1-remap-3d-touch':'g1-remap-3d');
  await page.getByRole('button',{name:'关闭编辑面板',exact:true}).click();
  await page.getByRole('button',{name:'返回入口',exact:true}).click();
  await page.waitForFunction(()=>{
    const state=window.__spatialDebug?.snapshot();
    return state?.navigation.lastMacroTarget==='pendulum'&&state.animating===false;
  });
  const returned=await page.evaluate(()=>window.__spatialDebug.snapshot());
  assert.notDeepEqual(returned.camera.target,remapped.camera.target);
  console.log('PASS 3D explicit return restores the original pendulum anchor');
  await page.context().close();
}

(async()=>{
  const browser = await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    await verifyCreation(browser);
    await verifyUserRecordExtension(browser);
    await verifyContextCommandParity(browser);
    await verifyArchiveVersions(browser);
    await verifyArchiveOrganization(browser);
    await verifyAtlasNavigation(browser);
    await verifyAtlasNavigation(browser,true);
    await verifySpatialInterruption(browser);
    await verifySpatialNavigation(browser);
    await verifySpatialNavigation(browser,true);
    if(!process.argv.includes('--desktop-only'))await verifySpatialNavigation(browser,true,true);
    await verifySharedRecordNavigation(browser);
    await verifySharedRecordNavigation(browser,'3d');
    await verifyTelescopeRegression(browser);
    await verifyTychoBibliography(browser);
  }finally{
    await browser.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
