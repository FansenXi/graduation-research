// From sw, after build: node tests/browser/focus-roles.mjs /tmp/newton-roles [wide|narrow]
import assert from 'node:assert/strict';
import {newtonCase,runReader,comparePositions} from './reader-journey.mjs';

const {comet,sighting,halley,otherBook,errata}=newtonCase;
const printing='《原理》：写作与付印';
await runReader(async({page,step,point,down,press,frames})=>{
  const record=page.getByRole('region',{name:'记录内容'});
  const relation=page.getByRole('region',{name:'关系详情'});
  const labels=page.locator('[data-authored-edge-label]:visible');
  const roles=['写信人','收信人','书信','讨论著作','信中提及'].sort();
  async function inspect(key,expected){
    const frame=frames[key];
    frame.roles=(await labels.allInnerTexts()).sort();
    assert.deepEqual(frame.roles,expected,key+' 只能显示当前这组角色');
    if(key!=='intro')comparePositions(frames.printing,frame);
  }

  await point('comet',comet);
  await down('sighting',sighting);
  await point('prediction','1705 年预言彗星回归');
  await step('book',['click','读预言的出处'],()=>
    record.getByRole('button',{name:'前往 著作、书信与手稿 · '+otherBook,exact:true}).click());
  await step('publication',['click','在另一视图读同一本书'],()=>
    record.getByRole('button',{name:'在「从观测到出版」中查看 · 开卷导览',exact:true}).click());
  await point('intro',halley);
  assert.equal(frames.intro.points.length,10);
  await inspect('intro',[]);
  await point('printing',halley+' · '+printing);
  assert.equal(frames.printing.points.length,13);
  await inspect('printing',[]);

  // The errata letter has just one spoke. Measure its endpoints in the live
  // projection, then move the pointer on that line, without an input probe.
  const {canvas,points}=frames.printing;
  const letter=points.find(p=>p.name===errata&&p.inside);
  const hub=await page.evaluate(()=>window.__spatialDebug.diagnose().nodes.find(n=>
    n.kind==='aggregate'&&n.frame?.visible&&n.renderId.includes('relation-display:principia:errata-1686'))?.screen);
  assert.ok(hub&&letter,'未找到勘误信的分支');
  const x=letter.x*.74+(canvas.left+hub.x)*.26,y=letter.y*.74+(canvas.top+hub.y)*.26;
  const hover=key=>step(key,['hover','沿勘误信的连线找出通信角色',x,y],()=>page.mouse.move(x,y));
  await hover('preview');
  await inspect('preview',roles);
  assert.ok(!await relation.isVisible());
  await step('leave',['move','移开指针，回到哈雷的全部关系'],()=>page.mouse.move(4,4));
  await inspect('leave',[]);
  await hover('second');
  await press('pin','书信','点击角色，移走鼠标后仍能核对这封信的全部参与者');
  await inspect('pin',roles);
  for(const name of [errata,halley,'Paget（信中提及）']){
    assert.ok(await relation.getByRole('button',{name,exact:true}).isVisible(),'通信参与者不符 '+name);
  }
});
