// MAILUO_EDGE=/usr/bin/chromium node tests/browser/journeys/run.mjs writeback /tmp/writeback 1440
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

export async function run({page,button,step,dir}){
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const original=await readFile(source),base=await decodeProject(original);
  const filename='通信写回副本.mlproj';
  const files=page.getByRole('region',{name:'项目文件'});
  const status=files.getByRole('status',{name:'文件状态'});
  const contents=page.getByRole('region',{name:'「通信」的节点和关系'});
  const selected=page.getByRole('region',{name:'选中节点操作'});
  const wait={timeout:30000};
  const saveEvidence=(name,bytes)=>writeFile(join(dir,name+'.mlproj'),bytes,{flag:'wx'});

  // Only substitute the platform picker. Chromium owns the real OPFS handle,
  // writable stream, file bytes and backup storage in this temporary profile.
  async function replaceFile(bytes){
    await page.evaluate(async({filename,bytes})=>{
      const handle=await (await navigator.storage.getDirectory()).getFileHandle(filename,{create:true});
      const stream=await handle.createWritable();
      await stream.write(Uint8Array.from(bytes));await stream.close();
    },{filename,bytes:Array.from(bytes)});
  }
  async function readFileOnDisk(){
    return Buffer.from(await page.evaluate(async filename=>{
      const handle=await (await navigator.storage.getDirectory()).getFileHandle(filename);
      return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    },filename));
  }
  async function rename(oldName,newName){
    await button('编辑记录',selected).click();
    const field=page.locator('#field-name');
    assert.equal(await field.inputValue(),oldName);
    await field.click();await field.fill(newName);await field.press('Tab');
    await page.getByRole('button',{name:'项目文件',exact:true,disabled:false}).waitFor(wait);
    await button('关闭编辑面板').click();
    await button(newName,contents).waitFor(wait);
  }
  async function download(label,name){
    const [event]=await Promise.all([page.waitForEvent('download',wait),button(label,files).click()]);
    const path=join(dir,name+'.mlproj');
    await event.saveAs(path);
    return readFile(path);
  }
  async function checkProject(bytes,name,revision){
    const actual=await decodeProject(bytes),expected=structuredClone(base.workspace);
    const person=expected.records.find(r=>r.fields.name==='叶宁');
    person.fields.name=name;person.revision=revision;
    assert.deepEqual(actual.workspace,expected);
    for(const [path,data] of base.resources)if(path!=='workspace.json')assert.deepEqual(actual.resources.get(path),data);
  }

  await step('首页打开通信副本，核对写回入口',async()=>{
    await saveEvidence('原始通信副本',original);
    await replaceFile(original);
    await page.evaluate(filename=>{
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>
        [await (await navigator.storage.getDirectory()).getFileHandle(filename)]});
    },filename);
    await button('打开项目').click();
    await button('写回原文件').waitFor(wait);
    assert.equal(await page.getByText('仅可下载副本',{exact:true}).count(),0);
    await button('展开「通信」的内容').waitFor(wait);
    assert.deepEqual(await readFileOnDisk(),original);
  });
  await step('展开通信，选中叶宁并修改姓名，文件仍是原版',async()=>{
    await button('展开「通信」的内容').click();
    await button('叶宁',contents).click();
    await rename('叶宁','叶宁远');
    assert.deepEqual(await readFileOnDisk(),original);
  });
  await step('点击写回原文件，核对写入后的记录和未改内容',async()=>{
    await button('写回原文件').click();
    await files.getByText('已写回「'+filename+'」，原文件备份已保留。',{exact:true}).waitFor(wait);
    await status.getByText('已写回',{exact:true}).waitFor();
    const saved=await readFileOnDisk();
    await saveEvidence('首次写回',saved);
    await checkProject(saved,'叶宁远',1);
  });
  let backup;
  await step('下载保存前备份，与输入文件逐字节比对',async()=>{
    backup=await download('下载写回前的备份','首次写回前备份');
    assert.deepEqual(backup,original);
  });
  const session=()=>new URL(page.url()).searchParams.get('project-session');
  const initial=session();
  assert.ok(initial);
  const warning=files.getByRole('alert').filter({hasText:'原文件已被其他程序修改'});
  const reopen=button('重新打开原文件',files);
  const confirm=files.getByRole('dialog',{name:'重新打开原文件'});
  await step('继续编辑叶宁远，模拟外部程序将文件恢复为备份',async()=>{
    await button('关闭项目文件').click();
    await rename('叶宁远','叶宁安');
    await checkProject(await readFileOnDisk(),'叶宁远',1);
    await replaceFile(backup);
    assert.deepEqual(await readFileOnDisk(),backup);
  });
  await step('再次写回触发冲突，保留外部文件和未写回的编辑',async()=>{
    await button('写回原文件').click();
    await warning.waitFor(wait);
    assert.equal(await button('写回原文件').count(),0);
    assert.ok(await reopen.isEnabled());
    await status.getByText('已变更',{exact:true}).waitFor();
    assert.match(await warning.innerText(),/本次未写回/);
    const retained=await readFileOnDisk();
    await saveEvidence('冲突后保留的外部文件',retained);
    assert.deepEqual(retained,backup);
  });
  await step('下载当前项目副本，核对最新修改、外部版本及备份',async()=>{
    const copy=await download('下载项目副本','冲突后当前副本');
    await checkProject(copy,'叶宁安',2);
    await status.getByText('当前内容 · 已请求下载',{exact:true}).waitFor();
    await status.getByText('已变更',{exact:true}).waitFor();
    assert.match(await warning.innerText(),/本次未写回/);
    assert.deepEqual(await readFileOnDisk(),backup);
    assert.deepEqual(await readFile(source),original);
  });
  await step('副本下载后警告仍在，读取会话更新不读取磁盘',async()=>{
    assert.ok(await warning.isVisible());
    const sessionMenu=files.locator('summary').filter({hasText:'项目会话'});
    await sessionMenu.click();
    await button('读取会话更新',files).click();
    await page.getByText('已读取当前会话的最新修改。',{exact:false}).first().waitFor(wait);
    assert.ok(await warning.isVisible());
    assert.equal(session(),initial);
    await button('叶宁安',contents).waitFor(wait);
    await sessionMenu.click();
    await button('关闭项目文件').click();
    await page.locator('.project-unsaved-state').filter({hasText:'已请求副本 · 原文件已变更'}).waitFor(wait);
  });
  await step('按 Ctrl+S 仅下载当前编辑，外部文件及冲突提示保留',async()=>{
    const [event]=await Promise.all([page.waitForEvent('download',wait),page.keyboard.press('Control+s')]);
    const path=join(dir,'快捷键下载副本.mlproj');
    await event.saveAs(path);
    await checkProject(await readFile(path),'叶宁安',2);
    assert.deepEqual(await readFileOnDisk(),backup);
    await warning.waitFor(wait);
  });
  await step('先取消重新打开，保留当前会话和冲突状态',async()=>{
    await reopen.click();
    await confirm.getByText(/当前修改保留在原会话/).waitFor(wait);
    await button('取消',confirm).click();
    assert.equal(session(),initial);
    assert.ok(await warning.isVisible());
    assert.ok(await button('叶宁安',contents).isVisible());
  });
  await step('尝试重开损坏的原文件，当前编辑、备份和冲突仍在',async()=>{
    await replaceFile(Buffer.from('invalid'));
    await reopen.click();
    await button('在新会话中打开',confirm).click();
    await files.getByRole('alert').filter({hasText:'无法打开项目'}).waitFor(wait);
    assert.equal(session(),initial);
    assert.ok(await warning.isVisible());
    assert.ok(await button('叶宁安',contents).isVisible());
    assert.deepEqual(await download('下载写回前的备份','冲突后写回前备份'),backup);
    assert.deepEqual(await readFileOnDisk(),Buffer.from('invalid'));
    await replaceFile(backup);
  });
  await step('重新打开原文件到新会话，核对磁盘姓名和新的写回绑定',async()=>{
    await reopen.click();
    await button('在新会话中打开',confirm).click();
    await status.getByText('已打开',{exact:true}).waitFor(wait);
    assert.ok(session()&&session()!==initial);
    assert.equal(await files.getByRole('alert').count(),0);
    assert.equal(await button('下载写回前的备份',files).count(),0);
    assert.ok(await button('写回原文件',files).isEnabled());
    assert.deepEqual(await readFileOnDisk(),backup);
    assert.deepEqual((await decodeProject(await download('下载项目副本','磁盘重开后'))).workspace,base.workspace);
    await button('关闭项目文件').click();
  });
  await step('从首页历史分支重新进入原会话，核对未写回的叶宁安',async()=>{
    await button('返回工作区首页').click();
    const recent=page.getByRole('region',{name:'项目',exact:true});
    await recent.locator('.history-branches summary').first().click();
    const old=recent.locator('.session-node-content').filter({hasText:'修订 2'});
    await old.getByRole('link').click();
    await button('下载副本').waitFor(wait);
    assert.equal(session(),initial);
    await button('项目文件').click();
    await checkProject(await download('下载项目副本','原会话重新导出'),'叶宁安',2);
    assert.deepEqual(await readFileOnDisk(),backup);
    assert.deepEqual(await readFile(source),original);
  });
}
