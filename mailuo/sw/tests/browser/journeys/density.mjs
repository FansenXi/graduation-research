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
      return {width,height,points};
    });
    assert.equal(frame.points.length,64);
    let minimum=Infinity,pair;const close=new Set();
    for(const [i,a] of frame.points.entries())for(const b of frame.points.slice(i+1)){
      const gap=Math.hypot(a.x-b.x,a.y-b.y);
      if(gap<10-1e-6){close.add(a.id);close.add(b.id);}
      if(gap<minimum){minimum=gap;pair=[a,b];}
    }
    measurements[key]={...frame,minimum,pair,crowded:close.size};
    console.log(key,frame.width,frame.height,minimum,close.size);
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
  // Click each saved centre. Record the outcome even if another mark or a
  // nearby label takes the click. A mismatch is a finding for this probe.
  for(const [i,p] of measurements.return.pair.entries()){
    await step('点最近一对中的第 '+(i+1)+' 个标记中心',async()=>{
      await page.mouse.click(p.x,p.y);await page.mouse.move(5,5);await wait();
      const actual=await page.evaluate(()=>window.__spatialDebug.diagnose().readingSubjectRenderId);
      measurements['click'+i]={expected:p.id,actual,matched:actual===p.id};
      await writeFile(join(dir,'centres.json'),JSON.stringify(measurements,null,2));
    });
  }
}
