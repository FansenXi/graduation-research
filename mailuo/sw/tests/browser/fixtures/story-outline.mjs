import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {settle} from '../authoring/files.mjs';

export const storyOutline=`- 雨城旧书店的秘密
  - 人物
    - 林雨：修复旧书的学徒
    - 周岚：寻找失踪母亲的记者
    - 店主：守护秘密的老人
  - 场景
    - 雨城旧书店
    - 废弃车站的储物柜
  - 线索
    - 夹在书里的无署名信
    - 被撕掉一页的借阅卡
  - 情节
    - 两人在停电夜相遇
    - 沿借阅卡追查
    - 真相在车站揭晓
  - 主题
    - 记忆与遗忘
    - 选择说出真相`;

export const storyMarker=(page,name)=>page.evaluate(name=>{
  const label=[...document.querySelectorAll('.spatial-label')].find(e=>e.querySelector('.spatial-label-text')?.textContent===name);
  const node=window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===label?.dataset.renderId);
  const canvas=document.querySelector('.spatial-canvas-host canvas').getBoundingClientRect();
  if(!node?.frame?.visible||!node.screen.inFront)throw Error('缺少可点击节点 '+name);
  return {x:canvas.x+node.screen.x,y:canvas.y+node.screen.y,renderId:node.renderId};
},name);

export async function storyLinks({page,button,dir}){
  await button('连线').click();
  const actions=[];
  for(const [from,to,name] of [
    ['周岚：寻找失踪母亲的记者','被撕掉一页的借阅卡','追查'],
    ['店主：守护秘密的老人','夹在书里的无署名信','藏起'],
  ]){
    const a=await storyMarker(page,from),b=await storyMarker(page,to);
    await page.mouse.click(a.x,a.y);await page.mouse.click(b.x,b.y);
    const dialog=page.getByRole('dialog',{name:'命名连线'});
    await dialog.waitFor();await dialog.getByLabel('连线名称').fill(name);await button('保存名称',dialog).click();
    await dialog.waitFor({state:'hidden'});await settle(page);actions.push({from,to,name,a,b});
  }
  await writeFile(join(dir,'actions.json'),JSON.stringify(actions,null,2));
}
