// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs roleallocation <new-directory> 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {fileURLToPath} from 'node:url';
import {download,load,settle} from '../authoring/files.mjs';
import {inspectLayer} from '../authoring/geometry.mjs';

export async function run(ctx){
  const {page,step,button,openProject}=ctx;
  const form=page.getByRole('complementary',{name:'研究编辑器'});
  const type=form.getByRole('combobox',{name:'关系类型',exact:true});
  const role=name=>form.getByRole('region',{name:name+'参与者',exact:true});
  const choose=(name,label)=>role(name).getByLabel('选择'+name+'记录',{exact:true}).selectOption({label});
  async function check(name,participants,count){
    const region=role(name);
    await region.waitFor();
    assert.deepEqual(await region.getByRole('button',{name:/^移除/}).evaluateAll(items=>items.map(b=>b.getAttribute('aria-label'))),
      participants.map(p=>'移除'+name+'「'+p+'」'));
    assert.equal(await region.getByRole('status').innerText(),count);
    assert.ok(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  }

  // With no preference, linking now goes straight to naming. A project with
  // a retired default must explicitly ask for a replacement before proceeding.
  const raw=await readFile(new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url));
  const project=await decodeProject(raw);
  const workspace={...project.workspace,mailuoEditorPreferences:{
    format:'mailuo-editor-preferences',version:1,defaultCanvasRelationTypeId:'fixture.retired',
  }};
  const file=join(ctx.dir,'更换失效的默认关系类型.mlproj');
  await writeFile(file,await encodeProject(await replaceProjectWorkspace(project,new TextEncoder().encode(JSON.stringify(workspace)))));
  await openProject(file);
  let nodes;
  await step('在通信层创建林秋并核对原项目中的两人',async()=>{
    await button('画布建点').click();
    const point=await page.evaluate(()=>{
      const canvas=document.querySelector('.spatial-canvas-host canvas');
      const bounds=canvas?.getBoundingClientRect(),api=window.__spatialDebug,scene=api?.diagnose();
      if(!canvas||!bounds||!scene)return null;
      const nodes=scene.nodes.filter(n=>n.frame?.visible&&n.screen.inFront);
      let best=null;
      for(let y=.3;y<=.8;y+=.1)for(let x=.2;x<=.8;x+=.1){
        const localX=bounds.width*x,localY=bounds.height*y;
        const screenX=bounds.left+localX,screenY=bounds.top+localY;
        const hit=api.hitAt(localX,localY);
        if(!hit||hit.blocked||hit.renderId||hit.lines.length||document.elementFromPoint(screenX,screenY)!==canvas)continue;
        const clearance=Math.min(...nodes.map(n=>Math.hypot(n.screen.x-localX,n.screen.y-localY)));
        if(!best||clearance>best.clearance)best={x:screenX,y:screenY,clearance};
      }
      return best;
    });
    assert.ok(point&&point.clearance>=50,'应找到远离现有节点和关系的画布空白');
    await page.mouse.click(point.x,point.y);
    const input=page.getByRole('textbox',{name:'节点名称'});
    await input.fill('林秋');await input.press('Enter');await input.waitFor({state:'hidden'});
    await button('下载副本').waitFor();
    await page.keyboard.press('Escape');
    const workspace=await download(ctx,'三人');
    await button('关闭项目文件').click();
    await settle(page);
    nodes=(await inspectLayer(page,workspace,'通信')).nodes;
    assert.deepEqual(nodes.map(n=>n.name).sort(),['叶宁','陈冬','林秋'].sort());
  });
  const node=async name=>{
    const point=nodes.find(n=>n.name===name);
    assert.ok(point?.inside);
    await page.mouse.click(point.x,point.y);
  };
  await step('从叶宁连到林秋，选择师生，两种角色都应待选',async()=>{
    await button('连线').click();await node('叶宁');
    await page.getByText('起点：叶宁',{exact:true}).waitFor();await node('林秋');
    const dialog=page.getByRole('dialog',{name:'选择连线关系类型'});
    await dialog.getByRole('alert').filter({hasText:'默认关系类型已不存在'}).waitFor();
    await dialog.getByRole('radio',{name:'师生'}).check();
    await button('继续',dialog).click();
    await check('老师',[],'已选 0 / 1 · 缺 1');
    await check('学生',[],'已选 0 / 1 · 缺 1');
  });
  await step('选择老师后切换到通信，确认不会沿用旧分配',async()=>{
    await choose('老师','叶宁');await check('老师',['叶宁'],'已选 1 / 1');
    await type.selectOption({label:'通信'});
    await check('发信人',[],'已选 0 / 1 · 缺 1');
    await check('收信人',[],'已选 0 / 1 · 缺 1');
  });
  await step('切回师生，直接更换单人角色，保留学生空位',async()=>{
    await type.selectOption({label:'师生'});
    await check('老师',[],'已选 0 / 1 · 缺 1');
    await choose('老师','陈冬');await choose('老师','叶宁');
    await check('老师',['叶宁'],'已选 1 / 1');
    await check('学生',[],'已选 0 / 1 · 缺 1');
  });
  const pick=button('在画布选择：学生',form);
  await step('进入学生的画布点选状态',async()=>{
    await pick.click();assert.equal(await pick.getAttribute('aria-pressed'),'true');
    await page.getByRole('main').getByText('选择学生',{exact:true}).waitFor();
  });
  await step('点选林秋，下一次点选将更换学生',async()=>{
    await node('林秋');
    await page.getByRole('main').getByText('更换学生',{exact:true}).waitFor();
    await check('老师',['叶宁'],'已选 1 / 1');
    await check('学生',['林秋'],'已选 1 / 1');
  });
  await step('切换画布点选角色，核对退出和 Esc 均保留姓名和已选数量',async()=>{
    await button('在画布选择：老师',form).click();
    await page.getByRole('main').getByText('更换老师',{exact:true}).waitFor();
    await button('退出画布点选').click();
    assert.equal(await button('退出画布点选').count(),0);
    await pick.click();await page.keyboard.press('Escape');
    assert.equal(await button('退出画布点选').count(),0);
    await check('学生',['林秋'],'已选 1 / 1');
    assert.equal(await pick.getAttribute('aria-pressed'),'false');
    await form.getByLabel('简述').fill('叶宁指导林秋整理星图');
  });
  await step('提交并从副本核对实际角色方向',async()=>{
    await button('建立关系',form).click();
    await form.waitFor({state:'hidden'});
    const saved=await download(ctx,'师生');
    const teacher=saved.records.find(n=>n.fields.name==='叶宁').id;
    const student=saved.records.find(n=>n.fields.name==='林秋').id;
    const created=saved.relations.find(r=>r.typeId==='fixture.teaching');
    assert.deepEqual(created.roles,{teacher:[teacher],pupil:[student]});
    await button('关闭项目文件').click();
  });
  await step('回首页切换到带有多个收件人名额的项目',async()=>{
    await button('返回工作区首页').click();
    const unsaved=page.getByRole('dialog',{name:'未保存的修改'});
    await unsaved.or(button('新建项目')).first().waitFor();
    if(await unsaved.isVisible())await button('返回首页',unsaved).click();
    await button('新建项目').waitFor();
  });
  const letter=fileURLToPath(new URL('../../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url));
  await openProject(letter);
  await step('打开现有通信关系，核对收件人乙及数量范围',async()=>{
    const frame=await inspectLayer(page,await load(letter),'通信');
    const line=frame.relations[0].click;
    await page.mouse.click(line.x,line.y);
    await button('编辑该关系',page.getByRole('region',{name:'关系详情'})).click();
    await page.locator('.properties-head').getByText('编辑关系',{exact:true}).waitFor();
    await check('收件人',['乙'],'已选 1 · 需 1–2');
  });
  await step('加入第二位收件人后达到上限',async()=>{
    await choose('收件人','丙');
    await check('收件人',['乙','丙'],'已选 2 · 需 1–2');
  });
  await step('移除两位收件人，确认只缺一位且原有校验仍生效',async()=>{
    await button('移除收件人「丙」',form).click();
    await button('移除收件人「乙」',form).click();
    await check('收件人',[],'已选 0 · 需 1–2 · 缺 1');
    await button('保存参与者',form).click();
    await page.getByText(/收件人的参与者数量不符合要求/).waitFor();
  });
}
