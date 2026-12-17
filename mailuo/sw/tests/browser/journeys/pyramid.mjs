import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {readingMap,gravity,printing,halley} from './linked.mjs';

const newton='艾萨克·牛顿',edition='《原理》1687 初版',comets='《彗星概要》1705';
// Order and populations in the checked-in Newton view, independent of the renderer.
const layers=['discoveries','events','people','works'].map(name=>'four-layer:'+name);
const expectedCounts=[3,11,18,20];

// Canvas markers are WebGL instances, not DOM elements. Use the existing read-only
// frame diagnostics to measure their centres and line endpoints. Every selection
// and view change below goes through a real pointer event on the rendered UI.
function observe(canvas){
  const frame=window.__spatialDebug.diagnose();
  const bounds=canvas.getBoundingClientRect();
  const names=new Map([...document.querySelectorAll('.spatial-label')].map(el=>
    [el.dataset.renderId,el.querySelector('.spatial-label-text').textContent]));
  const records=frame.nodes.filter(n=>n.kind==='record');
  const points=records.map(n=>({
    id:n.renderId,name:names.get(n.renderId),layer:n.layerId,
    x:bounds.left+n.screen.x,y:bounds.top+n.screen.y,
    visible:n.screen.inFront&&n.frame?.visible&&n.frame.opacity>0,
  }));
  const positions=new Map(records.map(n=>[n.renderId,n.frame?.position]));
  const error=(id,xyz)=>Math.hypot(...xyz.map((v,i)=>v-positions.get(id)?.[i]));
  const links=frame.readingLinks.map(line=>({
    from:names.get(line.fromRenderId),to:names.get(line.toRenderId),
    error:Math.max(error(line.fromRenderId,line.from),error(line.toRenderId,line.to)),
  }));
  return {points,links,canvas:bounds.toJSON()};
}

