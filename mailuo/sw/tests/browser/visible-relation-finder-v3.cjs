'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const dir=process.env.MAILUO_BROWSER_EVIDENCE,base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
if(!dir)throw Error('MAILUO_BROWSER_EVIDENCE is required');
fs.mkdirSync(dir,{recursive:true});
const hash=data=>crypto.createHash('sha256').update(data).digest('hex');
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const roles=[['collector','采集'],['receiver','接收'],['reviewer','审核']];
async function prepare(){
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.id='finder:coastal-project';fixture.formatVersion='0.5.3';fixture.exchange={format:'mailuo-exchange',version:1};
  fixture.views=fixture.views.slice(0,1);const view=fixture.views[0];view.authoredDisplay.layers=view.authoredDisplay.layers.slice(0,1);
  view.authoredDisplay.nodeDisplays=view.authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:letters');
  fixture.schema.relationTypes=[];fixture.relations=[];view.authoredDisplay.relationDisplays=[];
  view.authoredStyles={format:'mailuo-authored-styles',version:1,edge:{displays:[]}};
  for(let i=1;i<=30;i++){
    const n=String(i).padStart(2,'0'),typeId=`coast:type:${n}`,relationId=`coast:relation:${n}`,displayId=`coast:display:${n}`;
    fixture.schema.relationTypes.push({id:typeId,version:1,label:'沿岸记录',roles:Object.fromEntries(roles.map(([id,label])=>[id,{label:label+n,min:1,max:1}])),fields:[{id:'alias',dataType:'string'}]});
    fixture.relations.push({id:relationId,typeId,schemaVersion:1,roles:{collector:['person:a'],receiver:['person:b'],reviewer:['person:a']},fields:{alias:'海岸走访'}});
    view.authoredDisplay.relationDisplays.push({id:displayId,relationId,layerId:'layer:letters',branches:roles.map(([role])=>({id:`coast:branch:${n}:${role}`,role,participantId:role==='receiver'?'person:b':'person:a',nodeDisplayId:role==='receiver'?'node:b:letters':'node:a:letters'}))});
    view.authoredStyles.edge.displays.push({displayId,style:{color:`#${(0x112200+i*37).toString(16).padStart(6,'0')}`}});
  }
  const codec=await import('../../dist/project-files/src/index.js');
  const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'海岸关系查找',sourceName:'coastal-workspace.json'}));
  fs.writeFileSync(path.join(dir,'input.mlproj'),bytes,{flag:'wx'});fs.writeFileSync(path.join(dir,'input-workspace.json'),JSON.stringify(fixture,null,2),{flag:'wx'});
  console.log('INPUT SHA256',hash(bytes),'WORKSPACE SHA256',hash(Buffer.from(JSON.stringify(fixture))));return bytes;
}
async function state(page){return page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),pair=await h.readWorkspaceHistoryCache(key);return {workspace:await w.materializeWorkspace(w.workspaceFromLocalSession(pair.workspace)),history:JSON.parse(pair.history.serialized).state};});}
async function capture(page,name){const s=await state(page);fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(s,null,2),{flag:'wx'});await page.screenshot({path:path.join(dir,name+'.png')});return s;}
function expected(label){const match=label.match(/(采集|接收|审核)(\d{2})/);assert.ok(match,`missing role identity in ${label}`);const role=roles.find(([,name])=>name===match[1])[0],n=match[2];return {relation:`coast:relation:${n}`,display:`coast:display:${n}`,branch:`coast:branch:${n}:${role}`};}
async function checkSelection(page,label,name){const e=expected(label),panel=page.getByRole('region',{name:'关系详情'});await panel.waitFor();const line=panel.getByRole('region',{name:'当前关系线'});await line.getByText('技术信息',{exact:true}).click();const text=await line.innerText();for(const id of Object.values(e))assert.ok(text.includes(id),`expected ${id} in ${text}`);await page.screenshot({path:path.join(dir,name+'.png')});await button(panel,'关闭关系详情').click();}
async function run(){
  const bytes=await prepare(),browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});console.log('EDGE',browser.version(),'headless SwiftShader');
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(20000);
  try{
    await page.goto(base);const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();await(await chooser).setFiles({name:'coastal.mlproj',mimeType:'application/zip',buffer:bytes});
    await page.locator('.spatial-canvas-host canvas').first().waitFor({state:'visible'});await page.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot()?.animating);
    const before=await capture(page,'before');assert.equal(before.workspace.id,'finder:coastal-project');await page.getByText('查找可见关系',{exact:true}).click();const query=page.getByLabel('按名称查找可见关系');await query.fill('海岸走访');
    const list=page.getByRole('list',{name:'可见关系与分支'}),items=list.getByRole('button');await page.waitForTimeout(300);const count=await items.count();console.log('MATCH COUNT',count);await capture(page,'search-results');assert.equal(count,90,'all 90 matching visible branches must be available');
    const labels=await items.allTextContents();assert.equal(new Set(labels).size,90);for(let i=1;i<=30;i++)for(const [,role] of roles){const expectedRole=role+String(i).padStart(2,'0');assert.equal(labels.filter(label=>label.includes(expectedRole)).length,1,`missing or duplicate ${expectedRole}`);}
    const scroll=await list.evaluate(el=>({height:el.clientHeight,content:el.scrollHeight}));assert.ok(scroll.content>scroll.height,'matching choices should be scrollable');await list.hover();await page.mouse.wheel(0,500);await page.waitForTimeout(200);assert.ok(await list.evaluate(el=>el.scrollTop)>0,'wheel scroll must move the result list');
    const firstTarget=items.nth(24),label25=await firstTarget.innerText();await firstTarget.scrollIntoViewIfNeeded();await firstTarget.click();await checkSelection(page,label25,'selection-25');console.log('PASS 25th mouse selection',label25);
    const penultimate=items.nth(88),last=items.nth(89),lastLabel=await last.innerText();await penultimate.focus();await page.keyboard.press('Tab');assert.equal(await last.evaluate(el=>el===document.activeElement),true);await page.keyboard.press('Enter');await checkSelection(page,lastLabel,'selection-last');console.log('PASS last keyboard selection',lastLabel);
    await query.fill('海岸走访 采集09');assert.equal(await items.count(),1);await query.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));await query.press('Enter');assert.equal(await page.getByRole('region',{name:'关系详情'}).count(),0);await query.evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'09'})));const singleLabel=await items.first().innerText();await query.press('Enter');await checkSelection(page,singleLabel,'selection-unique');console.log('PASS unique Enter and IME protection');
    await query.fill('海岸走访 09');assert.equal(await items.count(),3);await query.fill('不存在的海岸分支');await page.getByText('找不到匹配的可见关系。',{exact:true}).waitFor();await query.press('Enter');assert.equal(await page.getByRole('region',{name:'关系详情'}).count(),0);console.log('PASS narrowed and empty queries');
    const after=await capture(page,'after');assert.deepEqual(after.workspace,before.workspace);assert.deepEqual(after.history.past,before.history.past);assert.deepEqual(after.history.future,before.history.future);console.log('PASS workspace and full past/future unchanged');
  }catch(e){console.error('FAIL',e.stack);await page.screenshot({path:path.join(dir,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(dir,'failure-body.txt'),await page.locator('body').innerText().catch(()=>''));process.exitCode=1;}finally{await context.close();await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
