'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/',evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
async function snapshot(page){return page.evaluate(async()=>{const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts'),s=await h.readWorkspaceHistoryCache(key);
  return w.materializeWorkspace(w.workspaceFromLocalSession(s.workspace));});}
async function shot(page,name){if(evidence)await page.screenshot({path:path.join(evidence,name)});}
async function run(){
  const codec=await import('../../dist/project-files/src/index.js'),fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views=fixture.views.slice(0,1);
  const config=fixture.views[0].authoredDisplay;config.nodeDisplays=config.nodeDisplays.filter(n=>n.layerId==='layer:letters');
  config.relationDisplays=config.relationDisplays.filter(d=>d.layerId==='layer:letters');
  for(const node of config.nodeDisplays){node.position={x:node.entityId==='person:a'?50:400,y:100};node.fixed=true;}
  if(process.env.COPY_CONFLICT==='1')config.nodeDisplays.push({id:'node:a:people',entityId:'person:a',layerId:'layer:people',position:{x:700,y:100},fixed:true});
  if(process.env.COPY_RICH==='1'){
    fixture.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}},
      {id:'person:d',typeId:'fixture.person',schemaVersion:1,fields:{name:'丁'}});
    fixture.relations.push({id:'relation:partial',typeId:'fixture.correspondence',schemaVersion:1,
      roles:{sender:['person:a'],recipient:['person:d'],author:['person:a']},fields:{alias:'未完整选中',source_id:'source:letter'}});
    config.nodeDisplays.push({id:'node:c:people',entityId:'person:c',layerId:'layer:people',position:{x:1050,y:100},fixed:true},
      {id:'node:d:letters',entityId:'person:d',layerId:'layer:letters',position:{x:750,y:100},fixed:true});
    config.relationDisplays.push({id:'display:partial',relationId:'relation:partial',layerId:'layer:letters',branches:[
      {id:'partial:sender',role:'sender',participantId:'person:a',nodeDisplayId:'node:a:letters'},
      {id:'partial:recipient',role:'recipient',participantId:'person:d',nodeDisplayId:'node:d:letters'},
      {id:'partial:author',role:'author',participantId:'person:a',nodeDisplayId:'node:a:letters'}]});
    fixture.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
      node:{defaults:{fill:'#111111',stroke:'#222222'},layers:[{layerId:'layer:people',style:{fill:'#00aa00'}}],rules:[],
        displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square',stroke:'#abcdef'}},{nodeDisplayId:'node:c:people',style:{shape:'circle'}}]},
      edge:{defaults:{color:'#111111',widthPx:1},layers:[{layerId:'layer:people',style:{widthPx:8}}],rules:[],
        displays:[{displayId:'display:letter:letters',style:{color:'#123456'},branches:[{branchId:'sender',style:{line:'dashed'}}]}]}};
    if(process.env.COPY_CONFLICT==='1')fixture.views[0].authoredStyles.node.displays.push({nodeDisplayId:'node:a:people',style:{shape:'diamond',fill:'#246810'}});
  }
  if(process.env.COPY_CITATION==='1'){
    fixture.sourceVersions=[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'甲乙来信'}]}];
    fixture.citations=[{id:'citation:letter',target:{kind:'relation',id:'relation:letter'},locator:{sourceId:'source:letter',versionId:'v1',pageId:'p1',range:{start:0,end:4},excerpt:'甲乙来信'},status:'unverified'}];
  }
  const bytes=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'原子复制测试',sourceName:'输入.json'}));
  console.log('input sha256='+createHash('sha256').update(bytes).digest('hex'));
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'input.mlproj'),bytes,{flag:'wx'});}
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true});
  await context.addInitScript(()=>{
    Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined});
    const proto=CanvasRenderingContext2D.prototype,arc=proto.arc,clear=proto.clearRect;
    proto.clearRect=function(...args){if(this.canvas.dataset.atlasCanvas)window.__copyNodes=[];return clear.apply(this,args);};
    proto.arc=function(x,y,...args){if(this.canvas.dataset.atlasCanvas){const m=this.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
      window.__copyNodes.push({x:(m.a*x+m.c*y+m.e)/dpr,y:(m.b*x+m.d*y+m.f)/dpr});}return arc.call(this,x,y,...args);};
  });
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL(`?renderer=${process.env.COPY_RENDERER||'3d'}`,base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
    await(await chooser).setFiles({name:'input.mlproj',mimeType:'application/zip',buffer:bytes});await page.getByText('原子复制测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();const initial=await snapshot(page);await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();
    await button(page,'记录').click();await button(page,'载入当前节点').click();await page.locator('#field-name').fill('甲改名A');
    await button(page,'更新当前记录').click();await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(page,'关闭编辑面板').click();
    const before=await snapshot(page),is2d=process.env.COPY_RENDERER==='2d',canvas=is2d?page.locator('canvas.atlas-canvas'):page.locator('.spatial-canvas-host canvas').first();await button(page,'总体').click();await page.waitForTimeout(800);
    const pick=async(id,additive)=>{const rid=JSON.stringify(['node-display','view:layers',id]);
      if(is2d){await page.waitForFunction(()=>window.__copyNodes?.length>=2);
        const nodes=await page.evaluate(()=>{const out=[];for(const p of window.__copyNodes)if(!out.some(n=>Math.hypot(n.x-p.x,n.y-p.y)<2))out.push(p);return out.sort((a,b)=>a.x-b.x);});
        assert.equal(nodes.length,2);const node=nodes[id==='node:a:letters'?0:1],box=await canvas.boundingBox();
        if(additive)await page.keyboard.down('Control');await page.mouse.click(box.x+node.x,box.y+node.y);if(additive)await page.keyboard.up('Control');return;}
      await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.renderId===id&&n.screen.inFront&&n.frame?.visible),rid);
      const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id),rid),box=await canvas.boundingBox();
      if(additive)await page.keyboard.down('Control');await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);if(additive)await page.keyboard.up('Control');};
    await pick('node:a:letters',false);await page.waitForTimeout(1200);await pick('node:b:letters',true);await page.waitForTimeout(800);
    const selection=page.getByRole('region',{name:'选中节点操作'});await selection.getByText('已选择 2 个节点',{exact:true}).waitFor();
    const collapse=button(page,'收起图层列表');if(await collapse.isVisible())await collapse.click();await button(selection,'复制到图层').click();
    const panel=page.getByRole('complementary',{name:'复制节点到图层'});
    if(process.env.COPY_NEW==='1')await panel.getByLabel('新图层名称').fill('复制新层');
    else await panel.getByLabel('复制到').selectOption('layer:people');
    await button(panel,'预览复制').click();await page.waitForTimeout(300);await shot(page,'preview.png');
    console.log('preview='+JSON.stringify(await panel.innerText()));
    if(process.env.COPY_RICH==='1')await panel.getByText('有 1 处关系显示尚不完整或端点未全部选中，不会复制。',{exact:true}).waitFor();
    if(process.env.COPY_CONFLICT==='1'){
      const choice=panel.getByLabel(/已有相同对象或同名对象/);await choice.waitFor();
      const option=choice.locator('option').filter({hasText:'使用已有：'}).first();await choice.selectOption(await option.getAttribute('value'));
      await button(panel,'预览复制').click();await button(panel,'确认复制').waitFor();
    }
    if(process.env.COPY_CITATION==='1'&&process.env.COPY_BASELINE==='1'){
      await panel.getByRole('alert').filter({hasText:'关联引文'}).waitFor();assert.deepEqual(await snapshot(page),before);return;
    }
    if(process.env.COPY_CANCEL==='1'){
      await button(panel,'关闭复制面板').click();assert.deepEqual(await snapshot(page),before);console.log('PASS cancel preserves workspace');return;
    }
    if(process.env.COPY_STALE==='1'){
      const other=await context.newPage();other.setDefaultTimeout(12000);await other.goto(page.url());
      await other.getByRole('group',{name:'当前视图图层'}).waitFor();await other.getByLabel('搜索知识对象').fill('甲改名A');await button(other,'甲改名A').click();
      await button(other,'记录').click();await button(other,'载入当前节点').click();await other.locator('#field-name').fill('另页修改');
      await button(other,'更新当前记录').click();await other.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();
      const concurrent=await snapshot(other);await button(panel,'确认复制').click();await panel.getByRole('alert').filter({hasText:'工作区已变化'}).waitFor();
      assert.deepEqual(await snapshot(other),concurrent);await shot(page,'stale.png');await button(panel,'关闭复制面板').click();await selection.getByText('已选择 2 个节点',{exact:true}).waitFor();
      await other.close();console.log('PASS stale copy preview rejects external change');return;
    }
    await button(panel,'确认复制').click();await panel.waitFor({state:'hidden'});await page.waitForTimeout(900);const copied=await snapshot(page);
    if(process.env.COPY_CONFLICT==='1'){
      assert.equal(copied.views[0].authoredDisplay.nodeDisplays.filter(n=>n.entityId==='person:a'&&n.layerId==='layer:people').length,1);
      assert.deepEqual(copied.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:people'),before.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='node:a:people'));
      console.log('PASS existing display requires explicit reuse');
    }
    if(process.env.COPY_NEW==='1'){
      assert.ok(before.views[0].authoredDisplay.layers.every(layer=>!Object.hasOwn(layer,'mailuoLayerDepth')));
      assert.equal(copied.views[0].authoredDisplay.layers.find(layer=>layer.name==='复制新层').mailuoLayerDepth.depth,-5.5);
    }
    if(process.env.COPY_CITATION==='1'){
      const added=copied.relations.filter(r=>!before.relations.some(item=>item.id===r.id));
      assert.equal(added.length,1);const citations=copied.citations.filter(c=>!before.citations.some(item=>item.id===c.id));
      assert.equal(citations.length,1);assert.equal(citations[0].target.id,added[0].id);
      assert.deepEqual(citations[0].locator,before.citations[0].locator);assert.deepEqual(copied.sourceVersions,before.sourceVersions);
    }
    if(process.env.COPY_RICH==='1'){
      const old=before.views[0],next=copied.views[0];
      assert.deepEqual(next.authoredDisplay.nodeDisplays.find(n=>n.id==='node:c:people'),old.authoredDisplay.nodeDisplays.find(n=>n.id==='node:c:people'));
      assert.deepEqual(next.authoredDisplay.relationDisplays.find(d=>d.id==='display:partial'),old.authoredDisplay.relationDisplays.find(d=>d.id==='display:partial'));
      assert.deepEqual(next.authoredStyles.node.layers,old.authoredStyles.node.layers);assert.deepEqual(next.authoredStyles.edge.layers,old.authoredStyles.edge.layers);
      for(const item of old.authoredStyles.node.displays)assert.deepEqual(next.authoredStyles.node.displays.find(n=>n.nodeDisplayId===item.nodeDisplayId),item);
      for(const item of old.authoredStyles.edge.displays)assert.deepEqual(next.authoredStyles.edge.displays.find(n=>n.displayId===item.displayId),item);
      assert.equal(copied.relations.filter(r=>!before.relations.some(old=>old.id===r.id)).length,1);
      const copiedNodes=next.authoredDisplay.nodeDisplays.filter(n=>!old.authoredDisplay.nodeDisplays.some(item=>item.id===n.id));
      if(process.env.COPY_CONFLICT==='1'){
        assert.deepEqual(copiedNodes.map(n=>n.entityId),['person:b']);
        assert.deepEqual(next.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='node:a:people'),
          old.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='node:a:people'));
        const relation=copied.relations.find(r=>!before.relations.some(item=>item.id===r.id));
        const display=next.authoredDisplay.relationDisplays.find(d=>d.relationId===relation.id);
        for(const branch of display.branches)assert.equal(branch.nodeDisplayId,branch.participantId==='person:a'?'node:a:people':copiedNodes[0].id);
      }else{
        assert.deepEqual(copiedNodes.map(n=>n.entityId).sort(),['person:a','person:b']);
        assert.deepEqual(next.authoredStyles.node.displays.find(n=>n.nodeDisplayId===copiedNodes.find(n=>n.entityId==='person:a').id).style,
          old.authoredStyles.node.displays.find(n=>n.nodeDisplayId==='node:a:letters').style);
      }
    }
    if(evidence){fs.writeFileSync(path.join(evidence,'before.json'),JSON.stringify(before,null,2));fs.writeFileSync(path.join(evidence,'copied.json'),JSON.stringify(copied,null,2));}
    if(process.env.COPY_FULL==='1'){
      await page.getByLabel('搜索知识对象').fill('甲改名A');await button(page,'甲改名A').click();await button(page,'记录').click();
      await button(page,'载入当前节点').click();await page.locator('#field-name').fill('甲改名C');await button(page,'更新当前记录').click();
      await page.getByRole('status').filter({hasText:'已更新工作区'}).waitFor();await button(page,'关闭编辑面板').click();const final=await snapshot(page);
      const waitState=async expected=>page.waitForFunction(async expected=>{
        const key='workspace:'+new URL(location.href).searchParams.get('workspace'),h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
        const saved=await h.readWorkspaceHistoryCache(key);return JSON.stringify(await w.materializeWorkspace(w.workspaceFromLocalSession(saved.workspace)))===JSON.stringify(expected);
      },expected,{timeout:12000});
      for(const expected of [copied,before,initial]){await button(page,'撤销').click();await waitState(expected);assert.deepEqual(await snapshot(page),expected);}
      for(const expected of [before,copied,final]){await button(page,'重做').click();await waitState(expected);assert.deepEqual(await snapshot(page),expected);}
      await shot(page,'abc-redone.png');console.log('PASS A/B/C full snapshots undo and redo');
      await button(page,'项目文件').click();const download=page.waitForEvent('download');await button(page,'下载项目副本').click();
      const saved=await fs.promises.readFile(await (await download).path());
      console.log('output sha256='+createHash('sha256').update(saved).digest('hex'));
      if(evidence)fs.writeFileSync(path.join(evidence,'output.mlproj'),saved,{flag:'wx'});
      const reopened=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
      try{
        await reopened.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
        const p=await reopened.newPage();p.setDefaultTimeout(12000);await p.goto(new URL(`?renderer=${process.env.COPY_RENDERER||'3d'}`,base).href);
        await p.getByRole('heading',{name:'空工作区'}).waitFor();await button(p,'项目文件').click();const choose=p.waitForEvent('filechooser');
        await button(p,'打开项目').click();const dialog=p.getByRole('dialog',{name:'未保存的修改'});if(await dialog.isVisible())await button(dialog,'切换并打开').click();
        await(await choose).setFiles({name:'output.mlproj',mimeType:'application/zip',buffer:saved});await p.getByText('原子复制测试',{exact:true}).waitFor();
        const actual=await snapshot(p);for(const key of ['records','relations','views','citations','sourceVersions'])assert.deepEqual(actual[key],final[key],`reopened ${key}`);
        if(evidence)await p.screenshot({path:path.join(evidence,'reopened.png')});console.log('PASS saved project reopens with all copied data');
      }finally{await reopened.close();}
      return;
    }
    await button(page,'撤销').click();await page.waitForTimeout(600);const after=await snapshot(page);
    if(evidence)fs.writeFileSync(path.join(evidence,'undo.json'),JSON.stringify(after,null,2));await shot(page,'undo.png');
    console.log('undo status='+JSON.stringify(await page.getByRole('status').allTextContents()));
    console.log('undo restored baseline='+(JSON.stringify(after)===JSON.stringify(before)));
    assert.deepEqual(after,before,'one undo restores copied items while retaining A');
  }catch(error){await shot(page,'failure.png');throw error;}finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
