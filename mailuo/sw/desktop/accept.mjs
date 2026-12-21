// Drive the actual packaged executable. No dev server, deep links or API edits.
import {strict as assert} from 'node:assert';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {_electron} from 'playwright-core';

const [exe,dir,phase='create']=process.argv.slice(2);
if(!exe||!dir||!['create','reopen'].includes(phase))throw Error('Usage: node desktop/accept.mjs <executable> <test directory> [create|reopen]');
const base=resolve(dir),profile=join(base,'profile'),root=join(base,'本机项目');
const record=join(base,'acceptance.json');
const name='海上观测 · '+(phase==='create'?randomUUID().slice(0,8):JSON.parse(await readFile(record,'utf8')).suffix);
const env={...process.env,MAILUO_SERVICE_ROOT:root,MAILUO_SERVICE_PORT:'0'};
const args=['--user-data-dir='+profile];
if(process.platform==='linux')args.push('--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader');
await mkdir(base,{recursive:true});
const executablePath=resolve(exe);
console.log("Launching",phase);
const app=await _electron.launch({executablePath,env,args,chromiumSandbox:process.platform==='win32',timeout:45000});
const errors=[];
const watchdog=setTimeout(()=>{
  console.error('Desktop acceptance exceeded two minutes',phase,errors);
  app.process().kill('SIGKILL');
  process.exit(1);
},120000);
watchdog.unref();
let page;
try{
  page=await app.firstWindow({timeout:30000});
  page.setDefaultTimeout(20000);
  page.on('pageerror',error=>errors.push(error.message));
  const button=label=>page.getByRole('button',{name:label,exact:true});
  const photo=async label=>{
    await page.screenshot({path:join(base,phase+'-'+label+'.png')});
    console.log('OK',label);
  };
  const home=async()=>{
    await button('返回工作区首页').click();
    const prompt=page.getByRole('dialog',{name:'未保存的修改'});
    await prompt.or(button('新建项目')).first().waitFor();
    if(await prompt.isVisible())await prompt.getByRole('button',{name:'返回首页',exact:true}).click();
    await button('新建项目').waitFor();
  };
  await button('新建项目').waitFor();
  assert.equal(await page.evaluate(()=>typeof window.require),'undefined');
  const port=new URL(page.url()).origin;
  assert.equal((await fetch(port+'/api/sessions')).status,401);
  await photo('首页');
  if(phase==='create'){
    const other=spawn(executablePath,args,{env,stdio:'ignore'});
    const startupTimeout=setTimeout(()=>other.kill(),15000);
    try{assert.equal((await once(other,'exit'))[0],0);}finally{clearTimeout(startupTimeout);}
    assert.equal(app.windows().length,1);
    const picker=page.getByRole('combobox',{name:'打开示例副本'});
    const samples=JSON.parse(await readFile(join(import.meta.dirname,'samples.json'),'utf8'));
    assert.equal(await picker.locator('option').count(),samples.length+1);
    for(const [i,path] of samples.entries()){
      await picker.selectOption(String(i));
      await button('进入编辑').waitFor();
      await page.locator('.spatial-canvas-host canvas').first().waitFor();
      const id=new URL(page.url()).searchParams.get('project-session');
      assert.ok(id);
      const stored=await readFile(join(root,id,'source.mlproj'));
      assert.deepEqual(stored,await readFile(join(import.meta.dirname,'../../案例项目',path)));
      await button('项目文件').click();
      assert.equal(await button('写回原文件').and(page.locator(':enabled')).count(),0);
      await button('关闭项目文件').click();
      await photo('示例'+i);
      await home();
    }
    await button('新建项目').click();
    await button('新建节点').click();
    await page.getByLabel('名称',{exact:true}).fill(name);
    await button('创建节点').click();
    await page.getByRole('main').getByText(name,{exact:true}).first().waitFor();
    await button('关闭编辑面板').click();
    await button('项目文件').click();
    await button('版本快照').click();
    await page.getByLabel('快照名称').fill('装机复核');
    await button('保存命名快照').click();
    await page.getByRole('button',{name:/^预览快照 装机复核 · 修订 /}).waitFor();
    await photo('保存快照');
    await button('关闭版本快照').click();
    await writeFile(record,JSON.stringify({suffix:name.slice(-8),id:new URL(page.url()).searchParams.get('project-session')}),{flag:'wx'});
    await home();
  }else{
    await page.getByRole('link',{name:'打开项目'+name,exact:true}).click();
    await page.getByRole('main').getByText(name,{exact:true}).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get('project-session'),JSON.parse(await readFile(record,'utf8')).id);
    assert.ok(await button('撤销').isEnabled());
    await button('项目文件').click();
    await button('版本快照').click();
    await page.getByRole('button',{name:/^预览快照 装机复核 · 修订 /}).waitFor();
    await photo('原项目与快照');
    await button('关闭版本快照').click();
    await home();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS',phase,await app.evaluate(({app})=>app.getVersion()));
}catch(error){
  console.error(error,errors);
  if(page)await page.screenshot({path:join(base,phase+'-failure.png')}).catch(()=>{});
  await app.evaluate(({app})=>app.exit(1)).catch(()=>{});
  throw error;
}finally{
  await app.close();
  clearTimeout(watchdog);
}
