// From sw, after build: node tests/browser/overhead-journey.mjs /tmp/newton-overhead [wide|narrow]
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {comparePositions,newtonCase,runReader} from './reader-journey.mjs';

const {gravity,printing,halley,edition,otherBook,white,prism,newton,errata,optics}=newtonCase;
const layers=['discoveries','events','people','works'].map(id=>'four-layer:'+id);
const populations=[3,11,18,20];
const overhead='俯视',pyramid='逐层展开';
const current=frame=>frame.points.filter(p=>p.layer===frame.current);
const focus=frame=>({...frame,points:current(frame)});

// Expected names and populations come from the Newton file, independent of
// what the camera chose to show. Also check DOM labels outside the picking set.
function inspect(frame,level,subject,next){
  const {key}=frame;
  assert.equal(frame.mode,overhead,key);
  assert.equal(frame.current,layers[level],key);
  assert.equal(frame.selection,subject,key);
  assert.equal(current(frame).length,populations[level],key+' 当前层数量不对');
  const outside=frame.titles.filter(t=>t.layer!==frame.current);
  assert.deepEqual(outside.map(t=>t.name),next?[next]:[],key+' 下层标题不对');
  assert.equal(frame.links,next?1:0,key+' 只应引出一条向下路线');
  assert.equal(frame.segments?.length??0,0,key+' 俯视出现旧的来路线');
  for(const name of [subject,next].filter(Boolean)){
    const point=frame.points.find(p=>p.name===name);
    assert.ok(point?.inside&&point.title&&!point.clipped,key+' 画面无法辨认 '+name);
  }
  if(next){
    assert.equal(frame.readingLinks[0].fromRenderId,frame.subject,key);
    assert.equal(frame.readingLinks[0].toRenderId,outside[0].id,key);
    assert.equal(outside[0].layer,layers[level+1],key);
    const target=frame.points.find(p=>p.id===outside[0].id);
    const source=frame.points.find(p=>p.selected);
    assert.ok(target.y>source.y,key+' 向下路线的落点没有位于下方');
    assert.ok(Math.hypot(target.x-source.x,target.y-source.y)>26,key+' 两枚焦点光圈重叠');
  }
}

function checkScale(frame){
  // Compare the plane boundaries, not the extent of a sparse row of dots.
  const visible=frame.planes.filter(p=>layers.indexOf(p.id)>=layers.indexOf(frame.current));
  const span=p=>Math.max(...p.corners.map(c=>c.x))-Math.min(...p.corners.map(c=>c.x));
  for(let i=1;i<visible.length;i++){
    const a=visible[i-1],b=visible[i];
    assert.ok(b.worldWidth>a.worldWidth,frame.key+' 下层实际宽度没有增大');
    assert.ok(span(b)>span(a),frame.key+' 下层投影没有扩展');
  }
}

