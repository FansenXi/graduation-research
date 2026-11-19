'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync,spawn}=require('node:child_process');
const {once}=require('node:events');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const port=process.env.MAILUO_SHARED_TEST_PORT||'6599';
const origin='http://127.0.0.1:'+port;
const endpoint=origin+'/__mailuo/workspace-store';
const root=path.resolve(__dirname,'../..');
const tool=path.join(root,'tools/workspace-edit.mjs');
const relation={id:'comm:letter',typeId:'letter',schemaVersion:1,
  roles:{sender:['a'],recipient:['b']},fields:{note:'初始说明'},revision:1,
};
const workspace={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:shared-test',
  schema:{
    recordTypes:[{id:'person',version:1,fields:[{id:'title',dataType:'string'}]}],
    relationTypes:[{id:'letter',version:1,roles:{sender:{min:1,max:1},recipient:{min:1,max:1}},fields:[{id:'note',dataType:'text',label:'说明'}]}],
  },
  records:['a','b','c'].map((id,index)=>({id,typeId:'person',schemaVersion:1,fields:{title:['甲','乙','丙'][index]}})),
  relations:[relation],sources:[],views:[],
};

async function ready(child){
  for(let tries=0;tries<80;tries++){
    if(child.exitCode!==null)throw Error('Vite exited before the shared workspace was available');
    const state=await fetch(endpoint).then(r=>r.json()).catch(()=>null);
    if(state?.workspace?.id===workspace.id&&state.revision===0)return;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('No shared workspace response at '+endpoint);
}

async function run(){
  const parent=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-shared-browser-'));
  const directory=path.join(parent,'store'),input=path.join(parent,'workspace.json'),ops=path.join(parent,'operations.json');
  let server,browser;
  const store=(action,...args)=>JSON.parse(execFileSync(process.execPath,[tool,'store',action,'--store',directory,...args]));
  async function applyExternal(revision,patch){
    const original=store('show').workspace.relations[0];
    await fs.writeFile(ops,JSON.stringify([{type:'relation.upsert',expectedRevision:original.revision,value:{...original,...patch}}]));
    return store('apply','--expect-revision',String(revision),'--request-id','cli-'+revision,'--operations',ops);
  }
  try{
    await fs.writeFile(input,JSON.stringify(workspace));
    store('init','--workspace',input);
    server=spawn(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',port,'--strictPort'],{
      cwd:path.join(root,'apps/web-react'),env:{...process.env,MAILUO_SHARED_WORKSPACE:directory},stdio:'inherit',windowsHide:true,
    });
    await ready(server);
    const forbidden=await fetch(endpoint,{method:'POST',headers:{Origin:'http://unrelated.test','Content-Type':'application/json'},body:'{}'});
    assert.equal(forbidden.status,403);
    assert.equal(store('show').revision,0);
    browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
      ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(origin+'/?shared-workspace=1&renderer=3d');
    await page.getByLabel('共享工作区版本').filter({hasText:'版本 0'}).waitFor();
    await page.locator('.spatial-workspace canvas').first().waitFor();
    await page.getByRole('button',{name:'关系',exact:true}).click();
    await page.getByLabel('现有关系',{exact:true}).selectOption(relation.id);
    const note=page.locator('#field-note');
    await note.fill('研究者补充说明');
    assert.equal((await applyExternal(0,{roles:{sender:['a'],recipient:['c']}})).revision,1);
    await page.getByRole('button',{name:'保存关系',exact:true}).click();
    const review=page.getByRole('region',{name:'对照关系修改'});
    await review.getByRole('heading',{name:'对照第 1 版'}).waitFor();
    const participants=review.getByRole('group',{name:'角色 · recipient'});
    assert.deepEqual(await participants.locator('dd').allTextContents(),['b','c','b']);
    assert.equal(await note.inputValue(),'研究者补充说明');
    assert.equal(store('show').workspace.relations[0].fields.note,'初始说明');
    const reapply=page.getByRole('button',{name:'重新应用并提交',exact:true});
    await reapply.click();
    await page.getByLabel('共享工作区版本').filter({hasText:'版本 2'}).waitFor();
    let saved=store('show').workspace.relations[0];
    assert.deepEqual(saved.roles.recipient,['c']);
    assert.equal(saved.fields.note,'研究者补充说明');

    await note.fill('未保存的说明');
    assert.equal((await applyExternal(2,{fields:{note:'命令行的说明'}})).revision,3);
    await page.getByRole('button',{name:'保存关系',exact:true}).click();
    await review.getByRole('heading',{name:'对照第 3 版'}).waitFor();
    const noteReview=review.getByRole('group',{name:'字段 · note'});
    assert.deepEqual(await noteReview.locator('dd').allTextContents(),['研究者补充说明','命令行的说明','未保存的说明']);
    assert.equal(await reapply.isDisabled(),true);
    if(process.env.MAILUO_BROWSER_EVIDENCE){
      await fs.mkdir(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'shared-relation-conflict.png')});
    }
    await noteReview.getByLabel('采用内容').selectOption('draft');
    const route='**/__mailuo/workspace-store';
    await page.route(route,r=>r.request().method()==='POST'?r.abort():r.continue());
    await reapply.click();
    await page.getByRole('status').filter({hasText:'关系未提交'}).waitFor();
    assert.equal(await note.inputValue(),'未保存的说明');
    assert.equal(store('show').revision,3);
    await page.unroute(route);
    await reapply.click();
    await page.getByLabel('共享工作区版本').filter({hasText:'版本 4'}).waitFor();
    saved=store('show').workspace.relations[0];
    assert.deepEqual(saved.roles.recipient,['c']);
    assert.equal(saved.fields.note,'未保存的说明');
    await page.reload();
    await page.getByRole('button',{name:'关系',exact:true}).click();
    await page.getByLabel('现有关系',{exact:true}).selectOption(relation.id);
    assert.equal(await note.inputValue(),'未保存的说明');

    await page.getByRole('button',{name:'版本快照',exact:true}).click();
    const checkpoints=page.getByRole('region',{name:'版本快照'});
    await checkpoints.getByLabel('快照名称').fill('第一次校订');
    await checkpoints.getByRole('button',{name:'保存命名快照',exact:true}).click();
    await page.getByLabel('共享工作区版本').filter({hasText:'版本 5'}).waitFor();
    assert.deepEqual(store('show').checkpoints,[{name:'第一次校订',revision:4}]);
    assert.equal((await applyExternal(5,{fields:{note:'后来的 CLI 校订'}})).revision,6);
    await checkpoints.getByRole('button',{name:/预览恢复 第一次校订/}).click();
    await checkpoints.getByText('恢复后创建新版本。第 6 版保留。',{exact:true}).waitFor();
    await checkpoints.getByText('将恢复 关系',{exact:true}).waitFor();
    assert.equal(store('show').workspace.relations[0].fields.note,'后来的 CLI 校订');
    await checkpoints.getByRole('button',{name:'恢复此快照',exact:true}).click();
    await page.getByLabel('共享工作区版本').filter({hasText:'版本 7'}).waitFor();
    assert.deepEqual(store('show').workspace.relations[0],saved);
    assert.ok((await fs.readdir(directory)).includes('0000000000000006.json'));
    assert.equal(await fs.readFile(input,'utf8'),JSON.stringify(workspace));
    console.log('PASS browser/CLI conflict review, draft retention, shared reopen and named restore');
  }finally{
    await browser?.close();
    if(server&&server.exitCode===null){const exit=once(server,'exit');server.kill();await exit;}
    for(const name of await fs.readdir(directory).catch(error=>{if(error.code!=='ENOENT')throw error;return [];}))await fs.unlink(path.join(directory,name));
    await fs.rmdir(directory).catch(error=>{if(error.code!=='ENOENT')throw error;});
    for(const name of await fs.readdir(parent))await fs.unlink(path.join(parent,name));
    await fs.rmdir(parent);
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
