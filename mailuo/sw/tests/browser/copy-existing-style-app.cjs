'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

async function run(){
  const {createServer}=await import('vite'),root=path.resolve(__dirname,'../..');
  const {decodePackArchiveV2}=await import(pathToFileURL(path.join(root,'dist/package-io/src/index.js')).href);
  const workspace=JSON.parse(fs.readFileSync(path.join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
  workspace.formatVersion='0.5.2';workspace.exchange={format:'mailuo-exchange',version:1};
  workspace.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
    {id:'person:d',typeId:'fixture.person',schemaVersion:1,fields:{name:'丁'}});
  workspace.relations.push({id:'relation:target',typeId:'fixture.correspondence',schemaVersion:1,
    roles:{sender:['person:c'],recipient:['person:d'],author:['person:c']},fields:{alias:'目标关系',source_id:'source:letter'}});
  const config=workspace.views[0].authoredDisplay;
  config.layers.push({id:'layer:target',name:'已有目标',visible:true});
  config.nodeDisplays.push({id:'node:c:target',entityId:'person:c',layerId:'layer:target',position:{x:550,y:40},fixed:true},
    {id:'node:d:target',entityId:'person:d',layerId:'layer:target',position:{x:650,y:40},fixed:true});
  config.relationDisplays.push({id:'display:target',relationId:'relation:target',layerId:'layer:target',branches:[
    {id:'target:sender',role:'sender',participantId:'person:c',nodeDisplayId:'node:c:target'},
    {id:'target:recipient',role:'recipient',participantId:'person:d',nodeDisplayId:'node:d:target'},
    {id:'target:author',role:'author',participantId:'person:c',nodeDisplayId:'node:c:target'}]});
  workspace.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
    node:{layers:[{layerId:'layer:letters',style:{fill:'#aa0000'}},{layerId:'layer:target',style:{fill:'#00aa00'}}],
      displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square'}},
        {nodeDisplayId:'node:c:target',style:{shape:'diamond'}}]},
    edge:{layers:[{layerId:'layer:target',style:{widthPx:8}}],displays:[
      {displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'sender',style:{line:'dashed'}}]},
      {displayId:'display:target',style:{color:'#654321'}}]}};
  const tempRoot=fs.realpathSync(os.tmpdir()),cacheDir=fs.mkdtempSync(path.join(tempRoot,'mailuo-copy-app-vite-'));
  const actualCache=fs.realpathSync(cacheDir);assert.equal(path.dirname(actualCache),tempRoot);
  assert.ok(path.basename(actualCache).startsWith('mailuo-copy-app-vite-'));
  const port=await new Promise((resolve,reject)=>{const probe=net.createServer();probe.once('error',reject);
    probe.listen(0,'127.0.0.1',()=>{const value=probe.address().port;probe.close(error=>error?reject(error):resolve(value));});});
  const server=await createServer({configFile:false,root:path.join(root,'apps/web-react'),cacheDir,
    server:{host:'127.0.0.1',port,strictPort:true,fs:{allow:[root]}}});
  let browser;
  try{
    await server.listen();browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
      ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
    const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    await context.addInitScript(()=>localStorage.setItem('mailuo.renderer.v1','3d'));
    const page=await context.newPage(),errors=[];page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'styled-copy.json',
      mimeType:'application/json',buffer:Buffer.from(JSON.stringify(workspace))});
    await page.waitForURL(url=>url.searchParams.has('workspace'));
    await page.waitForFunction(()=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.kind==='record'&&node.layerId==='layer:letters'&&node.entityId==='person:b'));
    async function archive(){const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      return (await decodePackArchiveV2(fs.readFileSync(await(await download).path()))).raw;}
    const before=await archive(),canvas=page.locator('.spatial-canvas-host canvas').first();
    async function pick(id,additive){
      const renderId=JSON.stringify(['node-display','view:layers',id]);
      await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===id&&node.frame?.visible),renderId);
      const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===id),renderId);
      const bounds=await canvas.boundingBox();assert.ok(bounds&&node.screen.inFront);
      if(additive)await page.keyboard.down('Control');
      await page.mouse.click(bounds.x+node.screen.x,bounds.y+node.screen.y);
      if(additive)await page.keyboard.up('Control');
    }
    await pick('node:a:letters',false);await pick('node:b:letters',true);
    const selected=page.getByRole('region',{name:'选中节点操作'});
    await selected.getByText('已选择 2 个节点',{exact:true}).waitFor();
    const collapse=page.getByRole('button',{name:'收起图层列表'});
    if(await collapse.isVisible()){
      if(process.env.MAILUO_BROWSER_EVIDENCE){fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
        await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'copy-entry-layer-list-expanded.png')});}
      await collapse.click();
    }
    await selected.getByRole('button',{name:'复制到图层',exact:true}).click();
    const panel=page.getByRole('complementary',{name:'复制节点到图层'});
    await panel.getByLabel('复制到').selectOption('layer:target');
    await panel.getByRole('button',{name:'预览复制',exact:true}).click();
    await panel.getByText(/新显示继承目标图层样式和规则/).waitFor();
    if(process.env.MAILUO_BROWSER_EVIDENCE){fs.mkdirSync(process.env.MAILUO_BROWSER_EVIDENCE,{recursive:true});
      await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'copy-existing-style-app.png')});}
    await panel.getByRole('button',{name:'确认复制',exact:true}).click();
    await panel.waitFor({state:'hidden'});await page.getByRole('status').filter({hasText:'已复制 2 个节点显示和 1 条关系'}).waitFor();
    const after=await archive(),old=before.views[0].authoredStyles,next=after.views[0].authoredStyles;
    assert.deepEqual(next.node.layers,old.node.layers);assert.deepEqual(next.edge.layers,old.edge.layers);
    for(const item of old.node.displays)assert.deepEqual(next.node.displays.find(entry=>entry.nodeDisplayId===item.nodeDisplayId),item);
    for(const item of old.edge.displays)assert.deepEqual(next.edge.displays.find(entry=>entry.displayId===item.displayId),item);
    const newNode=after.views[0].authoredDisplay.nodeDisplays.find(item=>item.entityId==='person:a'&&item.layerId==='layer:target');
    assert.deepEqual(next.node.displays.find(item=>item.nodeDisplayId===newNode.id).style,{shape:'square'});
    const newRelation=after.relations.find(item=>!before.relations.some(oldItem=>oldItem.id===item.id));
    const newDisplay=after.views[0].authoredDisplay.relationDisplays.find(item=>item.relationId===newRelation.id);
    assert.deepEqual(next.edge.displays.find(item=>item.displayId===newDisplay.id).branches,
      [{branchId:newDisplay.branches.find(branch=>branch.role==='sender').id,style:{line:'dashed'}}]);
    await page.getByRole('button',{name:'撤销',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();
    const undone=await archive();assert.deepEqual(undone.views,before.views);assert.deepEqual(undone.relations,before.relations);
    assert.deepEqual(undone.records,before.records);assert.deepEqual(errors,[]);
    await context.close();console.log('PASS actual app styled existing-layer copy, target preservation and coordinated undo');
  }finally{await browser?.close();await server.close();fs.rmSync(actualCache,{recursive:true,force:true});}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
