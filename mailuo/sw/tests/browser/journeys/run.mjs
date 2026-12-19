// node tests/browser/journeys/run.mjs reading /absolute/evidence/directory 1440
import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {createProjectServer} from '../../../tools/local-project-server.mjs';
import {installInteractionTiming,interactionReport} from '../authoring/interaction-timing.mjs';

const [name,output,size='1440']=process.argv.slice(2);
const width=Number(size),height=width===1024?768:900;
if(!output||!/^\w+$/.test(name)||![1024,1440].includes(width))throw Error('Specify journey, evidence root and 1440 or 1024');
const {run}=await import('./'+name+'.mjs');
const file=path=>fileURLToPath(new URL(path,import.meta.url));
const site=process.env.MAILUO_SERVICE_SITE||file('../../../apps/web-react/dist/');
const dir=resolve(output,name+'-'+width);
await mkdir(resolve(output),{recursive:true});
await mkdir(dir);
const root=await mkdtemp(join(tmpdir(),'mailuo-user-'));
const data={name,width,height,started:new Date().toISOString(),siteHash:createHash('sha256').update(await readFile(join(site,'index.html'))).digest('hex'),
  steps:[],errors:[],outcome:'incomplete'};
const server=await createProjectServer({root,site,token:randomUUID()});
const timings=process.env.MAILUO_EVENT_TIMING==='1'?[]:null;
let browser;
try{
  await new Promise((res,rej)=>{server.on('error',rej);server.listen(0,'127.0.0.1',res);});
  browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-blink-features=FileSystemAccessLocal'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  data.browser=browser.version();
  const context=await browser.newContext({viewport:{width,height},locale:'zh-CN'});
  const page=await context.newPage();
  if(timings)await page.addInitScript(installInteractionTiming);
  page.on('pageerror',e=>data.errors.push(e.message));
  page.setDefaultTimeout(Number(process.env.MAILUO_ACTION_TIMEOUT_MS||10000));
  const button=(label,host=page)=>host.getByRole('button',{name:label,exact:true});
  const save=()=>writeFile(join(dir,'steps.json'),JSON.stringify(data,null,2));
  async function step(action,fn=async()=>{}){
    const n=data.steps.length+1;
    const entry={action,image:String(n).padStart(2,'0')+'.png',status:'running'};
    data.steps.push(entry);
    const start=Date.now();
    try{
      await fn();entry.status='ok';
    }catch(e){entry.status='failed';entry.error=e.message;throw e;}
    finally{
      entry.ms=Date.now()-start;
      await page.waitForTimeout(250);
      // A responsive journey can resize its window midway through a session.
      const viewport=page.viewportSize();
      if(viewport&&(viewport.width!==width||viewport.height!==height))entry.viewport=viewport;
      await page.screenshot({path:join(dir,entry.image),timeout:12000});
      if(timings)timings.push(await page.evaluate(()=>globalThis.__journeyTiming.drain()));
      console.log(entry.image,entry.status,action);
      if(entry.status==='failed')console.error((await page.locator('body').innerText()).slice(-2200));
      await save();
    }
  }
  async function openProject(which,{read=false}={}){
    const path=which==='demo'?file('../../../../evidence/semantic-editor/semantic-demo.mlproj'):
      which==='newton'?file('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj'):resolve(which);
    await step('打开项目 · '+path.split('/').at(-1),async()=>{
      const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('打开项目').click()]);
      await chooser.setFiles(path);
      await button('下载副本').waitFor({timeout:30000});
      await page.locator('canvas:visible').first().waitFor({timeout:30000});
      await page.waitForTimeout(1200);
    });
    // Older journeys start in the author workspace. Reach it via the same
    // visible command as an author opening a file with reading routes.
    if(!read&&await button('进入编辑').isVisible()){
      await step('进入编辑工作区',async()=>{
        await button('进入编辑').click();
        await button('预览').waitFor();
        await page.waitForTimeout(1200);
      });
    }
  }
  await step('首页',async()=>{
    await page.goto('http://127.0.0.1:'+server.address().port);
    await button('新建项目').waitFor();
  });
  await run({page,step,button,openProject,dir,width,height});
  if(data.errors.length)throw Error(data.errors.join('\n'));
  data.outcome='passed';
  await save();
}catch(e){
  data.outcome='failed';data.reason=e.message;
  await writeFile(join(dir,'steps.json'),JSON.stringify(data,null,2));throw e;
}finally{
  await browser?.close();
  if(server.listening)await new Promise(res=>server.close(res));
  await rm(root,{recursive:true,force:true});
  if(timings)await writeFile(join(dir,'event-timing.json'),JSON.stringify(interactionReport(timings),null,2));
}