export async function run(context){
  const {page,step,button,openProject,dir,width,height}=context;
  const {main,routes,selected,click,count,fullTitle}=readingMap(context);
  const canvas=main.locator('canvas:visible').first();
  const toolbar=main.getByRole('group',{name:'画布工具'});
  const status=main.getByLabel('画布状态',{exact:true});
  const people=routes.getByRole('group',{name:'人物',exact:true});
  const captures=[];
  async function measure(label,{mode='逐层展开',compare}={}){
    await toolbar.getByRole('button',{name:mode,exact:true,pressed:true}).waitFor();
    await count(52);
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await canvas.evaluate(observe);
    const controls=await toolbar.boundingBox(),footer=await status.boundingBox();
    const bands=layers.map(id=>{
      const items=frame.points.filter(n=>n.layer===id);
      const xs=items.map(n=>n.x),ys=items.map(n=>n.y);
      return {id,count:items.length,span:Math.max(...xs)-Math.min(...xs),top:Math.min(...ys),bottom:Math.max(...ys)};
    });
    const capture={label,mode,controls,footer,bands,...frame};
    if(compare){
      const previous=new Map(compare.points.map(p=>[p.id,p]));
      capture.reference=compare.label;
      capture.maxShift=Math.max(...frame.points.map(p=>{
        const q=previous.get(p.id);
        return q?Math.hypot(q.x-p.x,q.y-p.y):Infinity;
      }));
    }
    captures.push(capture);
    await writeFile(join(dir,'pyramid.json'),JSON.stringify({width,height,captures},null,2));
    console.log(label,'四层跨度',bands.map(b=>b.span.toFixed(1)),'最大位移',capture.maxShift);
    assert.equal(frame.points.length,52);
    assert.equal(new Set(frame.points.map(n=>n.id)).size,52);
    assert.deepEqual(bands.map(b=>b.count),expectedCounts);
    const {left,right,top,bottom}=frame.canvas;
    for(const p of frame.points){
      const r=7;
      assert.ok(p.visible&&p.x-r>=left&&p.x+r<=right&&p.y-r>=top&&p.y+r<=Math.min(bottom,footer.y),
        label+' 节点超出可见画布 '+p.name);
      assert.ok(p.x+r<=controls.x||p.x-r>=controls.x+controls.width||p.y+r<=controls.y||p.y-r>=controls.y+controls.height,
        label+' 工具遮住节点 '+p.name);
    }
    if(mode==='逐层展开'){
      for(let i=1;i<bands.length;i++){
        assert.ok(bands[i].span>bands[i-1].span,label+' 下层没有展开 '+bands[i].id);
        assert.ok(bands[i].top>bands[i-1].bottom,label+' 相邻层交叠 '+bands[i].id);
      }
    }else{
      assert.ok(bands[3].span<bands[0].span,'空间模式未恢复牛顿原有上宽下窄的取景');
    }
    if(compare)assert.ok(capture.maxShift<=1,label+' 相对「'+compare.label+'」发生位移 '+capture.maxShift);
    for(const link of frame.links)assert.ok(link.error<1e-4,label+' 阅读线未落在实际端点 '+link.to);
    return capture;
  }
  async function participants(frame,book,expected){
    const targets=people.getByRole('button',{name:/^前往 人物 · /});
    const names=frame.points.filter(p=>p.layer===layers[2]).map(p=>p.name);
    const connected=frame.links.filter(link=>link.from===book&&names.includes(link.to));
    assert.deepEqual(connected.map(link=>link.to).sort(),[...expected].sort(),'画布中书籍对应的人物不对');
    assert.deepEqual((await targets.allInnerTexts()).sort(),[...expected].sort(),'右栏人物与阅读路线不一致');
    for(const name of expected)await fullTitle(name,'reading-target');
  }
  async function switchTo(mode,compare){
    await button(mode,toolbar).click();
    await page.waitForTimeout(1200);
    await measure('切到'+mode,{mode,compare});
  }
  await openProject('newton');
  await count(3);
  const undo=await button('撤销').isEnabled();
  let start,departure,book,neighbour,fit,down;
  await step('从三项发现进入预览，四层默认逐层展开',async()=>{
    await button('预览').click();await count(52);
    await page.waitForTimeout(1200);
    start=await measure('预览首屏');
  });
  await step('切到空间，核对四层和原来的取景',()=>switchTo('空间'));
  await step('切回逐层展开，核对 52 个节点回到首屏原位',()=>switchTo('逐层展开',start));
  await step('在画布点引力，找到呈交与印刷决定',async()=>{
    await click(gravity,52);await fullTitle(printing,'reading-target');await measure(gravity);
  });
  await step('点呈交与印刷决定，找到哈雷',async()=>{
    await click(printing,52);await fullTitle(halley,'reading-target');await measure(printing);
  });
  await step('点哈雷，找到《原理》初版',async()=>{
    await click(halley,52);await fullTitle(edition,'reading-target');departure=await measure(halley);
  });
  await step('点初版，核对牛顿和哈雷两位人物',async()=>{
    await click(edition,52);
    book=await measure(edition);
    await participants(book,edition,[newton,halley]);
  });
  await step('悬停初版右侧同一排的方块，确认书名',async()=>{
    // Use the previous capture, never re-target a moving node after hovering.
    const here=book.points.find(p=>p.name===edition);
    neighbour=book.points.filter(p=>p.layer===here.layer&&p.x>here.x&&Math.abs(p.y-here.y)<2)
      .sort((a,b)=>a.x-b.x)[0];
    assert.ok(neighbour,'初版右侧同一排没有可选方块');
    await page.mouse.move(neighbour.x,neighbour.y);
    await fullTitle(comets,'hovered');
  });
  await step('点同一方块换到《彗星概要》，仅连哈雷且全部点位稳定',async()=>{
    await page.mouse.click(neighbour.x,neighbour.y);await page.mouse.move(7,105);
    await selected(comets,52);
    await participants(await measure(comets,{compare:book}),comets,[halley]);
  });
  await step('沿来路返回，先回到同层的《原理》初版',async()=>{
    await button('沿来路返回').click();await selected(edition,52);
    await measure('回到初版',{compare:book});
  });
  await step('再沿来路返回，恢复进入著作层前的哈雷',async()=>{
    await button('沿来路返回').click();await selected(halley,52);
    await measure('返回哈雷',{compare:departure});
  });
  await step('适配视图，四层仍展开且保留选择',async()=>{
    await button('适配视图').click();await selected(halley,52);
    fit=await measure('适配视图');
  });
  await step('点向下读，沿高亮路径进入初版，到底后停下',async()=>{
    await button('向下读').click();await selected(edition,52);
    assert.equal(await button('向下读').isEnabled(),false);
    // Selecting a square preserves the camera. An explicit step moves to
    // the layer's reading stop, which is not the single-click overview.
    down=await measure('向下读');
    assert.ok(down.bands[3].span>fit.bands[3].span,'明确向下读应当拉近著作层');
  });
  await step('点沿来路返回，回到人物层的哈雷',async()=>{
    await button('沿来路返回').click();await selected(halley,52);
    await measure('沿来路返回',{compare:fit});
  });
  await step('再次下探到同一初版，再沿来路回到刚才适配过的镜头',async()=>{
    await button('向下读').click();await selected(edition,52);
    await measure('再次下探',{compare:down});
    await button('沿来路返回').click();await selected(halley,52);
    await measure('再次上行',{compare:fit});
  });
  await step('返回编辑，核对原始图层和撤销状态',async()=>{
    await button('返回编辑').click();await count(3);await button('预览').waitFor();
    assert.equal(await button('撤销').isEnabled(),undo);
    assert.equal(await button('返回上一视点').isVisible(),false);
  });
}
