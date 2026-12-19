import {chooseCommand} from '../authoring/menus.mjs';
// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs snapshots /tmp/snapshots 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/project-codec.js';
import {inspectLayer} from '../authoring/geometry.mjs';

const source=new URL('../../../../docs/acceptance/evidence/relation-reference-20261123/reference/valid-citation-input.mlproj',import.meta.url);
const first='信件原始署名',second='信件署名校订稿';
const signedBy=(workspace,name)=>{
  const copy=structuredClone(workspace),sender=copy.records.find(r=>r.fields.name==='甲');
  sender.fields.name=name;
  sender.revision=(sender.revision??0)+1;
  return copy;
};

export async function run({page,step,button,openProject,dir}){
  const input=join(dir,'两层通信.mlproj'),bytes=await readFile(source);
  await writeFile(input,bytes,{flag:'wx'});
  const project=await decodeProject(bytes),original=project.workspace;
  const revised=signedBy(original,'梁辰'),alternate=signedBy(original,'周澜');
  const menu=page.getByRole('region',{name:'版本快照'});
  const contents=menu.getByRole('region',{name:'快照内容'});
  const name=menu.getByLabel('快照名称');
  const warning=page.getByRole('dialog',{name:'未保存的修改'});
  const recent=page.getByRole('region',{name:'项目',exact:true});
  const history=recent.locator('.history-branches');
  const active=()=>new URL(page.url()).searchParams.get('project-session');
  const openMenu=()=>chooseCommand(button,'项目文件','版本快照');
  const closeMenu=()=>button('关闭版本快照').click();
  const checkpoint=(action,label)=>menu.getByRole('button',{name:new RegExp('^'+action+'快照 '+label+' · 修订 ')});
  const signature=sender=>page.locator('.spatial-label:visible').getByText(sender+' · 通信',{exact:true});
  // Read link identities for comparison only. All travel stays in this tab
  // through the visible project list, including the restored child session.
  async function linkedSession(imported=false){
    const link=menu.getByRole('link',{name:imported?'打开导入的工作区（新标签页）':'打开恢复的工作区（新标签页）'});
    await link.waitFor();
    const id=new URL(await link.getAttribute('href'),page.url()).searchParams.get('project-session');
    assert.ok(id);
    return id;
  }
  async function verifyFile(control,path,expected,expectedName){
    const [download]=await Promise.all([page.waitForEvent('download'),control.click()]);
    assert.ok(download.suggestedFilename().endsWith('.mlproj'));
    await download.saveAs(path);
    const copy=await decodeProject(await readFile(path));
    assert.equal(copy.manifest.projectId,project.manifest.projectId);
    assert.equal(copy.manifest.name,expectedName);
    assert.deepEqual(copy.workspace,expected);
    for(const [key,data] of project.resources)if(key!=='workspace.json')assert.deepEqual(copy.resources.get(key),data);
  }
  async function verifyCurrent(file,expected,title){
    await verifyFile(button('下载副本'),join(dir,file+'.mlproj'),expected,title);
    await button('关闭项目文件').click();
  }
  async function save(label,enter=false){
    await name.fill(label);
    if(enter)await name.press('Enter');
    else await button('保存命名快照').click();
    await menu.getByText('已保存「'+label+'」到本次会话',{exact:true}).waitFor();
    await checkpoint('预览',label).waitFor();
    assert.equal(await name.inputValue(),'');
  }
  async function compare(){
    await contents.getByText('甲',{exact:true}).waitFor();
    await menu.getByText('记录 · 修改 1',{exact:true}).waitFor();
    assert.equal(await contents.getByText('梁辰',{exact:true}).count(),0);
    assert.equal(await contents.locator('li').count(),original.records.length);
  }
  async function rename(to){
    await page.waitForFunction(()=>window.__spatialDebug?.snapshot()?.animating===false);
    const frame=await inspectLayer(page,original,'通信');
    const point=frame.nodes.find(p=>p.name==='甲'&&p.title&&p.inside);
    assert.ok(point,'找不到通信层的甲');
    await page.mouse.click(point.x,point.y);
    await button('编辑记录').click();
    const input=page.locator('#field-name');
    assert.equal(await input.inputValue(),'甲');
    await input.fill(to);
    await input.press('Tab');
    await page.getByRole('button',{name:'项目文件',disabled:false}).waitFor();
    await button('关闭编辑面板').click();
    await signature(to).waitFor();
  }
  async function home(){
    await button('返回工作区首页').click();
    await warning.or(recent).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await recent.locator('.project-row__summary').waitFor();
  }
  async function revealHistory(){
    await history.getByText('历史分支 · 3 个会话 · 2 个命名快照',{exact:true}).click();
    assert.equal(await history.locator('.session-node').count(),3);
    assert.equal(await history.locator('.session-roots > li').count(),2);
  }

  await openProject(input);
  const parent=active();
  assert.ok(parent);
  await step('打开版本快照，空白名称不能保存',async()=>{
    await openMenu();
    await name.fill('   ');
    assert.ok(await button('保存命名快照').isDisabled());
  });
  await step('为收到的信件保存原始署名快照',()=>save(first));
  await step('预览刚保存的版本，核对记录与当前内容一致',async()=>{
    await checkpoint('预览',first).click();
    await menu.getByText('当前内容与快照一致。').waitFor();
    await contents.getByText('甲',{exact:true}).waitFor();
  });
  await step('展开技术信息，核对记录、引文和两层显示',async()=>{
    await contents.getByText('技术信息（JSON）').click();
    assert.deepEqual(JSON.parse(await contents.locator('pre').innerText()),original);
  });
  await step('关闭预览，把通信层的甲校订为梁辰',async()=>{
    await button('关闭预览').click();await closeMenu();
    await rename('梁辰');
  });
  await step('按回车保存校订稿，保留两个可选版本',async()=>{
    await openMenu();await save(second,true);
    assert.equal(await menu.locator('.checkpoint-entry').count(),2);
  });
  for(const [label,expected] of [[first,original],[second,revised]]){
    await step('导出并解码「'+label+'」，核对正文、引文与原始附件',()=>
      verifyFile(checkpoint('导出',label),join(dir,label+'.mlproj'),expected,project.manifest.name));
  }
  await step('对照原始署名，确认仅一条记录有修改',async()=>{
    await checkpoint('预览',first).click();await compare();
    await button('恢复到新工作区').scrollIntoViewIfNeeded();
  });
  let restored,imported;
  await step('将原始署名恢复到独立工作区，当前会话仍是校订稿',async()=>{
    await button('恢复到新工作区').click();
    restored=await linkedSession();
    assert.notEqual(restored,parent);assert.equal(active(),parent);
    await signature('梁辰').waitFor();
  });
  await step('尝试导入损坏的项目文件，核对错误和原有版本',async()=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('导入快照').click()]);
    await chooser.setFiles({name:'无法读取.mlproj',mimeType:'application/zip',buffer:Buffer.from('incomplete')});
    await menu.getByRole('alert').filter({hasText:'项目文件不完整或已损坏'}).waitFor();
    assert.equal(active(),parent);
    assert.equal(await menu.locator('.checkpoint-entry').count(),2);
  });
  await step('返回会话，改为导入刚导出的署名校订稿',async()=>{
    await button('返回会话').click();
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button('导入快照').click()]);
    await chooser.setFiles(join(dir,second+'.mlproj'));
    await menu.getByText('已为「'+project.manifest.name+'」创建新会话。',{exact:false}).first().waitFor();
    imported=await linkedSession(true);
    assert.equal(new Set([parent,restored,imported]).size,3);
    assert.equal(active(),parent);
    await writeFile(join(dir,'sessions.json'),JSON.stringify({parent,restored,imported},null,2));
  });
  await step('返回首页前取消切换，保留梁辰和两个快照',async()=>{
    await closeMenu();await button('返回工作区首页').click();
    await button('取消',warning).click();await signature('梁辰').waitFor();
    await openMenu();await checkpoint('预览',first).waitFor();await checkpoint('预览',second).waitFor();await closeMenu();
  });
  await step('返回最近项目，展开历史分支找到两个快照和三个会话',async()=>{
    await home();await revealHistory();
    await history.getByText(/从命名快照恢复/).waitFor();
  });
  await step('从原始署名快照下打开恢复会话，核对内容和独立历史',async()=>{
    await history.locator('.session-branches').getByRole('link',{name:/^打开/}).click();
    await signature('甲').waitFor();
    assert.equal(active(),restored);
    assert.ok(await button('撤销').isDisabled());
    await verifyCurrent('恢复后',original,project.manifest.name);
  });
  await step('只在恢复会话把甲另定为周澜，下载复核',async()=>{
    await rename('周澜');
    await verifyCurrent('独立考订',alternate,project.manifest.name);
  });
  await step('再回首页，从历史分支直接预览原始署名快照',async()=>{
    await home();await revealHistory();
    await history.getByRole('link',{name:new RegExp('^预览快照 '+first+' ·')}).click();
    await compare();assert.equal(active(),parent);
  });
  await step('回到原会话，确认独立考订没有改写梁辰或原有历史',async()=>{
    await button('关闭预览').click();await closeMenu();
    await signature('梁辰').waitFor();
    assert.ok(await button('撤销').isEnabled());
    await verifyCurrent('原会话复查',revised,project.manifest.name);
  });
  await step('从最近项目直接打开最后导入的版本，确认是独立会话',async()=>{
    await home();
    const primary=recent.getByRole('link',{name:/^打开项目/});
    assert.ok((await primary.getAttribute('href')).includes(restored));
    await recent.getByRole('link',{name:/文件打开时的内容/}).click();
    await signature('梁辰').waitFor();
    assert.equal(active(),imported);
    assert.ok(await button('撤销').isDisabled());
    await verifyCurrent('导入后',revised,project.manifest.name);
    await openMenu();
    await page.getByRole('button',{name:'导入快照',disabled:false}).waitFor();
    assert.equal(await menu.locator('.checkpoint-entry').count(),0);
    for(const path of [source,input])assert.deepEqual(await readFile(path),bytes);
  });
}
