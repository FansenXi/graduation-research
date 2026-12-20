// A controlled synthetic stress case. Keep the authored grid and camera frame
// identical across projections. This documents crowding, not human accuracy.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';

async function collection(){
  const project=await decodeProject(await createEmptyProject('馆藏目录 · 合成数据'));
  const w=structuredClone(project.workspace),typeId='catalog';
  w.schema.recordTypes.push({id:typeId,version:1,label:'条目',fields:[{id:'name',dataType:'string'}]});
  const layers=['展区','展柜','藏品','文献'].map((name,i)=>({id:'room-'+i,name,visible:true}));
  if(process.env.MAILUO_TEST_TERRACES==='1'){
    for(const [index,layer] of layers.entries())layer.mailuoLayerDepth={format:'mailuo-authored-layer-depth',version:1,depth:0-index*5.5};
  }
  const nodeDisplays=[];
  for(const {id:layerId,name} of layers)for(let i=0;i<64;i++){
    const id=layerId+'-'+i;
    w.records.push({id,typeId,schemaVersion:1,fields:{name:name+' '+String(i+1).padStart(2,'0')}});
    nodeDisplays.push({id:'d-'+id,layerId,entityId:id,position:{x:(i%8)*50,y:Math.floor(i/8)*50},fixed:true});
  }
  const transitions=layers.slice(1).map(({id},i)=>({id:'t-'+i,upperNodeDisplayId:'d-'+layers[i].id+'-0',
    lowerNodeDisplayId:'d-'+id+'-0'}));
  w.views=[{id:'catalog-view',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
    layers,nodeDisplays,relationDisplays:[],transitions}}];
  return encodeProject(await replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(w))));
}

