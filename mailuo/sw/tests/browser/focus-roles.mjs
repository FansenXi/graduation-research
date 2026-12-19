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
  async function inspect(key,expected,reference=frames.printing){
    const frame=frames[key];
    frame.roles=(await labels.allInnerTexts()).sort();
    assert.deepEqual(frame.roles,expected,key+' 只能显示当前这组角色');
    if(reference)comparePositions(reference,frame);
    assert.equal(await page.locator('[data-link-mark]:visible').count(),0,'多方通信不应被标为二元配对');
  }

  await point('comet',comet);
  await down('sighting',sighting);
  await point('prediction','1705 年预言彗星回归');
  await press('read','读正文','打开预言正文');
  await step('book',['click','读预言的出处'],()=>
    record.getByRole('button',{name:'前往 著作、书信与手稿 · '+otherBook,exact:true}).click());
  await step('publication',['click','在另一视图读同一本书'],()=>
    record.getByRole('button',{name:'在「从观测到出版」中查看 · 开卷导览',exact:true}).click());
  // Changing views keeps the previous book as the centre of focus.
  // Select Halley first and refocus the canvas around his own connections.
  await point('halley',halley);
  await press('all','全图','展开各层');
  await press('intro','聚焦','聚焦哈雷');
  assert.equal(frames.intro.points.length,10);
  await inspect('intro',[]);
  const introHover=await letterBranch(frames.intro,'overview');
  await introHover('intro-roles');
  await inspect('intro-roles',roles.filter(r=>r!=='信中提及'),frames.intro);
  await step('intro-away',['move','移出勘误信分支'],()=>page.mouse.move(4,4));
  await inspect('intro-away',[],frames.intro);
  await step('printing',['click','在写作与付印中查看哈雷'],()=>
    record.getByRole('button',{name:'前往 '+printing+' · '+halley,exact:true}).click());
  assert.equal(frames.printing.points.length,13);
  await inspect('printing',[]);

  // The errata letter has just one spoke. Measure its endpoints in the live
  // projection, then move the pointer on that line, without an input probe.
  async function letterBranch({canvas,points},layer){
    const letter=points.find(p=>p.name===errata&&p.inside);
    const hub=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>
      n.kind==='aggregate'&&n.frame?.visible&&n.renderId.includes(id))?.screen,'relation-display:'+layer+':errata-1686');
    assert.ok(hub&&letter,'未找到勘误信的分支');
    const x=letter.x*.74+(canvas.left+hub.x)*.26,y=letter.y*.74+(canvas.top+hub.y)*.26;
    return key=>step(key,['hover','沿勘误信的连线找出通信角色',x,y],()=>page.mouse.move(x,y));
  }
  const hover=await letterBranch(frames.printing,'principia');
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
