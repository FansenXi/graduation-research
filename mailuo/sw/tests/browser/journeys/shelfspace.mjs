// Project resources should remain accessible without resizing the 3D scene.
// Compare the actual DOM and WebGL dimensions, including transient changes,
// and verify that looking up existing resources does not edit the project.
import assert from 'node:assert/strict';
import {download,settle} from '../authoring/files.mjs';

export async function run(ctx){
  const {page,step,openProject,button}=ctx;
  await openProject('newton');
  const shelf=page.getByRole('region',{name:'项目资源',exact:true});
  const category=label=>shelf.getByRole('button',{name:new RegExp('^'+label+'\\s*\\d+$')});
  const entries=label=>shelf.getByRole('region',{name:label,exact:true});
  const canvas=page.locator('.spatial-canvas-host canvas');
  const verify=async()=>{
    await settle(page);
    const result=await canvas.evaluate(element=>{
      const {target,w,h,width,height,changes}=window.__shelfCanvas;
      return {same:element===target,css:[element.clientWidth-w,element.clientHeight-h],
        buffer:[element.width-width,element.height-height],changes};
    });
    assert.deepEqual(result,{same:true,css:[0,0],buffer:[0,0],changes:[]});
  };
  let initial;
  await step('核对资料、关系和专题的数量，记下画布范围',async()=>{
    initial=await download(ctx,'查看前');await button('关闭项目文件').click();
    await settle(page);
    await canvas.evaluate(target=>{
      const {clientWidth:w,clientHeight:h,width,height}=target,changes=[];
      window.__shelfCanvas={target,w,h,width,height,changes};
      const observer=new MutationObserver(list=>{
        for(const m of list)if(m.oldValue!==target.getAttribute(m.attributeName))changes.push([m.attributeName,m.oldValue]);
      });
      observer.observe(target,{attributeFilter:['width','height'],attributeOldValue:true});
    });
    for(const [name,rows] of [['关系',initial.relations],['资料',initial.sources],['专题',initial.contexts]]){
      const option=category(name);
      assert.equal((await option.innerText()).replace(/\s/g,''),name+rows.length);
      assert.ok(await option.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }));
    }
  });
  await step('打开关系列表，滚到末尾，核对列表与画布分别滚动',async()=>{
    await category('关系').click();
    const rows=entries('关系').getByRole('button');
    assert.equal(await rows.count(),initial.relations.length);
    const labels=await rows.allTextContents();
    assert.equal(new Set(labels).size,initial.relations.length,'identically named relations need distinct participants or context');
    await entries('关系').hover();
    await page.mouse.wheel(0,6000);
    await rows.last().scrollIntoViewIfNeeded();
    assert.ok(await entries('关系').evaluate(el=>el.scrollTop>0));
    await verify();
  });
  await step('查看末条关系并按 Escape 收起列表',async()=>{
    await entries('关系').getByRole('button').last().click();
    await button('关闭关系详情').waitFor();
    await page.keyboard.press('Escape');await entries('关系').waitFor({state:'hidden'});
    await verify();
    if(await button('关闭关系详情').isVisible())await button('关闭关系详情').click();
  });
  await step('从资料中打开已有来源，核对标题',async()=>{
    await category('资料').click();
    const rows=entries('资料').getByRole('button');
    assert.equal(await rows.count(),initial.sources.length);
    await rows.first().click();
    const title=page.getByLabel('来源标题',{exact:true});
    await title.waitFor();assert.equal(await title.inputValue(),initial.sources[0].title);
    await verify();
  });
  await step('从专题打开已有专题，核对名称',async()=>{
    await button('关闭编辑面板').click();
    await category('专题').click();
    const items=entries('专题').getByRole('button');
    assert.equal(await items.count(),initial.contexts.length);
    await items.first().click();
    const title=page.getByLabel('专题名称',{exact:true});
    await title.waitFor();assert.equal(await title.inputValue(),initial.contexts[0].context.label);
    await verify();
  });
  await step('切换预览，保留原有画布并隐藏编辑资源',async()=>{
    await button('关闭编辑面板').click();
    await button('预览').click();await button('返回编辑').waitFor();
    await shelf.waitFor({state:'hidden'});await verify();
  });
  await step('返回编辑并核对原始项目',async()=>{
    await button('返回编辑').click();await category('资料').waitFor();
    await verify();
    assert.deepEqual(await download(ctx,'查看后'),initial);
  });
}