export async function run({page,button,step,dir,openProject}){
  const file=join(dir,'catalog.mlproj');
  await writeFile(file,await collection(),{flag:'wx'});
  await openProject(file,{read:true});
  const measurements={};
  const wait=async()=>{
    await page.waitForTimeout(700);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
  };
  async function sample(key){
    await wait();
    const frame=await page.locator('.spatial-canvas-host canvas:visible').first().evaluate(el=>{
      const {width,height,left,top}=el.getBoundingClientRect();
      const nodes=window.__spatialDebug.diagnose().nodes;
      const points=nodes.filter(n=>n.kind==='record'&&n.frame?.visible&&n.layerId==='room-0')
        .map(n=>({id:n.renderId,x:left+n.screen.x,y:top+n.screen.y}));
      const inside=p=>p.x>left&&p.x<left+width&&p.y>top&&p.y<top+height;
      const total=nodes.filter(n=>n.kind==='record'&&n.frame?.visible&&n.screen.inFront&&inside({x:left+n.screen.x,y:top+n.screen.y})).length;
      const lower=nodes.filter(n=>n.kind==='record'&&n.frame?.visible&&n.screen.inFront&&n.layerId!=='room-0');
      const clearance=Math.min(...lower.map(n=>top+n.screen.y))-Math.max(...points.map(n=>n.y));
      return {width,height,points,inside:points.filter(inside).length,total,clearance,camera:window.__spatialDebug.snapshot().camera};
    });
    assert.equal(frame.points.length,64);
    let minimum=Infinity,pair;const close=new Set();
    for(const [i,a] of frame.points.entries())for(const b of frame.points.slice(i+1)){
      const gap=Math.hypot(a.x-b.x,a.y-b.y);
      if(gap<10-1e-6){close.add(a.id);close.add(b.id);}
      if(gap<minimum){minimum=gap;pair=[a,b];}
    }
    measurements[key]={...frame,minimum,pair,crowded:close.size};
    console.log(key,frame.width,frame.height,minimum,close.size,frame.inside,frame.total);
    await writeFile(join(dir,'centres.json'),JSON.stringify(measurements,null,2));
  }
  await step('打开层级和详情，测量逐层展开的第一层',async()=>{
    for(const name of ['层级','详情']){
      if(await button(name).getAttribute('aria-expanded')==='false')await button(name).click();
    }
    await sample('pyramid');
  });
  await step('在同一画布上改为俯视，测量同一层',async()=>{
    await button('俯视').click();await sample('overhead');
    assert.equal(measurements.pyramid.width,measurements.overhead.width);
    assert.equal(measurements.pyramid.height,measurements.overhead.height);
  });
  await step('返回逐层展开，核对第一层最接近的两个标记',async()=>{
    await button('逐层展开').click();await sample('return');
    assert.ok(Math.abs(measurements.pyramid.minimum-measurements.return.minimum)<.1);
  });
  // Labels and actual markers share the same pointer surface.
  for(const [i,p] of measurements.return.pair.entries()){
    await step('点最近一对中的第 '+(i+1)+' 个标记中心',async()=>{
      await page.mouse.click(p.x,p.y);await page.mouse.move(5,5);await wait();
      const actual=await page.evaluate(()=>window.__spatialDebug.diagnose().readingSubjectRenderId);
      measurements['click'+i]={expected:p.id,actual,matched:actual===p.id};
      await writeFile(join(dir,'centres.json'),JSON.stringify(measurements,null,2));
    });
  }
  await step('检查密集顶层间距、最近两点及工作区外的远层',async()=>{
    assert.equal(measurements.pyramid.crowded,0);
    assert.equal(measurements.pyramid.inside,64);
    assert.ok(measurements.pyramid.total<256);
    assert.ok(measurements.click0.matched&&measurements.click1.matched);
  });
  await step('主动查看全图，确认全部节点仍可见',async()=>{
    await button('全图').click();await sample('overview');
    assert.equal(measurements.overview.total,256);
  });
  await step('切回逐层展开，取消选择，直接进入编辑',async()=>{
    await button('逐层展开').click();await wait();
    const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    await page.mouse.click(canvas.x+40,canvas.y+canvas.height*.48);
    await button('进入编辑').click();await button('预览').waitFor();
    await sample('edit');
    assert.equal(measurements.edit.crowded,0);
    assert.equal(measurements.edit.inside,64);
  });
  await step('放大编辑画布，再折叠层级侧栏，检查相机目标、距离和朝向',async()=>{
    const canvas=await page.locator('.spatial-canvas-host canvas:visible').first().boundingBox();
    await page.mouse.move(canvas.x+canvas.width*.53,canvas.y+canvas.height*.46);
    await page.mouse.wheel(0,-180);await sample('zoom');
    assert.ok(measurements.zoom.camera.distance<measurements.edit.camera.distance);
    const zoomCount=measurements.zoom.total;
    assert.ok(zoomCount<256);
    await page.getByText(zoomCount+' 个可见节点 / 共 256 个',{exact:true}).waitFor({timeout:5000});
    await button('窗口').click();await button('关闭',page.getByRole('group',{name:'层级面板布局'})).click();await sample('wider');
    assert.ok(measurements.wider.width>measurements.zoom.width);
  });
  const checkCamera=(a,b)=>{
    for(const key of ['distance','pitch','yaw'])assert.ok(Math.abs(a[key]-b[key])<.002,key);
    assert.ok(Math.hypot(...a.target.map((v,i)=>v-b.target[i]))<.002,'target');
  };
  await step('重新打开层级，隐藏再显示文献，核对手动镜头保持',async()=>{
    checkCamera(measurements.zoom.camera,measurements.wider.camera);
    await button('窗口').click();await button('停靠左侧',page.getByRole('group',{name:'层级面板布局'})).click();await button('隐藏「文献」').click();
    await button('显示「文献」').waitFor();await sample('hide');
    checkCamera(measurements.zoom.camera,measurements.hide.camera);
    await button('显示「文献」').click();await button('隐藏「文献」').waitFor();
    await sample('show');checkCamera(measurements.zoom.camera,measurements.show.camera);
  });
  await step('主动适配视图，检查四层全部可见',async()=>{
    await button('适配视图').click();await sample('fit');
    assert.equal(measurements.fit.total,256);
    if(process.env.MAILUO_TEST_TERRACES==='1'){
      // The active plane must stay clear of the next one as the
      // camera approaches, even when not all planes fit at once.
      assert.ok(measurements.edit.clearance>10);
      assert.ok(measurements.edit.minimum>measurements.fit.minimum);
    }
  });
}