// A visible, blurred dot outside the clear top plane should behave as
// background, even when the cursor is exactly over its projected centre.
async function probeBackground(page,step,frame,dir){
  const {canvas,planes}=frame;
  const xs=planes[0].corners.map(p=>p.x),ys=planes[0].corners.map(p=>p.y);
  const dots=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes
    .filter(n=>n.kind==='record'&&n.screen.inFront).map(n=>({layer:n.layerId,id:n.renderId,...n.screen})));
  const clearance=({x,y})=>Math.max(Math.min(...xs)-x,x-Math.max(...xs),Math.min(...ys)-y,y-Math.max(...ys));
  const events=dots.filter(p=>p.layer===layers[1]&&
    p.x>15&&p.x<canvas.width-15&&p.y>70&&p.y<canvas.height-36);
  const dot=events.filter(p=>clearance(p)>15).sort((a,b)=>clearance(b)-clearance(a))[0];
  assert.ok(dot,'顶层外看不到下层的点位');

  // Sample one more event through the top plane. Avoid the horizontal
  // discovery links, their labels and all plane borders or neighbouring dots.
  const occupied=current(frame);
  const isolation=p=>Math.min(-clearance(p),...occupied.map(q=>Math.abs(q.y-p.y-canvas.top)),
    ...occupied.filter(q=>q.area).map(({area})=>Math.max(area.left-p.x-canvas.left,p.x+canvas.left-area.right,
      area.top-p.y-canvas.top,p.y+canvas.top-area.bottom)),
    ...dots.filter(q=>q!==p).map(q=>Math.hypot(q.x-p.x,q.y-p.y)));
  const inner=events.filter(p=>clearance(p)<-24&&isolation(p)>16).sort((a,b)=>isolation(b)-isolation(a))[0];
  assert.ok(inner,'找不到远离文字和其他点的下层虚影');
  const probes=[dot,inner].map(p=>({id:p.id,x:canvas.left+p.x,y:canvas.top+p.y}));
  const [{x,y}]=probes;
  // Inspect a saved screenshot rather than the material's intended opacity.
  // Average the centre and two concentric rings, in CSS pixels at DPR 1.
  const png=await readFile(join(dir,frame.img),'base64');
  // Detect a continuous horizontal rim at the top of the layout. A single
  // ghost or label does not affect a median over the middle two thirds.
  const top=canvas.top+Math.min(...ys);
  const left=canvas.left+planes[0].corners[0].x,right=canvas.left+planes[0].corners[1].x;
  const sample=await page.evaluate(async({png,probes,top,left,right})=>{
    const bytes=Uint8Array.from(atob(png),char=>char.charCodeAt(0));
    const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
    const ctx=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    const start=Math.round(left+(right-left)/6),width=Math.round(right-(right-left)/6)-start;
    const rows=ctx.getImageData(start,Math.round(top)-5,width,11).data;
    const light=i=>(rows[i*4]+rows[i*4+1]+rows[i*4+2])/3;
    const contrasts=Array.from({length:9},(_,row)=>{
      const differences=Array.from({length:width},(_,x)=>Math.abs(light(row*width+x)-light((row+2)*width+x)));
      return differences.sort((a,b)=>a-b)[Math.floor(width/2)];
    });
    const spots=probes.map(({x,y,id})=>{
      const left=Math.round(x)-15,top=Math.round(y)-15;
      const pixels=ctx.getImageData(left,top,30,30).data;
      const mean=(min,max)=>{
        let sum=0,n=0;
        for(let i=0;i<900;i++){
          const r=Math.hypot(i%30+left+.5-x,Math.floor(i/30)+top+.5-y);
          if(r<min||r>=max)continue;
          sum+=pixels[4*i]+pixels[4*i+1]+pixels[4*i+2];n+=3;
        }
        return sum/n;
      };
      return {id,x,y,center:mean(0,2.5),shoulder:mean(5,7),surround:mean(12,14)};
    });
    return {spots,contrasts};
  },{png,probes,top,left,right});
  [frame.blurProbe,frame.underGlassProbe]=sample.spots;
  frame.topEdgeContrast=Math.max(...sample.contrasts);
  assert.ok(frame.topEdgeContrast<5,'顶层出现连续的明暗分界');
  await step('hover-background',['hover','悬停模糊的下层点',x,y,dot.id],()=>page.mouse.move(x,y));
  await step('click-background',['click','点击同一处，不应误入下层',x,y,dot.id],()=>page.mouse.click(x,y));
}

