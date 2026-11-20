'use strict';

const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const url=new URL('?renderer=2d',process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/').href;
const legacy=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const archived=Buffer.from([0,255,195,169,13,10]);
const versioned={...structuredClone(legacy),formatVersion:'0.5.2',views:[],
  custom:{order:[2,1,null],opaque:{value:false}},
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'original.zip',size:archived.length,
    base64:archived.toString('base64'),sha256:createHash('sha256').update(archived).digest('hex')}}};
versioned.schema.opaquePolicy={metadata:{value:'保留'}};
versioned.schema.recordTypes[0].fields[0].label='姓名';
// V2 已知引文资源：来源不可变文本版本与引文，浏览器往返必须逐值保留。
versioned.sourceVersions=[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'甲乙来信'}]}];
versioned.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},originalLocator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2}},status:'unverified'}];
versioned.records[0].opaqueRecord={annotation:'原记录扩展'};

async function main(){
  const {decodePackArchiveV2,importPackArchive}=await import('../../dist/package-io/src/index.js');
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    async function open(){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
      await page.goto(url);
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).waitFor();
      return page;
    }
    function importFile(page,name,contents){
      return page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
        name,mimeType:name.endsWith('.ZIP')?'application/zip':'application/json',buffer:Buffer.from(contents),
      });
    }
    async function exportFile(page){
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      return fs.readFileSync(await (await download).path());
    }
    const page=await open();
    const failures=[];
    page.on('pageerror',error=>failures.push(String(error)));
    await importFile(page,'exchange.json',JSON.stringify(versioned));
    await page.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
    assert.deepEqual((await decodePackArchiveV2(await exportFile(page))).raw,versioned);
    await page.getByRole('button',{name:'记录',exact:true}).click();
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill('甲');
    await page.getByRole('button',{name:'甲',exact:true}).click();
    await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
    // 必填字段的标签文本为「姓名 *」，按非精确匹配定位字段输入框。
    await page.getByLabel(/姓名/).fill('甲校订');
    await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await page.reload();
    const exported=await exportFile(page);
    const expected=structuredClone(versioned);
    expected.records[0].fields.name='甲校订';
    expected.records[0].revision=1;
    assert.deepEqual((await decodePackArchiveV2(exported)).raw,expected);
    assert.throws(()=>importPackArchive(exported),/invalid archive|unsupported/);

    const bad=structuredClone(versioned);
    bad.exchange.origin.sha256='0'.repeat(64);
    await importFile(page,'invalid.json',JSON.stringify(bad));
    await page.getByRole('status').filter({hasText:'resource checksum mismatch'}).waitFor();
    assert.deepEqual((await decodePackArchiveV2(await exportFile(page))).raw,expected);

    const fresh=await open();
    await importFile(fresh,'transport.ZIP',exported);
    await fresh.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
    assert.deepEqual((await decodePackArchiveV2(await exportFile(fresh))).raw,expected);
    await importFile(fresh,'legacy.json',JSON.stringify(legacy));
    await fresh.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
    assert.equal(importPackArchive(await exportFile(fresh)).id,legacy.id);
    assert.deepEqual(failures,[]);
    console.log('PASS browser lossless workspace and ZIP, edit and reload, original bytes, atomic checksum failure and V1 regression');
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
