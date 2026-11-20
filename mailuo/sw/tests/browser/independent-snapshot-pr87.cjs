'use strict';

// Generate the input through the actual snapshot menu, then independently
// exercise the candidate CLI against those exact exported bytes.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const source=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const candidate=process.env.MAILUO_CANDIDATE_SW;
if(!candidate)throw Error('MAILUO_CANDIDATE_SW must name the isolated candidate sw directory');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:19271/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE||path.join(__dirname,'../../../docs/acceptance/independent-snapshot-pr87');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const originalBytes=Buffer.from('独立合成原件：不得改变\n','utf8');
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const cli=(script,...args)=>{
  const child=spawnSync(process.execPath,[path.join(candidate,'tools',script),...args],{cwd:candidate,encoding:'utf8',maxBuffer:16*1024*1024});
  let parsed;try{parsed=JSON.parse((child.status===0?child.stdout:child.stderr).trim());}
  catch{throw Error(`CLI returned ${child.status}: ${child.stdout} ${child.stderr}`);}
  return {status:child.status,...parsed};
};

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  fs.mkdirSync(evidence,{recursive:true});
  const browser=await chromium.launch({headless:true,
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const outcomes=[];
  try{
    const candidateCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:candidate,encoding:'utf8'}).trim();
    for(const withOrigin of [false,true]){
      const label=withOrigin?'origin':'plain';
      const raw=structuredClone(source);
      raw.id=`fixture:independent-snapshot-${label}`;
      raw.formatVersion='0.5.2';
      raw.schema.recordTypes[0].fields[0].label='名称';
      raw.exchange={format:'mailuo-exchange',version:1,...(withOrigin?{origin:{kind:'archive',name:'qa-origin.bin',
        size:originalBytes.length,sha256:digest(originalBytes),base64:originalBytes.toString('base64')}}:{})};
      const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
      const page=await context.newPage();page.setDefaultTimeout(7000);
      try{
        await page.goto(new URL('?renderer=2d',base).href);
        await page.locator('input[accept=".json,.zip"]').setInputFiles({name:`qa-${label}.json`,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))});
        await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
        await page.getByRole('textbox',{name:'搜索知识对象'}).fill('甲');
        await button(page,'甲').click();
        await button(page,'编辑记录').click();
        await page.getByRole('complementary',{name:'研究编辑器'}).getByLabel('名称').fill('甲 · 独立核验');
        await button(page,'更新当前记录').click();
        await page.getByRole('status').filter({hasText:'已更新'}).waitFor();
        await button(page,'关闭编辑面板').click();
        await button(page,'版本快照').click();
        const menu=page.getByRole('region',{name:'版本快照'});
        const name=`独立快照-${label}`;
        await menu.getByLabel('快照名称').fill(name);
        await menu.getByRole('button',{name:'保存命名快照'}).click();
        await menu.getByText(`已保存「${name}」`).waitFor();
        await page.screenshot({path:path.join(evidence,`${label}-snapshot-menu.png`)});
        const pending=page.waitForEvent('download');
        await menu.getByRole('button',{name:`导出快照 ${name}`}).click();
        const zip=fs.readFileSync(await (await pending).path());
        const files=decodeZip(zip);
        assert.ok(files['workspace.json'],'the browser must export a V2 snapshot archive');
        const text=files['workspace.json'],snapshot=JSON.parse(text);
        assert.equal(snapshot.mailuoLocalSnapshot.format,'mailuo-local-snapshot-session');
        assert.equal(snapshot.records.find(item=>item.id==='person:a').fields.name,'甲 · 独立核验');
        assert.equal(snapshot.records.find(item=>item.id==='person:a').revision,1);
        assert.deepEqual(snapshot.relations,raw.relations);assert.deepEqual(snapshot.sources,raw.sources);
        assert.deepEqual(snapshot.exchange,raw.exchange);
        const zipPath=path.join(evidence,`${label}-browser.zip`),input=path.join(evidence,`${label}-browser.json`);
        fs.writeFileSync(zipPath,zip,{flag:'wx'});fs.writeFileSync(input,text,{flag:'wx'});
        const inputHash=digest(fs.readFileSync(input)),zipHash=digest(fs.readFileSync(zipPath));
        // Check the browser can import the unmodified exported archive.
        await menu.getByLabel('选择快照文件').setInputFiles({name:`${label}.zip`,mimeType:'application/zip',buffer:zip});
        await menu.getByText(`已导入「${name}」`).waitFor();
        const corrupt=structuredClone(snapshot);corrupt.records[0].fields.name='损坏的快照';
        await menu.getByLabel('选择快照文件').setInputFiles({name:'corrupt.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(corrupt))});
        await menu.getByRole('alert').filter({hasText:/checksum mismatch/}).waitFor();
        await page.screenshot({path:path.join(evidence,`${label}-checksum-rejected.png`)});

        const ops=path.join(evidence,`${label}-operations.json`),same=path.join(evidence,`${label}-same.json`);
        fs.writeFileSync(ops,JSON.stringify([{type:'record.upsert',expectedRevision:1,value:{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'不应写入'}}}]),{flag:'wx'});
        fs.writeFileSync(same,JSON.stringify([{type:'view.edit',viewId:'view:layers',operations:[{type:'position.set',id:'person:a',x:7,y:8}]}]),{flag:'wx'});
        const preview=cli('workspace-edit.mjs','preview','--workspace',input,'--operations',ops);
        assert.equal(preview.status,0,JSON.stringify(preview));assert.equal(preview.changes[0].kind,'record');
        const samePreview=cli('workspace-edit.mjs','preview','--workspace',input,'--operations',same);
        assert.equal(samePreview.status,0,JSON.stringify(samePreview));assert.deepEqual(samePreview.changes,[]);
        const checks=[
          ['apply','workspace-edit.mjs',['apply','--workspace',input,'--operations',ops,'--output']],
          ['same-apply','workspace-edit.mjs',['apply','--workspace',input,'--operations',same,'--output']],
          ['workspace-convert','workspace-pack.mjs',['convert','--input',input,'--to','workspace','--output']],
          ['archive-convert','workspace-pack.mjs',['convert','--input',input,'--to','archive','--output']],
          ['pack-convert','workspace-pack.mjs',['convert','--input',zipPath,'--to','pack','--output']],
          ['store-init','workspace-edit.mjs',['store','init','--workspace',input,'--store']],
        ];
        const results=[];
        for(const [check,script,args] of checks){
          const output=path.join(evidence,`${label}-${check}-forbidden`);
          assert.equal(fs.existsSync(output),false,'each run needs a new evidence directory');
          const result=cli(script,...args,output);
          results.push({check,...result,outputExists:fs.existsSync(output)});
          assert.equal(result.status,1,JSON.stringify(result));
          assert.match(result.error,/named snapshot.*browser/i);
          assert.equal(fs.existsSync(output),false,`${check} must not create output`);
        }
        const store=path.join(evidence,`${label}-existing-store`);fs.mkdirSync(store);
        fs.writeFileSync(path.join(store,'0000000000000000.json'),JSON.stringify({format:'mailuo-local-store',version:1,revision:0,workspace:snapshot}));
        assert.equal(cli('workspace-edit.mjs','store','show','--store',store).status,0);
        assert.equal(cli('workspace-edit.mjs','store','preview','--store',store,'--expect-revision','0','--operations',ops).status,0);
        for(const [action,args] of [['apply',['--operations',ops]],['checkpoint',['--name','checkpoint']]]){
          const result=cli('workspace-edit.mjs','store',action,'--store',store,'--expect-revision','0','--request-id','qa',...args);
          results.push({check:`store-${action}`,...result});
          assert.equal(result.status,1);assert.match(result.error,/named snapshot.*browser/i);
          assert.equal(fs.existsSync(path.join(store,'0000000000000001.json')),false);
        }
        // Legacy stores can contain either a protected current generation or a
        // protected checkpoint target. Both must block publishing a restore.
        const ordinary=structuredClone(snapshot);delete ordinary.mailuoLocalSnapshot;
        for(const protectedSide of ['current','target']){
          const mixed=path.join(evidence,`${label}-mixed-${protectedSide}`);fs.mkdirSync(mixed);
          const gen0=path.join(mixed,'0000000000000000.json'),gen1=path.join(mixed,'0000000000000001.json');
          const bytes0=Buffer.from(JSON.stringify({format:'mailuo-local-store',version:1,revision:0,
            workspace:protectedSide==='target'?snapshot:ordinary}));
          const bytes1=Buffer.from(JSON.stringify({format:'mailuo-local-store',version:1,revision:1,
            workspace:protectedSide==='current'?snapshot:ordinary,checkpoints:[{name:'previous',revision:0}]}));
          fs.writeFileSync(gen0,bytes0);fs.writeFileSync(gen1,bytes1);
          const readonly=cli('workspace-edit.mjs','store','preview-restore','--store',mixed,'--expect-revision','1','--name','previous');
          assert.equal(readonly.status,0,JSON.stringify(readonly));
          const restore=cli('workspace-edit.mjs','store','restore','--store',mixed,'--expect-revision','1','--request-id',`qa-${protectedSide}`,'--name','previous');
          results.push({check:`restore-protected-${protectedSide}`,...restore});
          assert.equal(restore.status,1,JSON.stringify(restore));assert.match(restore.error,/named snapshot.*browser/i);
          assert.equal(fs.existsSync(path.join(mixed,'0000000000000002.json')),false);
          assert.deepEqual(fs.readFileSync(gen0),bytes0);assert.deepEqual(fs.readFileSync(gen1),bytes1);
        }
        const restored=path.join(evidence,`${label}-restored-original`);
        const recover=cli('workspace-pack.mjs','restore-original','--input',input,'--output',restored);
        assert.equal(recover.status,0,JSON.stringify(recover));
        assert.deepEqual(fs.readFileSync(restored),withOrigin?originalBytes:Buffer.from(text));
        assert.equal(digest(fs.readFileSync(input)),inputHash);assert.equal(digest(fs.readFileSync(zipPath)),zipHash);
        outcomes.push({label,inputHash,zipHash,origin:withOrigin,preview:'allowed',results,restoreOriginal:'exact bytes',browserImport:'accepted',browserTamper:'rejected'});
        console.log(`PASS ${label} browser snapshot, CLI write guards, read-only preview, origin and input bytes`);
      }finally{await context.close();}
    }
    fs.writeFileSync(path.join(evidence,'results.json'),JSON.stringify({candidateCommit,browser:browser.version(),node:process.version,outcomes},null,2));
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
