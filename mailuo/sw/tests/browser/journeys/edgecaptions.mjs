import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {encodeProject,decodeProject} from '../../../dist/project-files/src/index.js';
import {inspectLayer} from '../authoring/geometry.mjs';

export const run=ctx=>scenario(ctx,false);
export async function scenario({page,step,button,openProject,dir},reuse){
  const w=JSON.parse(await readFile(new URL('../../fixtures/record-fusion-independent-v3.json',import.meta.url)));
  if(reuse)w.schema.relationTypes.push({id:'relation.existing',version:1,label:'共同负责',roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields:[{id:'description',label:'说明',dataType:'text'}]});
  w.id='caption-regression';w.relations=w.relations.filter(r=>r.id!=='rel:other');
  for(const v of w.views)v.authoredDisplay.relationDisplays=v.authoredDisplay.relationDisplays.filter(d=>d.relationId!=='rel:other');
  const bytes=Buffer.from(JSON.stringify(w)),hash=createHash('sha256').update(bytes).digest('hex');
  const path=join(dir,'input.mlproj');
  await writeFile(path,await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:w.id,name:'连线标题',resources:[{kind:'workspace',path:'workspace.json',size:bytes.length,sha256:hash}]},resources:new Map([['workspace.json',bytes]])}));
  await openProject(path);
  async function pick(id){
    const rid=JSON.stringify(['node-display','view:one',id]);
    await page.waitForFunction(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.renderId===id&&n.screen.inFront&&n.frame?.weight>.99),rid);
    const node=await page.evaluate(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id),rid);
    const box=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.click(box.x+node.screen.x,box.y+node.screen.y);
  }
  await step('选中起点，创建并命名连线',async()=>{
    await pick('da');await button('连线').click();await pick('dc');
    const dialog=page.getByRole('dialog',{name:'命名连线'});await dialog.waitFor();
    const input=dialog.getByLabel('连线名称');assert.equal(await input.evaluate(el=>document.activeElement===el),true);
    if(reuse){await dialog.getByText('选择已有名称').click();await dialog.getByLabel('语义类型').selectOption('relation.existing');
      assert.equal(await dialog.getByLabel('角色分配').inputValue(),'0');}
    else await input.fill('共同负责');
    if(!reuse)await dialog.getByText('说明与来源').click();
    await dialog.getByLabel('说明',{exact:true}).fill('共同布置茶席');
    await button('保存名称',dialog).click();await dialog.waitFor({state:'hidden'});
    await button('退出连线').click();
  });
  const title=page.locator('[data-authored-edge-label]').filter({hasText:'共同负责'});
  await step('空白处取消选择后，名称仍贴近自己的线',async()=>{
    const canvas=await page.locator('.spatial-canvas-host canvas').first().boundingBox();
    await page.mouse.click(canvas.x+30,canvas.y+canvas.height-30);
    await page.waitForTimeout(800);await title.first().waitFor({state:'visible'});
    assert.equal(await title.filter({visible:true}).count(),1);
    await page.mouse.move(canvas.x+canvas.width/2,canvas.y+canvas.height/2);await page.mouse.wheel(0,180);
    await page.waitForTimeout(700);await title.first().waitFor({state:'visible'});
    assert.equal(await page.locator('[data-authored-edge-label]').filter({hasText:'t:pair'}).filter({visible:true}).count(),0);
    await button('项目文件').click();const [download]=await Promise.all([page.waitForEvent('download'),button('下载项目副本').click()]);
    const saved=(await decodeProject(await readFile(await download.path()))).workspace;
    await button('关闭项目文件').click();
    const relation=saved.relations.find(r=>r.id.startsWith('user-relation:'));
    assert.equal(relation.mailuoSemantics.items.length,1);
    assert.equal(relation.mailuoSemantics.items[0].fields.description,'共同布置茶席');
    assert.deepEqual(relation.mailuoSemantics.items[0].roles,{source:['a'],target:['c']});
    const display=saved.views[0].authoredDisplay.relationDisplays.find(d=>d.relationId===relation.id);
    const caption=await title.first().boundingBox();
    const diagnostic=await page.evaluate(()=>window.__spatialDebug.diagnose());
    const nodes=new Map(diagnostic.nodes.map(n=>[n.renderId,n.screen]));
    const hub=nodes.get(JSON.stringify(['relation-display','view:one',display.id]));
    const point={x:caption.x+caption.width/2-canvas.x,y:caption.y+caption.height/2-canvas.y};
    const distance=(p,a,b)=>{const dx=b.x-a.x,dy=b.y-a.y,t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy||1)));return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy)};
    const ownDistance=Math.min(...display.branches.map(branch=>distance(point,hub,nodes.get(JSON.stringify(['node-display','view:one',branch.nodeDisplayId])))));
    const others=saved.views[0].authoredDisplay.relationDisplays.filter(d=>d.id!==display.id).flatMap(d=>{
      const h=nodes.get(JSON.stringify(['relation-display','view:one',d.id]));
      return h?d.branches.map(branch=>nodes.get(JSON.stringify(['node-display','view:one',branch.nodeDisplayId]))).filter(Boolean).map(endpoint=>distance(point,h,endpoint)):[];
    });
    assert.ok(ownDistance<45,`名称距自身连线 ${ownDistance}px`);
    assert.ok(others.every(d=>d+1>=ownDistance),`名称离其他线更近：${ownDistance} / ${others}`);
    const frame=await inspectLayer(page,saved,'第一层'),own=frame.relations.find(r=>r.relationId===relation.id);
    assert.ok(own?.click,'连线仍可选择');
    await page.mouse.click(own.click.x,own.click.y);
    await page.getByRole('region',{name:'关系详情'}).getByText('共同布置茶席',{exact:true}).waitFor();
    await title.first().waitFor({state:'visible'});
    assert.ok(!(await title.first().innerText()).includes('起点'));
  });
}
