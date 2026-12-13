import assert from 'node:assert/strict';
import {PerspectiveCamera,Vector3} from 'three';
import {readingMap,gravity} from './linked.mjs';

// Pick the point where the drawn curve crosses the upper quarter of the
// people band. The camera and canvas change with the available dock width.
// Calibrate the projection from both measured endpoints, never a hit probe.
async function curveSample(page,edition){
  const {camera,link,a,b,people,rect}=await page.locator('.spatial-canvas-host canvas:visible').first().evaluate((canvas,title)=>{
    const debug=window.__spatialDebug,frame=debug.diagnose();
    const target=[...document.querySelectorAll('.spatial-label')].find(el=>
      el.querySelector('.spatial-label-text')?.textContent===title)?.dataset.renderId;
    const link=frame.readingLinks.find(l=>l.fromRenderId===frame.readingSubjectRenderId&&l.toRenderId===target);
    const centre=id=>frame.nodes.find(n=>n.renderId===id)?.screen;
    const people=frame.nodes.filter(n=>n.layerId==='four-layer:people'&&n.kind==='record').map(n=>n.screen.y);
    return {camera:debug.snapshot().camera,link,a:centre(frame.readingSubjectRenderId),b:centre(target),
      people,rect:canvas.getBoundingClientRect().toJSON()};
  },edition);
  assert.ok(link?.via?.length,'引力到初版没有可点的弯线');
  assert.equal(people.length,18);
  const eye=new PerspectiveCamera();
  eye.position.set(...camera.position);
  eye.lookAt(...camera.target);
  const project=xyz=>{
    const {x,y,z}=eye.worldToLocal(new Vector3(...xyz));
    return {x:-x/z,y:y/z};
  };
  const start=project(link.from),end=project(link.to);
  const focal=(b.y-a.y)/(end.y-start.y);
  const via=link.via.map(project).map(p=>({x:a.x+focal*(p.x-start.x),y:a.y+focal*(p.y-start.y)}));
  const line=[a,...via,b];
  const y=Math.min(...people)+.25*(Math.max(...people)-Math.min(...people));
  const i=line.findIndex(p=>p.y>=y);
  assert.ok(i>0,'人物层与阅读线未相交');
  const u=line[i-1],v=line[i];
  const x=u.x+(v.x-u.x)*(y-u.y)/(v.y-u.y);
  const gap=Math.abs((x-a.x)*(b.y-a.y)-(y-a.y)*(b.x-a.x))/Math.hypot(b.y-a.y,b.x-a.x);
  assert.ok(gap>7,'点击位置也会命中直线，不能验证弯线拾取');
  console.log('弯线取样',{x:x+rect.left,y:y+rect.top,gap});
  return [x+rect.left,y+rect.top];
}

export async function run(context){
  const {page,button,step,openProject}=context;
  const {click,count,heading}=readingMap(context);
  const edition='《原理》1687 初版';
  await openProject('newton');
  await step('在逐层预览中点引力，找到直达初版的弯线',async()=>{
    await button('预览').click();await count(52);await page.waitForTimeout(1200);
    await click(gravity,52);
  });
  await step('在人物层内沿弯线点击，打开通往初版的阅读路线',async()=>{
    const [x,y]=await curveSample(page,edition);
    await page.mouse.move(x,y);await page.waitForTimeout(300);
    await page.mouse.click(x,y);await page.mouse.move(7,105);
    await button('前往 著作、书信与手稿 · '+edition,page.getByRole('region',{name:'阅读路线'})).waitFor();
    assert.equal(await page.getByText('选择关系线',{exact:true}).isVisible(),false);
  });
  await step('从阅读路线前往初版，按返回恢复引力',async()=>{
    await button('前往 著作、书信与手稿 · '+edition,page.getByRole('region',{name:'阅读路线'})).click();
    await heading(edition).waitFor();await page.waitForTimeout(1050);
    await button('返回上一视点').click();await heading(gravity).waitFor();await page.waitForTimeout(1050);
  });
}
