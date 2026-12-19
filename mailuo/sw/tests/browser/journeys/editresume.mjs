import {chooseCommand} from '../authoring/menus.mjs';
import assert from 'node:assert/strict';

// Starts at the real home page and resumes a real, locally stored session.
export async function run({page,step,button}){
  const selected='恢复焦点主题',region=page.getByRole('region',{name:'项目',exact:true});
  const canvas=page.locator('.spatial-canvas-host canvas').first();
  let session,location;
  async function ready(){await canvas.waitFor();await page.waitForFunction(()=>window.__spatialDebug?.ready&&!window.__spatialDebug.snapshot().animating&&!document.querySelector('.canvas-frame')?.hasAttribute('inert'));}
  async function home(){
    await button('返回工作区首页').click();const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(region).first().waitFor();if(await warning.isVisible())await button('返回首页',warning).click();await region.waitFor();
  }
  const openLink=()=>region.getByRole('link',{name:/^打开项目/}).first();
  async function resume(){await openLink().waitFor();await openLink().click();await ready();}
  async function selectedRecord(){await page.getByRole('region',{name:'选中节点操作'}).getByRole('heading',{name:selected,exact:true}).waitFor();}
  async function heldResume(interact){
    let release,signal,finished,started=false;const gate=new Promise(resolve=>{release=resolve;}),posted=new Promise(resolve=>{signal=resolve;}),routed=new Promise(resolve=>{finished=resolve;});
    const intercept=async route=>{if(started)return route.continue();started=true;signal();try{await gate;await route.continue();}finally{finished();}};await page.route('**/api/sessions/*/clients',intercept);
    try{await openLink().click();await posted;await interact();release();await routed;await ready();await selectedRecord();}
    finally{release();if(started)await routed;await page.unroute('**/api/sessions/*/clients',intercept);}
  }
  await step('创建并选中编辑主题，建立命名快照',async()=>{
    await button('新建项目').click();await button('新建节点').click();await page.getByLabel('名称',{exact:true}).fill(selected);await button('创建节点').click();
    await page.locator('.spatial-label[data-selected=true]').getByText(selected,{exact:true}).waitFor();
    if(await button('关闭编辑面板').isVisible())await button('关闭编辑面板').click();await ready();
    const node=await page.evaluate(()=>{const canvas=document.querySelector('.spatial-canvas-host canvas'),r=canvas.getBoundingClientRect(),n=window.__spatialDebug.diagnose().nodes.find(n=>n.kind==='record'&&n.frame?.visible);return {x:r.left+n.screen.x,y:r.top+n.screen.y};});await page.mouse.click(node.x,node.y);await selectedRecord();
    session=new URL(page.url()).searchParams.get('project-session');assert.ok(session);
    await page.waitForFunction(session=>!!localStorage.getItem('mailuo.work-location.v1:'+session),session);location=await page.evaluate(session=>localStorage.getItem('mailuo.work-location.v1:'+session),session);assert.ok(JSON.parse(location).displayId);
    await chooseCommand(button,'项目文件','版本快照');await page.getByLabel('快照名称').fill('恢复测试');await button('保存命名快照').click();await page.getByRole('button',{name:/^预览快照 恢复测试/}).waitFor();await button('关闭版本快照').click();
  });
  await step('从首页重开保留选区，直接用 Enter 和 Tab 建题',async()=>{
    const camera=await page.evaluate(()=>window.__spatialDebug.snapshot().camera);await home();await resume();await selectedRecord();await page.waitForFunction(()=>document.activeElement?.tagName==='CANVAS');
    await page.waitForFunction(before=>{const now=window.__spatialDebug.snapshot().camera;return ['position','target'].every(k=>now[k].every((v,i)=>Math.abs(v-before[k][i])<1e-5))&&Math.abs(now.zoom-before.zoom)<1e-5;},camera);
    await page.keyboard.press('Enter');const sibling=page.getByRole('dialog',{name:'添加同级主题'});await sibling.waitFor();await page.keyboard.press('Escape');await sibling.waitFor({state:'hidden'});
    await page.keyboard.press('Tab');const child=page.getByRole('dialog',{name:'添加子主题'});await child.waitFor();await page.keyboard.press('Escape');await child.waitFor({state:'hidden'});
  });
  await step('加载期间短暂聚焦其他输入，取消自动聚焦',async()=>{
    await home();await heldResume(async()=>{const wasTrusted=await page.evaluate(()=>{const input=document.createElement('input');document.body.append(input);let trusted=false;input.addEventListener('focus',event=>{trusted=event.isTrusted;});input.focus();input.blur();input.remove();return trusted;});assert.equal(wasTrusted,true);});
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
  });
  await step('加载期间继续输入，恢复不会抢走输入框',async()=>{
    await home();await heldResume(async()=>{await page.evaluate(()=>{const input=document.createElement('input');input.id='resume-test-input';document.body.append(input);input.focus();});await page.keyboard.insertText('保留输入');});
    const input=page.locator('#resume-test-input');assert.equal(await input.inputValue(),'保留输入');assert.equal(await input.evaluate(el=>document.activeElement===el),true);assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);await input.evaluate(el=>el.remove());
  });
  await step('加载期间发生真实键盘操作，取消自动聚焦',async()=>{
    await home();await heldResume(()=>page.keyboard.press('Shift'));assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);
  });
  await step('加载期间发生真实指针操作，取消自动聚焦',async()=>{
    await home();await heldResume(async()=>{await page.evaluate(()=>{const target=document.createElement('div');target.id='resume-pointer-target';Object.assign(target.style,{position:'fixed',left:'80px',top:'80px',width:'80px',height:'80px',zIndex:'999999'});document.body.append(target);});await page.mouse.click(100,100);await page.locator('#resume-pointer-target').evaluate(el=>el.remove());});assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);
  });
  await step('加载期间窗口失焦事件会取消自动聚焦',async()=>{
    await home();await heldResume(()=>page.evaluate(()=>window.dispatchEvent(new Event('blur'))));
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);
  });
  await step('恢复时有其他可见对话框，关闭后也不抢焦点',async()=>{
    await home();await heldResume(()=>page.evaluate(()=>{const dialog=document.createElement('div');dialog.id='resume-test-dialog';dialog.setAttribute('role','dialog');dialog.textContent='其他操作';document.body.append(dialog);}));
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);await page.locator('#resume-test-dialog').evaluate(el=>el.remove());
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);
  });
  await step('无保存选区的会话不会自动聚焦画布',async()=>{
    await home();await page.evaluate(id=>localStorage.removeItem('mailuo.work-location.v1:'+id),session);await resume();
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);assert.equal(await page.getByRole('region',{name:'选中节点操作'}).count(),0);
  });
  await step('快照只读预览不会取得编辑画布焦点',async()=>{
    await home();await page.evaluate(({id,value})=>localStorage.setItem('mailuo.work-location.v1:'+id,value),{id:session,value:location});
    await region.locator('.history-branches summary').first().click();const preview=region.getByRole('link',{name:/^预览快照 恢复测试/});await preview.waitFor();await preview.click();await ready();
    assert.equal(await canvas.evaluate(el=>document.activeElement===el),false);await page.keyboard.press('Enter');assert.equal(await page.getByRole('dialog',{name:'添加同级主题'}).count(),0);
  });
}
