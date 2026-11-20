'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const fixture=path.resolve(__dirname,'../fixtures/authored-view-two-layers.json');
const input=JSON.parse(fs.readFileSync(fixture,'utf8'));
const view=input.views[0];
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const identity=(kind,id)=>JSON.stringify([kind,view.id,id]);
const nodeA=identity('node-display','node:a:letters');
const nodeB=identity('node-display','node:b:people');
const letterHub=identity('relation-display','display:letter:letters');
const peopleHub=identity('relation-display','display:letter:people');

async function verifyRepeatedRole(browser){
  const sample=structuredClone(input);
  sample.id='fixture:overlapping-participants';
  sample.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
  sample.schema.relationTypes[0].roles.recipient.max=2;
  sample.relations[0].roles.recipient=['person:b','person:c'];
  const config=sample.views[0].authoredDisplay;
  config.layers[1].visible=false;
  const original=config.nodeDisplays.find(node=>node.id==='node:b:letters');
  config.nodeDisplays.push({...original,id:'node:c:letters',entityId:'person:c'});
  const branches=config.relationDisplays[0].branches;
  const recipient=branches.find(branch=>branch.id==='recipient');
  recipient.id='recipient-b';
  branches.push({...recipient,id:'recipient-c',participantId:'person:c',nodeDisplayId:'node:c:letters'});

  for(const renderer of ['3d','2d']){
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
    await page.addInitScript(()=>{
      const draw=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(...args){
        if(this.canvas.dataset.atlasCanvas&&args[0]==='丙'){
          const m=this.getTransform(),dpr=Math.min(2,devicePixelRatio||1);
          window.__testViewTransform={scale:m.a/dpr,x:m.e/dpr,y:m.f/dpr};
        }
        return draw.apply(this,args);
      };
    });
    try{
      await page.goto(new URL(`?renderer=${renderer}`,base).href);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
        name:'sample.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sample)),
      });
      await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
      if(renderer==='3d'){
        const ids=[letterHub,identity('node-display','node:b:letters')];
        await page.waitForFunction(ids=>ids.every(id=>window.__spatialDebug?.diagnose()?.nodes
          .some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront)),ids);
        const [hub,endpoint]=await page.evaluate(ids=>ids.map(id=>window.__spatialDebug.diagnose().nodes.find(node=>node.renderId===id).screen),ids);
        const bounds=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
        await page.mouse.click(bounds.x+(hub.x+endpoint.x)/2,bounds.y+(hub.y+endpoint.y)/2);
      }else{
        await page.waitForFunction(()=>window.__testViewTransform);
        const transform=await page.evaluate(()=>window.__testViewTransform);
        const bounds=await page.locator('canvas.atlas-canvas').boundingBox();
        const x=((10+110+110)/3+110)/2;
        await page.mouse.click(bounds.x+transform.x+transform.scale*x,bounds.y+transform.y+transform.scale*20);
      }
      const picker=page.getByRole('region',{name:'选择关系线'});
      await picker.getByRole('button',{name:/recipient · 乙/}).waitFor();
      await picker.getByRole('button',{name:/recipient · 丙/}).click();
      await page.getByText('技术信息',{exact:true}).click();
      await page.getByLabel('当前关系线',{exact:true}).getByText('recipient-c',{exact:true}).waitFor();
    }finally{await page.close();}
  }
}

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(new URL('?renderer=3d',base).href);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(fixture);
    await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await layers.getByRole('button',{name:'通信',exact:true}).waitFor();
    const canvas=page.locator('.spatial-canvas-host canvas').first();
    await canvas.waitFor();
    const diagnostics=()=>page.evaluate(()=>window.__spatialDebug.diagnose());
    const plottedIds=[nodeA,nodeB,letterHub,peopleHub];
    await page.waitForFunction(ids=>ids.every(id=>window.__spatialDebug?.diagnose()?.nodes
      .some(node=>node.renderId===id&&node.frame?.weight>.99&&node.screen.inFront)),plottedIds);
    const initial=await diagnostics();
    assert.equal(initial.nodes.filter(node=>node.entityId==='person:a').length,2);
    assert.notDeepEqual(initial.nodes.find(node=>node.renderId===nodeA).projectionPosition,
      initial.nodes.find(node=>node.entityId==='person:a'&&node.renderId!==nodeA).projectionPosition);
    const clickBranch=async(from,to)=>{
      const ready=await diagnostics();
      const [a,b]=[from,to].map(id=>ready.nodes.find(node=>node.renderId===id).screen);
      assert.ok(Math.hypot(a.x-b.x,a.y-b.y)>36,'branch must have a selectable segment');
      const bounds=await canvas.boundingBox();
      await page.mouse.click(bounds.x+(a.x+b.x)/2,bounds.y+(a.y+b.y)/2);
    };
    await clickBranch(letterHub,nodeA);
    const choices=page.getByRole('region',{name:'选择关系线'});
    await choices.getByRole('button',{name:'通信别名 · 通信 · author',exact:true}).waitFor();
    await choices.getByRole('button',{name:'通信别名 · 通信 · sender',exact:true}).click();
    const scope=page.getByLabel('当前关系线',{exact:true});
    assert.equal(await scope.getByText('display:letter:letters',{exact:true}).isVisible(),false);
    await scope.getByText('技术信息',{exact:true}).click();
    await scope.getByText('display:letter:letters',{exact:true}).waitFor();
    await scope.getByText('sender',{exact:true}).first().waitFor();
    await scope.getByText('relation:letter',{exact:true}).waitFor();
    await page.getByRole('region',{name:'选中关系'}).getByText('通信来源',{exact:true}).waitFor();
    if(evidence){
      fs.mkdirSync(evidence,{recursive:true});
      await page.screenshot({path:path.join(evidence,'authored-layer-branch.png')});
    }
    await page.getByRole('button',{name:'关闭关系详情'}).click();
    await clickBranch(peopleHub,nodeB);
    await scope.getByText('技术信息',{exact:true}).click();
    await scope.getByText('display:letter:people',{exact:true}).waitFor();
    await scope.getByText('recipient',{exact:true}).first().waitFor();
    await scope.getByText('relation:letter',{exact:true}).waitFor();
    await page.getByRole('button',{name:'删除共享关系',exact:true}).click();
    const deletion=page.getByRole('region',{name:'删除确认'});
    await deletion.getByRole('alert').filter({hasText:'仍引用该记录或关系'}).waitFor();
    await deletion.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('button',{name:'移除此分支',exact:true}).click();
    await page.getByRole('button',{name:'确认移除分支',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已移除此关系分支'}).waitFor();
    const branchExport=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const branchFiles=decodeZip(fs.readFileSync(await(await branchExport).path()));
    const remaining=JSON.parse(branchFiles['views.json'])[0].authoredDisplay.relationDisplays;
    assert.deepEqual(remaining[0],view.authoredDisplay.relationDisplays[0]);
    assert.deepEqual(remaining[1].branches,view.authoredDisplay.relationDisplays[1].branches.filter(item=>item.id!=='recipient'));
    assert.deepEqual(JSON.parse(branchFiles['relations.json']),input.relations);
    assert.deepEqual(JSON.parse(branchFiles['sources.json']),input.sources);
    await page.getByRole('button',{name:'编辑图层',exact:true}).click();
    await page.getByRole('button',{name:'撤销视图修改',exact:true}).click();
    await page.getByRole('complementary',{name:'图层编辑器'}).waitFor({state:'hidden'});

    await layers.getByRole('button',{name:'通信',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已隐藏「通信」'}).waitFor();
    await page.waitForFunction(id=>!window.__spatialDebug?.diagnose()?.nodes.some(node=>node.renderId===id),letterHub);
    const filtered=await diagnostics();
    assert.deepEqual(filtered.nodes.find(node=>node.renderId===nodeB).projectionPosition,
      initial.nodes.find(node=>node.renderId===nodeB).projectionPosition);
    assert.equal(await canvas.evaluate(element=>element.isConnected),true);
    const pending=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const download=await pending;
    const files=decodeZip(fs.readFileSync(await download.path()));
    const views=JSON.parse(files['views.json']);
    assert.deepEqual(views[1],input.views[1]);
    assert.deepEqual(views[0].positions,view.positions);
    assert.deepEqual(views[0].authoredDisplay.layers,[{...view.authoredDisplay.layers[0],visible:false},view.authoredDisplay.layers[1]]);
    assert.deepEqual(views[0].authoredDisplay.nodeDisplays,view.authoredDisplay.nodeDisplays);
    assert.deepEqual(JSON.parse(files['relations.json']),input.relations);
    assert.deepEqual(JSON.parse(files['sources.json']),input.sources);

    await page.reload();
    await layers.getByRole('button',{name:'通信',exact:true}).waitFor();
    assert.equal(await layers.getByRole('button',{name:'通信',exact:true}).getAttribute('aria-pressed'),'false');
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'三维',exact:true}).click();
    const fallback=page.locator('canvas.atlas-canvas');
    await fallback.waitFor();
    const bounds=await fallback.boundingBox();
    const people=views[0].authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:people');
    const separation=people[1].position.x-people[0].position.x;
    const scale=Number(await page.getByRole('slider',{name:'缩放比例'}).inputValue());
    await page.mouse.click(bounds.x+bounds.width/2+separation*scale/4,bounds.y+bounds.height/2);
    await scope.getByText('技术信息',{exact:true}).click();
    await scope.getByText('display:letter:people',{exact:true}).waitFor();
    await scope.getByText('recipient',{exact:true}).first().waitFor();
    await verifyRepeatedRole(browser);
    console.log('PASS two authored layers, overlapped role branches, source identity, stable visibility, reload and 2D picking');
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
