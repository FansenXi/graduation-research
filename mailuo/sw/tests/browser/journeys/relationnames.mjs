import assert from 'node:assert/strict';
import {assertMarkClearance} from './linkpairs.mjs';
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {encodeProject} from '../../../dist/project-files/src/index.js';

// Three independent binary relations share one participant. The first two
// use ordinary relations; the third carries one explicit semantic assertion.
function workspace(){
  const points=[['a','中心',0,0],['b','甲',-220,-130],['c','乙',230,-130],
    ['d','丙',0,220],['e','丁',-260,160],['f','戊',260,160]];
  const definitions=[['consults','咨询','b'],['supports','协助','c'],['reviews','审阅','d']];
  const roles={source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}};
  const relationTypes=definitions.map(([id,label])=>({id:`type:${id}`,version:1,label,roles,
    fields:[{id:'description',label:'说明',dataType:'text'}]}));
  const relations=definitions.map(([id,label,target],index)=>{
    const relation={id:`relation:${id}`,typeId:`type:${id}`,schemaVersion:1,
      roles:{source:['a'],target:[target]},fields:{description:`${label}关系的独立说明`}};
    if(index===2)relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,
      sourceRelationIds:[relation.id],fusionSeed:1,items:[{id:`semantic:${id}`,relationTypeId:relation.typeId,
        schemaVersion:1,roles:relation.roles,fields:relation.fields}]};
    return relation;
  });
  const displays=definitions.map(([id,,target],index)=>({id:`display:${id}`,relationId:`relation:${id}`,
    layerId:'layer:one',branches:[['source','a'],['target',target]].map(([role,participant])=>({
      id:`branch:${id}:${role}`,role,participantId:participant,nodeDisplayId:`node:${participant}`,
      ...(index===2?{semanticId:`semantic:${id}`}:{})}))}));
  return {format:'mailuo-workspace',formatVersion:'0.5.3',id:'qa:relation-names',
    exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:[{id:'type:topic',version:1,label:'主题',fields:[{id:'name',label:'名称',dataType:'string',required:true}]}],relationTypes},
    records:points.map(([id,name])=>({id,typeId:'type:topic',schemaVersion:1,fields:{name}})),relations,sources:[],
    views:[{id:'view:one',label:'关系图',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,
      layers:[{id:'layer:one',name:'主题',visible:true}],
      nodeDisplays:points.map(([id,,x,y])=>({id:`node:${id}`,entityId:id,layerId:'layer:one',position:{x,y},fixed:true})),
      relationDisplays:displays}}]};
}

const overlaps=(a,b)=>a.x<b.x+b.width&&a.x+a.width>b.x&&a.y<b.y+b.height&&a.y+a.height>b.y;

