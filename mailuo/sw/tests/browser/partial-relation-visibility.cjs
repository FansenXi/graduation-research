'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),source=process.env.MAILUO_PARTIAL_FIXTURE,evidence=process.env.MAILUO_BROWSER_EVIDENCE;
if(!source)throw Error('Set MAILUO_PARTIAL_FIXTURE to the isolated blind-editor project');
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const codec=await import(pathToFileURL(root+'/dist/project-files/src/index.js').href);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-partial-')),authority=new LocalProjectAuthority(dir),bytes=await fs.readFile(source),project=await codec.decodeProject(bytes);
  const sessions={real:await authority.open(bytes)};
  for(const variant of ['zero','one','same-display','same-record-different-displays']){
    const ws=structuredClone(project.workspace),view=ws.views[0],display=view.authoredDisplay.relationDisplays.find(d=>d.id==='relation-display:overview:errata-1686');
    const letter=display.branches.find(b=>b.role==='letter');
    if(variant==='zero')display.branches=[];
    if(variant==='one')display.branches=[letter];
    if(variant.startsWith('same-')){
      const relation=ws.relations.find(r=>r.id===display.relationId);relation.roles.writer=[letter.participantId];
      const writer={...display.branches.find(b=>b.role==='writer'),participantId:letter.participantId,nodeDisplayId:letter.nodeDisplayId};
      if(variant==='same-record-different-displays'){
        const node=view.authoredDisplay.nodeDisplays.find(n=>n.id===letter.nodeDisplayId);
        view.authoredDisplay.nodeDisplays.push({...node,id:'display:test:second-letter',position:{x:-250,y:-150},fixed:true});writer.nodeDisplayId='display:test:second-letter';
      }
      display.branches=[letter,writer];
    }
    sessions[variant]=await authority.open(await codec.encodeProject(await codec.replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(ws)))));
  }
  const server=await createProjectServer({root:dir,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{if(evidence)await fs.mkdir(evidence,{recursive:true});
    for(const [width,height] of [[1440,900],[1024,768]]){
      const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage();page.setDefaultTimeout(15000);
      try{for(const [variant,session] of Object.entries(sessions)){
        await page.goto(`http://127.0.0.1:${server.address().port}/?project-session=${session.sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();await page.waitForTimeout(700);
        await page.getByText('查找可见关系',{exact:true}).click();await page.getByRole('searchbox',{name:'按名称查找可见关系'}).fill('勘误');
        const list=page.getByRole('list',{name:'可见关系与分支'}),items=list.getByRole('button');await list.waitFor();
        const labels=await items.allTextContents();
        if(['zero','one','same-display'].includes(variant)){assert.equal(labels.length,1,variant);assert.match(labels[0],/无可见分支/);}
        else{assert.equal(labels.length,variant==='real'?4:2,variant);assert.ok(labels.every(label=>label.includes('部分关系')));assert.ok(labels.every(label=>!label.includes('无可见分支')));}
        if(evidence)await page.screenshot({path:path.join(evidence,`${variant}-${width}.png`)});
        console.log('PASS',width,variant,JSON.stringify(labels));
      }}finally{await context.close()}
    }
    console.log('Isolated service directory',dir);
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1});
