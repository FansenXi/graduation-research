'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pathToFileURL}=require('node:url'),{chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const root=process.cwd(),source=process.env.MAILUO_PARTIAL_FIXTURE,evidence=process.env.MAILUO_BROWSER_EVIDENCE;
if(!source)throw Error('Set MAILUO_PARTIAL_FIXTURE to the blind-editor project');
// Keep the original later-layer routes. Only the first eligible layer is extended.
async function fourOpticsDestinations(bytes){
  const codec=await import(pathToFileURL(root+'/dist/project-files/src/index.js').href);
  const project=await codec.decodeProject(bytes);
  const workspace=structuredClone(project.workspace),display=workspace.views[0].authoredDisplay;
  const opening='display:overview:isaac',original=display.nodeDisplays.find(node=>node.id==='display:optics:isaac');
  assert.ok(original&&display.transitions.some(route=>route.upperNodeDisplayId===opening&&route.lowerNodeDisplayId===original.id));
  const second={...structuredClone(original),id:'test:optics:second-isaac',position:{x:430,y:320}};
  display.nodeDisplays.push(second);
  for(const target of ['display:optics:oldenburg','display:optics:hooke',second.id]){
    assert.ok(display.nodeDisplays.some(node=>node.id===target&&node.layerId===original.layerId));
    display.transitions.push({id:'test:opening:'+target,upperNodeDisplayId:opening,lowerNodeDisplayId:target});
  }
  const updated=await codec.replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(workspace)));
  return codec.encodeProject(updated);
}
async function main(){
  const {LocalProjectAuthority}=await import(pathToFileURL(root+'/tools/local-project-authority.mjs').href);
  const {createProjectServer}=await import(pathToFileURL(root+'/tools/local-project-server.mjs').href);
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'mailuo-route-viewport-')),session=await new LocalProjectAuthority(directory).open(await fourOpticsDestinations(await fs.readFile(source)));
  const server=await createProjectServer({root:directory,site:path.join(root,'apps/web-react/dist'),token:crypto.randomBytes(32).toString('hex')});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader'],...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{if(evidence)await fs.mkdir(evidence,{recursive:true});
    for(const [width,height] of [[1272,587],[1272,360],[1440,900],[1024,768]]){
      const context=await browser.newContext({viewport:{width,height},locale:'zh-CN',reducedMotion:'reduce'}),page=await context.newPage();page.setDefaultTimeout(15000);
      try{
        const open=async()=>{
          await page.goto(`http://127.0.0.1:${server.address().port}/?project-session=${session.sessionId}`);await page.locator('.spatial-canvas-host canvas').waitFor();await page.getByRole('button',{name:'预览',exact:true}).click();
          await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.entityId==='r:isaac'&&n.layerId==='layer:overview'&&n.frame?.visible));
          const n=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.find(n=>n.entityId==='r:isaac'&&n.layerId==='layer:overview')),canvas=await page.locator('.spatial-canvas-host canvas').boundingBox();
          await page.mouse.click(canvas.x+n.screen.x,canvas.y+n.screen.y);
          const frame=await page.locator('.canvas-frame').boundingBox(),status=await page.locator('.status-bar-3d').boundingBox(),dialog=page.getByRole('dialog',{name:'选择目标节点'});
          for(let i=0;i<12&&!await dialog.isVisible();i++){await page.mouse.move(frame.x+frame.width*.55,status.y-6);await page.mouse.wheel(0,-150);await page.waitForTimeout(180)}
          await dialog.waitFor();assert.equal(await dialog.evaluate(el=>el===document.activeElement),true);return dialog;
        };
        const subset=async dialog=>{
          const buttons=dialog.getByRole('button',{name:/^前往 /});
          const count=await buttons.count();
          assert.equal(count,4,'only the four displays in the optics layer are available');
          const names=await buttons.allTextContents();
          const layerName='光学通信';
          assert.equal(new Set(names).size,4);
          assert.equal(names.filter(name=>name.includes('牛顿')).length,2);
          assert.ok(names.every(name=>name.startsWith('前往 '+layerName+' ·')),'all options must belong to one winning layer');
          return {buttons,count,layerName};
        };
        const clickAndCheckDisplay=async(button,layerName)=>{
          const option=await button.textContent(),prefix='前往 '+layerName+' · ';
          assert.ok(option.startsWith(prefix));
          const displayLabel=option.slice(prefix.length);
          await button.click();
          await page.waitForFunction(layer=>document.body.innerText.includes('显示所在图层：'+layer),layerName);
          const contents=page.getByRole('region',{name:'「'+layerName+'」的节点和关系',exact:true});
          if(!await contents.isVisible())await page.getByRole('button',{name:'查看「'+layerName+'」的节点和关系',exact:true}).click();
          const selected=contents.getByRole('button',{pressed:true});
          await selected.waitFor();
          assert.equal(await selected.count(),1);
          assert.equal(await selected.textContent(),displayLabel,'selected concrete display row must match the clicked option');
        };
        {
          for(let i=0;i<4;i++){
            const dialog=await open(),{buttons,count,layerName}=await subset(dialog);
            const button=buttons.nth(i);
            await button.scrollIntoViewIfNeeded();
            const geometry=await button.evaluate(el=>{const r=el.getBoundingClientRect(),hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2),d=el.closest('[role=dialog]').getBoundingClientRect(),s=document.querySelector('.status-bar-3d').getBoundingClientRect();return {hit:!!hit&&el.contains(hit),rect:{top:r.top,bottom:r.bottom},dialog:{top:d.top,bottom:d.bottom},status:s.top}});
            assert.equal(geometry.hit,true,`${width}x${height} option ${i} must receive click`);assert.ok(geometry.dialog.bottom<=geometry.status+1,'dialog must stay above status bar');
            if(evidence&&i===count-1)await page.screenshot({path:path.join(evidence,`last-${width}x${height}.png`)});
            await clickAndCheckDisplay(button,layerName);
          }
        }
        let dialog=await open();await dialog.getByRole('button',{name:'取消',exact:true}).scrollIntoViewIfNeeded();await dialog.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'CANVAS');
        dialog=await open();await page.keyboard.press('Tab');assert.match(await page.evaluate(()=>document.activeElement.textContent),/^前往 /);await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});assert.equal(await page.evaluate(()=>document.activeElement?.tagName),'CANVAS');
        if(width===1272&&height===587){
          dialog=await open();const {layerName}=await subset(dialog);
          await page.setViewportSize({width:1272,height:360});await page.waitForTimeout(250);
          const dialogBox=await dialog.boundingBox();await page.mouse.move(dialogBox.x+dialogBox.width/2,dialogBox.y+dialogBox.height/2);await page.mouse.wheel(0,450);await page.waitForTimeout(200);
          assert.ok(await dialog.evaluate(el=>el.scrollTop>0),'mouse wheel scrolls the menu');
          const last=dialog.getByRole('button',{name:/^前往 /}).last();await last.scrollIntoViewIfNeeded();
          assert.equal(await last.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))}),true,'resize keeps the last option clickable');
          assert.ok(await dialog.evaluate(el=>el.scrollHeight>el.clientHeight),'short canvas provides an internal scroll area');
          await clickAndCheckDisplay(last,layerName);
          console.log('PASS live viewport resize, scroll and last destination');
        }
        console.log('PASS',width,height,'same-layer subset hits, bounds, scroll, pointer cancel, keyboard focus and Escape');
      }catch(error){if(evidence)await page.screenshot({path:path.join(evidence,`failure-${width}x${height}.png`)});throw error}finally{await context.close();}
    }
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