await runReader(async({page,button,label,panel,frames,step,marker,press,down,zoom,dir})=>{
  async function pair(key){
    await press('pyramid-'+key,pyramid,'从侧面核对同一选择');
    await press('resume-'+key,overhead,'恢复俯视继续下探');
  }
  await press('overhead',overhead,'从塔顶观察三项发现');
  await probeBackground(page,step,frames.overhead,dir);
  await marker('gravity',gravity,true);
  await pair('gravity');
  await down('printing',printing);
  await pair('printing');

  // Select the actual marker at the end of a downward link. A single
  // click holds the current plane. Double-click to focus the destination.
  async function visitMarker(key,name){
    const before=Object.values(frames).at(-1);
    const landing=before.points.find(p=>p.name===name&&p.title&&p.inside);
    assert.ok(landing,'画布上找不到落点 '+name);
    await step(key+'-selection',['click','点选下层标记 '+name,landing.x,landing.y],
      ()=>page.mouse.click(landing.x,landing.y));
    const picked=frames[key+'-selection'];
    assert.equal(picked.selection,name);
    assert.equal(picked.current,before.current);
    assert.deepEqual(picked.camera,before.camera);
    const point=picked.points.find(p=>p.id===landing.id);
    assert.ok(point?.inside);
    await step(key+'-center',['dblclick','双击进入下层 '+name,point.x,point.y],
      ()=>page.mouse.dblclick(point.x,point.y));
    const next=frames[key+'-center'];
    assert.equal(next.current,landing.layer);
    assert.equal(next.selection,name);
    await press(key,'适配视图','恢复本层的完整取景');
  }
  await visitMarker('halley',halley);
  await pair('halley');
  const person=frames['resume-halley'].points.find(p=>p.selected);
  await zoom('descent','向下滚两格，中途停读',person.x,person.y);
  const wheel=['wheel','继续向下滚到初版',person.x,person.y,-110,0];
  const selected=label(edition).and(page.locator('[data-selected="true"]'));
  await step('edition',wheel,async()=>{
    await page.mouse.move(person.x,person.y);
    while(wheel[5]<8&&!await selected.isVisible()){
      await page.mouse.wheel(0,-110);wheel[5]++;
      await page.waitForTimeout(240);
    }
    await selected.waitFor();
  });
  assert.ok(await button('向下读').isDisabled(),'末层仍能向下');
  await pair('edition');
  await marker('other-book',otherBook);
  await press('back-edition','沿来路返回','先返回刚才选中的初版');
  await press('back-halley','沿来路返回','返回滚动前的哈雷');
  await down('edition-again',edition);
  await press('up-halley','沿来路返回','从初版沿来路回到哈雷');

  // Select a different topic from the full pyramid, preserve this selection
  // when moving overhead and use the real inspector to choose a second route.
  await press('overview-halley',pyramid,'回到四层总览');
  await marker('pyramid-white',white);
  await press('white',overhead,'从白光进入俯视');
  // Only an explicit route contributes a segment to the spatial trail.
  await down('prism',prism);
  await down('newton',newton);
  await step('hover-next',['hover','预看下一步','向下读'],()=>button('向下读').hover());
  await press('details','详情','查看牛顿的其他去向');
  const opticalLetter=button('前往 著作、书信与手稿 · '+optics);
  await step('hover-optics',['hover','悬停光学书信',optics],()=>opticalLetter.hover());
  await step('leave-optics',['move','移开鼠标，恢复勘误信'],()=>page.mouse.move(4,4));
  await step('choose-optics',['button','选择光学书信',optics],()=>opticalLetter.click());
  await press('optics','详情','收起详情，继续读书信');
  await press('back-newton','沿来路返回','返回牛顿');
  assert.equal(await button('详情').getAttribute('aria-expanded'),'false','同视图返回时不应重新打开刚收起的详情');
  await press('pyramid-newton',pyramid,'回看白光与牛顿之间的完整路线');

  await press('resume-newton',overhead,'恢复牛顿的俯视视点');
  await down('errata',errata);
  await press('edit','进入编辑','从选中的勘误信进入编辑工作区');
  await button('预览').waitFor();
  await panel.getByRole('heading',{name:errata,exact:true}).waitFor();
  assert.ok(await button('撤销').isDisabled(),'只读探索产生了撤销记录');
  assert.ok(!await button(overhead).isVisible());

  inspect(frames.overhead,0);
  inspect(frames['hover-background'],0);
  inspect(frames['click-background'],0);
  // Reject a blank deck or a sharp isolated dot without a soft shoulder.
  for(const {id,center,shoulder,surround} of [frames.overhead.blurProbe,frames.overhead.underGlassProbe]){
    assert.ok(center>shoulder+2&&shoulder>surround+2,'背景节点未形成可分辨的虚化光斑 '+id);
  }
  assert.deepEqual(current(frames.overhead).filter(p=>p.title&&!p.clipped).map(p=>p.name).sort(),
    [white,gravity,newtonCase.comet].sort());
  const stops=[['gravity',gravity,printing],['printing',printing,halley],['halley',halley,edition],['edition',edition]];
  for(const [i,[key,subject,next]] of stops.entries()){
    const view=frames['pyramid-'+key],restored=frames['resume-'+key];
    assert.equal(view.mode,pyramid);
    assert.equal(view.selection,subject);
    assert.equal(view.points.length,52);
    inspect(frames[key],i,subject,next);
    inspect(restored,i,subject,next);
    comparePositions(frames[key],restored);
    checkScale(frames[key]);
  }
  assert.deepEqual(frames.overhead.planes.map(p=>p.id),layers);
  checkScale(frames.overhead);
  inspect(frames.descent,2,halley,edition);
  const z=frames.descent.camera.target[2];
  assert.ok(frames.halley.camera.target[2]>z&&z>frames.edition.camera.target[2],'中途停读时镜头不在人物和著作之间');
  inspect(frames['other-book'],3,otherBook);
  inspect(frames['back-edition'],3,edition);
  comparePositions(frames.edition,frames['back-edition']);
  comparePositions(focus(frames.edition),focus(frames['other-book']));
  for(const key of ['back-halley','up-halley']){
    inspect(frames[key],2,halley,edition);
    comparePositions(frames.halley,frames[key]);
  }
  inspect(frames.white,0,white,prism);
  inspect(frames.prism,1,prism,newton);
  inspect(frames.newton,2,newton,errata);
  inspect(frames['hover-next'],2,newton,errata);
  inspect(frames['hover-optics'],2,newton,optics);
  inspect(frames['leave-optics'],2,newton,errata);
  assert.equal(frames['choose-optics'].selection,optics);
  inspect(frames.optics,3,optics);
  inspect(frames['back-newton'],2,newton,errata);
  comparePositions(frames.newton,frames['back-newton']);
  assert.equal(frames['pyramid-newton'].selection,newton);
  assert.deepEqual(frames['pyramid-newton'].trail,[white,prism]);
  inspect(frames.errata,3,errata);
  assert.ok(frames.edit.points.some(p=>p.id===frames.errata.subject&&p.style?.selected==='true'&&p.inside),
    '进入编辑后未保留勘误信的选中位置');
});
