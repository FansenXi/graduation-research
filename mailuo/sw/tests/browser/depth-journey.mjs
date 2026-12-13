// From sw, after build: node tests/browser/depth-journey.mjs /tmp/newton-depth [wide|narrow]
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {runReader,newtonCase,comparePositions} from './reader-journey.mjs';

const {gravity,printing,halley,edition}=newtonCase;
const moon=JSON.stringify(['node-display','view:three-discoveries','four:works:r-moon']);

// Observe the camera and one ordinary, non-destination book during the actual
// gesture. Foreground visibility is a picking flag, not the blurred image.
// Read a small patch from the rendered canvas separately. No camera writes.
function startTrace(id){
  const canvas=document.querySelector('.spatial-canvas-host canvas');
  const gl=canvas.getContext('webgl2');
  const samples=[],rgba=new Uint8Array(48*48*4);
  const start=performance.now();
  let request;
  function tick(){
    const {camera}=window.__spatialDebug.snapshot();
    const d=window.__spatialDebug.diagnose();
    const record=d.nodes.find(n=>n.renderId===id);
    if(record&&Number.isFinite(camera?.readingDepth)){
      const {x,y}=record.screen;
      const row={ms:performance.now()-start,readingDepth:camera.readingDepth,current:d.readingLayerId,
        x,y,foreground:record.frame?.visible,opacity:record.frame?.opacity,label:record.labelVisible};
      if(d.readingPlanes?.some(p=>p.optics)){
        row.optics=d.readingPlanes.map(({id,optics})=>({id,...optics}));
      }
      // Render buffer coordinates use a bottom-left origin and can differ
      // from CSS coordinates. Keep missing readbacks distinct from black.
      if(gl){
        const sx=canvas.width/canvas.clientWidth,sy=canvas.height/canvas.clientHeight;
        const cx=x*sx,cy=canvas.height-y*sy,left=Math.round(cx)-24,bottom=Math.round(cy)-24;
        gl.readPixels(left,bottom,48,48,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
        let center=0,mid=0,outer=0,n=0,m=0,t=0;
        for(let i=0;i<48*48;i++){
          if(!rgba[4*i+3])continue;
          const r=Math.hypot((i%48+left+.5-cx)/sx,(Math.floor(i/48)+bottom+.5-cy)/sy);
          const light=(rgba[4*i]+rgba[4*i+1]+rgba[4*i+2])/3;
          if(r<2.5){center+=light;n++;}
          if(r>=6&&r<8){mid+=light;m++;}
          if(r>=19&&r<22){outer+=light;t++;}
        }
        if(n&&m&&t)row.light={center:center/n,mid:mid/m,outer:outer/t};
      }
      samples.push(row);
    }
    request=requestAnimationFrame(tick);
  }
  request=requestAnimationFrame(tick);
  return ()=>{cancelAnimationFrame(request);return samples;};
}

await runReader(async({page,button,label,frames,step,marker,press,down,zoom,dir})=>{
  const markers={},motion={};
  async function record(key,action,subject,next){
    const trace=key==='top'?null:await page.evaluateHandle(startTrace,moon);
    try{await action();}
    finally{
      if(trace){
        motion[key]=await trace.evaluate(stop=>stop());
        await trace.dispose();
        await writeFile(join(dir,'motion.json'),JSON.stringify(motion,null,2));
      }
    }
    markers[key]=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
      .filter(n=>n.kind==='record').map(n=>({id:n.renderId,layer:n.layerId,...n.screen})));
    await writeFile(join(dir,'markers.json'),JSON.stringify(markers,null,2));
    const f=frames[key];
    assert.equal(markers[key].length,52,key);
    assert.equal(f.mode,'俯视',key);
    assert.equal(f.selection,subject,key);
    assert.ok(Number.isFinite(f.camera.readingDepth),key);
    assert.equal(f.links,next?1:0,key);
    assert.deepEqual(f.titles.filter(t=>t.layer!==f.current).map(t=>t.name),next?[next]:[],key);
    for(const name of [subject,next].filter(Boolean)){
      const p=f.points.find(n=>n.name===name);
      assert.ok(p?.inside&&p.title&&!p.clipped,key+' '+name);
    }
  }
  await record('top',()=>press('top','俯视','切换到俯视'));
  await record('gravity',()=>marker('gravity',gravity,true),gravity,printing);
  const g=frames.gravity.points.find(p=>p.selected);
  await record('part',()=>zoom('part','向里滚两格停读',g.x,g.y),gravity,printing);
  await record('printing',()=>down('printing',printing),printing,halley);
  const h=frames.printing.points.find(p=>p.name===halley);
  await record('halley',()=>step('halley',['click','点画布里的哈雷',h.x,h.y],
    ()=>page.mouse.click(h.x,h.y)),halley,edition);
  const person=frames.halley.points.find(p=>p.selected);
  await record('descent',()=>zoom('descent','向里滚两格停读',person.x,person.y),halley,edition);
  const wheel=['wheel','继续滚到初版',person.x,person.y,-110,0];
  await record('edition',()=>step('edition',wheel,async()=>{
    const selected=label(edition).and(page.locator('[data-selected="true"]'));
    await page.mouse.move(person.x,person.y);
    while(wheel[5]<8&&!await selected.isVisible()){
      await page.mouse.wheel(0,-110);wheel[5]++;
      await page.waitForTimeout(240);
    }
    await selected.waitFor();
  }),edition);
  assert.ok(await button('向下读').isDisabled());
  assert.equal(frames.edition.points.find(p=>p.id===moon)?.name,'月球位置资料');
  await record('return',()=>press('return','返回上一视点','回到停读前的哈雷'),halley,edition);
  comparePositions(frames.halley,frames.return);
  const depth=k=>frames[k].camera.readingDepth;
  assert.equal(depth('return'),depth('halley'));
  for(const [a,b,c] of [['gravity','part','printing'],['halley','descent','edition']]){
    assert.ok(depth(a)>depth(b)&&depth(b)>depth(c),b+' 应在两层之间');
    assert.ok(motion[b].some(s=>s.readingDepth<depth(a)&&s.readingDepth>depth(b)),
      b+' 没有采到滚动途中的焦深');
  }
});