export async function run({page,step,button,openProject,dir}){
  const ws=workspace(),raw=Buffer.from(JSON.stringify(ws));
  const path=join(dir,'relation-names.mlproj');
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:ws.id,name:'关系名称',
    resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}]},
    resources:new Map([['workspace.json',raw]])});
  await writeFile(path,bytes);
  await openProject(path);

  const names=['咨询','协助','审阅'];
  const captions=page.locator('button[data-authored-edge-label][data-relation-caption]:visible');
  await step('首屏显示各关系名称并避让主题和其他名称',async()=>{
    await page.waitForFunction(expected=>{
      const labels=[...document.querySelectorAll('button[data-authored-edge-label][data-relation-caption]')]
        .filter(el=>{const r=el.getBoundingClientRect();return getComputedStyle(el).visibility==='visible'&&r.width>0&&r.height>0;});
      return expected.every(name=>labels.filter(el=>el.textContent?.trim()===name).length===1);
    },names);
    assert.equal(await captions.count(),names.length,'每条关系显示一个名称');
    const titleRects=await page.locator('.spatial-label[data-kind="record"]:visible').evaluateAll(els=>els.map(el=>{
      const r=el.getBoundingClientRect();return {name:el.textContent?.trim(),x:r.x,y:r.y,width:r.width,height:r.height};
    }));
    assert.ok(titleRects.length>=3,'需要可见的主题标题才能检查避让');
    const rects=[];
    for(const name of names){
      const label=captions.filter({hasText:name});
      assert.equal(await label.count(),1,`${name}应恰有一个名称`);
      assert.equal((await label.innerText()).trim(),name,'名称应使用关系类型名');
      const rect=await label.boundingBox();assert.ok(rect,`${name}应可见`);
      for(const title of titleRects)assert.ok(!overlaps(rect,title),`${name}遮挡主题 ${title.name}`);
      for(const other of rects)assert.ok(!overlaps(rect,other.rect),`${name}与${other.name}重叠`);
      rects.push({name,rect});
    }
  });

  await step('静止画面可按标记配对三条关系和共用主题',async()=>{
    const actual=await captions.evaluateAll(labels=>{
      const titles=new Map([...document.querySelectorAll('.spatial-label[data-visible="true"]')]
        .map(el=>[el.dataset.renderId,el.querySelector('.spatial-label-text')?.textContent]));
      return labels.map(label=>{
        const key=label.querySelector('[data-link-mark]')?.dataset.linkMark;
        const ends=[...document.querySelectorAll('[data-link-end]')].filter(el=>el.dataset.linkMark===key);
        return {key,name:label.innerText,participants:ends.map(el=>titles.get(el.dataset.linkEnd)).sort()};
      });
    });
    assert.equal(new Set(actual.map(a=>a.key)).size,3);
    for(const [i,name] of names.entries()){
      const link=actual.find(a=>a.name===name);
      assert.ok(link?.key);
      assert.deepEqual(link.participants,['中心',['甲','乙','丙'][i]].sort());
    }
    await assertMarkClearance(page);
    assert.equal(await page.locator('[data-relation-endpoints]:visible').count(),0);
  });

  await step('悬停标出同一条关系的两端，移开后恢复',async()=>{
    const label=captions.filter({hasText:'咨询'});
    await label.hover();
    const tip=page.locator('[data-relation-endpoints]');
    await tip.waitFor();
    assert.deepEqual((await tip.innerText()).split('\n').sort(),['中心','甲'].sort());
    assert.equal(await page.locator('[data-relation-trace]').getAttribute('data-relation-trace'),
      await label.getAttribute('data-relation-caption'));
    const tipRect=await tip.boundingBox();
    for(const box of await page.locator('.spatial-label:visible,[data-relation-caption]:visible').evaluateAll(
      els=>els.map(el=>el.getBoundingClientRect().toJSON()))){
      assert.ok(!overlaps(box,tipRect),'悬停提示不应遮挡标题或关系名称');
    }
    assert.equal(await page.getByRole('region',{name:'关系详情'}).count(),0);
    await page.mouse.move(5,5);
    await tip.waitFor({state:'hidden'});
  });

  await step('沿线立即追踪，停留显示双方，移开不改变选择',async()=>{
    const {nodes}=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const centre=nodes.find(n=>n.kind==='record'&&n.entityId==='a').screen;
    const target=nodes.find(n=>n.kind==='record'&&n.entityId==='b').screen;
    const host=await page.locator('[data-authored-edge-labels]').boundingBox();
    await page.mouse.move(host.x+centre.x*.3+target.x*.7,host.y+centre.y*.3+target.y*.7);
    const lit=captions.and(page.locator('[data-traced]'));
    await lit.waitFor();
    assert.equal(await lit.innerText(),'咨询');
    assert.equal(await page.locator('.spatial-label[data-traced]').count(),2);
    const hint=page.locator('[data-relation-endpoints]');
    await hint.waitFor();
    assert.deepEqual((await hint.innerText()).split('\n').sort(),['中心','甲'].sort());
    assert.equal(await page.getByRole('region',{name:'关系详情'}).count(),0);
    await page.mouse.move(5,5);
    await lit.waitFor({state:'hidden'});
    await hint.waitFor({state:'hidden'});
  });

  for(const name of names)await step(`点击${name}名称查看对应关系`,async()=>{
    await captions.filter({hasText:name}).click();
    const details=page.getByRole('region',{name:'关系详情'});
    await details.getByText(`${name}关系的独立说明`,{exact:true}).waitFor();
    for(const other of names.filter(item=>item!==name))
      assert.equal(await details.getByText(`${other}关系的独立说明`,{exact:true}).count(),0,'详情应属于点击的关系');
    await button('关闭关系详情').click();
  });
}
