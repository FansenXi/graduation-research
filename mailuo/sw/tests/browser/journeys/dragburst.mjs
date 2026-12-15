// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs dragburst /tmp/drag-burst 1440
// Hold the first position request before it reaches the service. A second gesture must
// start at that pending position and remain visible throughout publication.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';
import {download,settle} from '../authoring/files.mjs';
import {gravity,readingMap} from './linked.mjs';

export async function run(ctx){
  const {page,step,button,openProject,dir,width}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),copy=join(dir,'牛顿连续拖动.mlproj');
  await writeFile(copy,bytes,{flag:'wx'});
  const {workspace,manifest}=await decodeProject(bytes);
  const id=workspace.records.find(r=>r.fields.name===gravity).id;
  const display=w=>w.views.find(v=>v.id===manifest.defaultViewId).authoredDisplay;
  const target=w=>display(w).nodeDisplays.find(n=>n.entityId===id);
  const displayId=target(workspace).id;
  const other=w=>display(w).nodeDisplays.filter(n=>n.id!==displayId);
  const {count,fullTitle}=readingMap(ctx);
  const [x,y]=width===1024?[472,345]:[684,411];
  const path=[[0,0],[36,70],[72,-8]];
  const report={id,path,requests:[],checks:[]};
  const positions=()=>page.evaluate(()=>window.__spatialDebug.diagnose().nodes
    .filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>({id:n.entityId,x:n.screen.x,y:n.screen.y})));
  await openProject(copy);
  await step('悬停引力节点，记录三个发现的初始位置并点移动',async()=>{
    await count(3);await page.mouse.move(x,y);await fullTitle(gravity,'hovered');
    await button('移动').click();await settle(page);
    report.initial=await positions();assert.equal(report.initial.length,3);
  });
  const origin=report.initial.find(n=>n.id===id);
  async function drag(i){
    const [a,b]=path[i-1],[c,d]=path[i];
    await page.mouse.move(x+a,y+b);await page.mouse.down();
    await page.mouse.move(x+c,y+d,{steps:16});await page.mouse.up();
  }
  async function check(i,stage,timeout=30000){
    const [dx,dy]=path[i];
    await page.waitForFunction(({id,x,y})=>{
      const n=window.__spatialDebug?.diagnose()?.nodes.find(n=>n.entityId===id&&n.frame?.visible);
      return n&&Math.hypot(n.screen.x-x,n.screen.y-y)<3;
    },{id,x:origin.x+dx,y:origin.y+dy},{timeout});
    const current=await positions();
    report.checks.push({stage,i,current});
    assert.equal(current.length,3);
    for(const n of report.initial){
      const now=current.find(t=>t.id===n.id);
      assert.ok(Math.hypot(now.x-n.x-(n.id===id?dx:0),now.y-n.y-(n.id===id?dy:0))<3,
        stage+' 的位置有偏差 '+n.id);
    }
  }
  const ready=()=>page.getByRole('button',{name:'下载副本',exact:true,disabled:false}).waitFor();
  const saved=[];
  async function verify(i,name){
    await check(i,name);await ready();
    const w=await download(ctx,name);await button('关闭项目文件').click();
    assert.deepEqual(other(w),other(workspace));
    for(const field of ['records','relations','sources'])assert.deepEqual(w[field],workspace[field]);
    for(const field of ['transitions','relationDisplays'])assert.deepEqual(display(w)[field],display(workspace)[field]);
    assert.equal(target(w).id,target(workspace).id);
    const expected=i?report.requests.filter(r=>r.kind==='commit')[i-1]:null;
    if(i)assert.ok(expected);
    if(expected){
      const {point,delta}=expected;
      assert.deepEqual(target(w).position,{x:point.x+delta.x,y:point.y+delta.y});
      assert.notDeepEqual(target(w).position,target(workspace).position);
    }else assert.deepEqual(w,workspace);
    if(saved[i])assert.deepEqual(w,saved[i]);
    else saved[i]=w;
  }
  const pattern='**/*-position-offset';
  let release,first=true;
  const gate=new Promise(resolve=>{release=resolve;});
  const onRequest=request=>{
    const kind=request.url().match(/\/(preview|commit)-position-offset$/)?.[1];
    if(!kind)return;
    const {expectedRevision,requestId,intent,direct,expectedWorkspaceSha256}=request.postDataJSON();
    report.requests.push({kind,direct,expectedWorkspaceSha256,revision:expectedRevision,requestId,point:intent.items[0].position,delta:intent.delta});
  };
  page.on('request',onRequest);
  await page.route(pattern,async route=>{
    if(first){first=false;await gate;}
    await route.continue();
  });
  try{
    await step('暂扣首次位置请求，将引力拖至右下方',async()=>{
      await Promise.all([page.waitForRequest(pattern),drag(1)]);
      await check(1,'暂扣首笔',3000);
      assert.equal(report.requests.length,1);
    });
    await step('保持首次请求待处理，从预览落点继续向右上方拖动',async()=>{
      await drag(2);await check(2,'连续拖动',3000);
      assert.equal(report.requests.length,1,'第一笔未确认前只能保留下一笔的画布预览');
      await page.evaluate(id=>{
        const trace=window.__dragBurst={frames:[],active:true};
        const sample=()=>{
          if(!trace.active)return;
          const n=window.__spatialDebug?.diagnose()?.nodes.find(n=>n.entityId===id&&n.frame?.visible);
          trace.frames.push(n?{x:n.screen.x,y:n.screen.y}:null);
          requestAnimationFrame(sample);
        };
        sample();
      },id);
    });
    await step('放行第一笔，确认依次提交且引力没有回跳',async()=>{
      assert.equal(report.requests.length,1);
      const revision=report.requests[0].revision;
      const second=page.waitForResponse(r=>r.url().endsWith('/commit-position-offset')&&
        r.request().postDataJSON().expectedRevision===revision+1,{timeout:30000});
      release();assert.equal((await second).status(),200);
      await ready();await settle(page);
      report.frames=await page.evaluate(()=>{window.__dragBurst.active=false;return window.__dragBurst.frames;});
      const [dx,dy]=path[2];
      assert.ok(report.frames.length&&report.frames.every(p=>p&&Math.hypot(p.x-origin.x-dx,p.y-origin.y-dy)<3),
        '放行后节点应持续停留在最后的落点');
      const commits=report.requests.filter(r=>r.kind==='commit');
      assert.equal(commits.length,2);
      const [a,b]=commits;
      const expected=[];
      for(const [i,commit] of commits.entries()){
        const required=i?process.env.MAILUO_REQUIRE_DIRECT_OFFSET:process.env.MAILUO_REQUIRE_DIRECT_OFFSET_FREEZE;
        if(required==='1')assert.equal(commit.direct,true);
        if(commit.direct===true)assert.match(commit.expectedWorkspaceSha256,/^[a-f0-9]{64}$/);
        else expected.push(['preview',revision+i,commit.requestId]);
        expected.push(['commit',revision+i,commit.requestId]);
      }
      assert.deepEqual(report.requests.map(r=>[r.kind,r.revision,r.requestId]),expected);
      assert.notEqual(a.requestId,b.requestId);
      assert.deepEqual(a.point,target(workspace).position);
      assert.deepEqual(b.point,{x:a.point.x+a.delta.x,y:a.point.y+a.delta.y});
      await button('选择').click();await verify(2,'两次移动后');
    });
    for(const [action,i] of [['撤销',1],['撤销',0],['重做',1],['重做',2]]){
      await step(action+'至第 '+i+' 个落点，下载核对位置和其余内容',async()=>{
        await button(action).click();await verify(i,action+'至'+i);
        assert.equal(await button('撤销').isEnabled(),i>0);
        assert.equal(await button('重做').isEnabled(),i<2);
      });
    }
  }finally{
    release();await page.unrouteAll({behavior:'wait'});page.off('request',onRequest);
    await writeFile(join(dir,'dragburst.json'),JSON.stringify(report,null,2));
    assert.deepEqual(await readFile(file),bytes);assert.deepEqual(await readFile(copy),bytes);
  }
}
