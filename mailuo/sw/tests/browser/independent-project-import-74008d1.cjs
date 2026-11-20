'use strict';

// Exercise actual App import/edit/export paths using isolated local fixtures.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const target=process.env.MAILUO_TARGET_SW, base=process.env.MAILUO_BASE_URL, out=process.env.MAILUO_BROWSER_EVIDENCE;
if(!target||!base||!out)throw Error('Set MAILUO_TARGET_SW, MAILUO_BASE_URL and MAILUO_BROWSER_EVIDENCE');
const hash=value=>createHash('sha256').update(value).digest('hex');
const clone=value=>structuredClone(value);
const results=[];

async function run(){
  fs.mkdirSync(path.join(out,'fixtures'),{recursive:true});
  const codec=await import(pathToFileURL(path.join(target,'dist/package-io/src/index.js')).href);
  const legacy=JSON.parse(fs.readFileSync(path.join(target,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
  const legacyZip=Buffer.from(codec.exportPackArchive(legacy));
  const origin=Buffer.from([0,255,195,169,13,10]);
  const v2={...clone(legacy),formatVersion:'0.5.2',custom:{opaque:{value:false},order:[2,1,null]},
    exchange:{format:'mailuo-exchange',version:1,origin:{kind:'archive',name:'原始材料.zip',size:origin.length,base64:origin.toString('base64'),sha256:hash(origin)}}};
  v2.schema.opaquePolicy={metadata:{value:'保留'}};
  v2.records[0].opaqueRecord={annotation:'原记录扩展'};
  v2.sourceVersions=[{sourceId:'source:letter',versionId:'v1',label:'誊本',pages:[{pageId:'p4',text:'甲乙来信'}]}];
  v2.citations=[{id:'citation:1',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p4',range:{start:0,end:2},excerpt:'甲乙'},status:'unverified'}];
  const v2Zip=Buffer.from(await codec.encodePackArchiveV2(v2));
  const cases=[
    {id:'legacy-json',file:'legacy-051.json',bytes:Buffer.from(JSON.stringify(legacy,null,2)),version:'0.5.1'},
    {id:'legacy-zip',file:'legacy-051.zip',bytes:legacyZip,version:'0.5.1'},
    {id:'v2-json',file:'workspace-v2.json',bytes:Buffer.from(JSON.stringify(v2,null,2)),version:'0.5.2'},
    {id:'v2-zip',file:'workspace-v2.zip',bytes:v2Zip,version:'0.5.2'},
  ];
  for(const c of cases)fs.writeFileSync(path.join(out,'fixtures',c.file),c.bytes);
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const c of cases){
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true,reducedMotion:'reduce'});
      const page=await context.newPage();page.setDefaultTimeout(8000);
      const result={case:c.id,version:c.version,inputSha256:hash(c.bytes),steps:[]};
      try{
        await page.goto(new URL('?renderer=2d',base).href);
        await page.getByRole('heading',{name:'空工作区'}).waitFor();
        const start=page.url(),choice=page.waitForEvent('filechooser');
        await page.getByRole('button',{name:'导入到新工作区',exact:true}).click();
        const confirm=page.getByRole('dialog',{name:'未保存的修改'});
        if(await confirm.isVisible())await confirm.getByRole('button',{name:'保留草稿并继续'}).click();
        await(await choice).setFiles(path.join(out,'fixtures',c.file));
        await page.waitForURL(url=>url.href!==start);
        await page.getByLabel('搜索知识对象').waitFor();
        const readCache=()=>page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
          const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('mailuo-v05-workspace',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
          try{return await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}finally{db.close();}});
        const before=await readCache();
        result.url=page.url();
        result.exportDisabledBeforeEdit=await page.getByRole('button',{name:'导出 ZIP',exact:true}).isDisabled();
        await page.getByLabel('搜索知识对象').fill('甲');
        await page.getByRole('button',{name:'甲',exact:true}).click();
        await page.getByRole('button',{name:'记录',exact:true}).click();
        await page.getByRole('button',{name:'载入当前节点',exact:true}).click();
        const updated=`甲-${c.id}`;
        await page.locator('#field-name').fill(updated);
        await page.getByRole('button',{name:'更新当前记录',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
        await page.getByRole('button',{name:'关闭编辑面板'}).click();
        await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
        await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
        const after=await readCache(),expected=clone(before.session.current);
        const record=expected.records.find(item=>item.id==='person:a');record.fields.name=updated;record.revision=(record.revision||0)+1;
        expected.revision=(expected.revision||0)+1;
        assert.deepEqual(after.session.current,expected,'only the requested record may change in the cached graph');
        assert.deepEqual(after.exchangeState,before.exchangeState,'original V2 exchange evidence must be unchanged');
        result.graphAndEvidencePreserved=true;
        result.exportDisabledAfterEdit=await page.getByRole('button',{name:'导出 ZIP',exact:true}).isDisabled();
        await page.getByRole('button',{name:'项目文件',exact:true}).click();
        await page.getByRole('button',{name:'创建项目副本',exact:true}).click();
        await page.getByLabel('项目名称').fill(`导入-${c.id}`);
        await page.getByRole('button',{name:'下载新项目副本',exact:true}).click();
        const alert=page.getByRole('alert');await alert.waitFor();
        result.projectCopyError=await alert.innerText();
        await page.screenshot({path:path.join(out,`${c.id}-blocked.png`)});
        await page.reload();
        await page.getByLabel('搜索知识对象').fill(updated);
        await page.getByRole('button',{name:updated,exact:true}).waitFor();
        const reloaded=await readCache();
        assert.deepEqual(reloaded.session.current,expected,'cached edit must survive refresh');
        assert.deepEqual(reloaded.exchangeState,before.exchangeState,'source evidence must survive refresh');
        result.exportDisabledAfterReload=await page.getByRole('button',{name:'导出 ZIP',exact:true}).isDisabled();
        result.inputSha256After=hash(fs.readFileSync(path.join(out,'fixtures',c.file)));
        assert.equal(result.inputSha256After,result.inputSha256,'import must not alter the original input file');
        fs.writeFileSync(path.join(out,`${c.id}-before-cache.json`),JSON.stringify(before,null,2));
        fs.writeFileSync(path.join(out,`${c.id}-after-cache.json`),JSON.stringify(reloaded,null,2));
        result.status=result.exportDisabledAfterEdit&&/确认工作区来源及版本/.test(result.projectCopyError)?'BLOCKED':'UNEXPECTED';
      }catch(error){result.status='ERROR';result.error=String(error.stack||error);await page.screenshot({path:path.join(out,`${c.id}-error.png`)}).catch(()=>{});}
      finally{
        results.push(result);fs.writeFileSync(path.join(out,'import-results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));
        console.log(result.status,c.id,JSON.stringify(result));
        await context.close();
      }
    }
  }finally{await browser.close();}
  if(results.some(item=>item.status!=='PASS'))process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1;});
