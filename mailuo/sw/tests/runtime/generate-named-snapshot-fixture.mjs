// Generate a synthetic named-snapshot fixture using the real browser exporter.
// Usage: MAILUO_PLAYWRIGHT_MODULE=... node tests/runtime/generate-named-snapshot-fixture.mjs NEW_FILE
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require=createRequire(import.meta.url);
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const output=process.argv[2];
if(!output)throw Error('provide a new output path');
const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const source=Buffer.from('synthetic immutable origin\n');
const sourceOrigin=process.argv.includes('--with-origin')?{kind:'archive',name:'synthetic.zip',size:source.length,
  sha256:createHash('sha256').update(source).digest('hex'),base64:source.toString('base64')}:undefined;
const input={...fixture,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,...(sourceOrigin?{origin:sourceOrigin}:{})}};
const port=process.env.MAILUO_SNAPSHOT_FIXTURE_PORT||'19792',origin='http://127.0.0.1:'+port;
const server=spawn(process.execPath,[join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],
  {cwd:join(root,'apps/web-react'),stdio:'ignore',windowsHide:true});
let browser;
try{
  let ready=false;
  for(let i=0;i<100;i++){
    if(server.exitCode!==null)throw Error('Vite exited before the fixture was generated');
    if(await fetch(origin).then(r=>r.ok).catch(()=>false)){ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  if(!ready)throw Error('Vite did not start');
  browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const page=await browser.newPage();
  await page.route('**/__snapshot-fixture__',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html>'}));
  await page.goto(origin+'/__snapshot-fixture__');
  const result=await page.evaluate(async raw=>{
    const work=await import('/src/workspace.ts'),snap=await import('/src/local-snapshots.ts');
    const ws=await work.parseWorkspace(JSON.stringify(raw));
    const record=ws.editor.snapshot.records.get('person:a');
    ws.editor.transact([{type:'record.upsert',value:{...record,fields:{...record.fields,name:'第一次'}}}]);
    ws.viewEditor.transact([{type:'position.set',id:'person:a',x:21,y:34}]);
    const named=await snap.createLocalSnapshot(ws,'合成命名快照');
    const text=await snap.exportLocalSnapshot(named.id,'json');
    await snap.importLocalSnapshot(text);
    const edited=JSON.parse(text);edited.records[0].fields.name='CLI 修改';
    let error='';try{await snap.importLocalSnapshot(JSON.stringify(edited));}catch(cause){error=cause.message;}
    if(!error.includes('local snapshot checksum mismatch'))throw Error(`browser did not reject modified snapshot: ${error}`);
    return {text,error};
  },input);
  await writeFile(resolve(output),result.text,{flag:'wx'});
  console.log('PASS browser snapshot exported and imported: '+resolve(output));
  console.log('PASS browser rejects a modified snapshot: '+result.error);
}finally{
  await browser?.close();
  if(server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
}
