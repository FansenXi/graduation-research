// Simulate permission denial and a lost completion signal at the picker
// boundary. File bytes and backups use Chromium's temporary OPFS and IndexedDB.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject} from '../../../dist/project-files/src/index.js';

export async function run({page,button,step,dir}){
  const source=new URL('../../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url);
  const original=await readFile(source),filename='写回异常演练.mlproj';
  const files=page.getByRole('region',{name:'项目文件'});
  const contents=page.getByRole('region',{name:'「通信」的节点和关系'});
  const openFile=button('项目文件'),closePanel=button('关闭项目文件');
  const status=files.getByRole('status',{name:'文件状态'});
  const alert=text=>files.getByRole('alert').filter({hasText:text});
  const ready=()=>page.getByRole('button',{name:'项目文件',exact:true,disabled:false}).waitFor();
  const current=()=>new URL(page.url()).searchParams.get('project-session');
  const readDisk=async()=>Buffer.from(await page.evaluate(async name=>{
    const handle=await (await navigator.storage.getDirectory()).getFileHandle(name);
    return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
  },filename));
  async function getCopy(label,name){
    const [event]=await Promise.all([page.waitForEvent('download'),button(label,files).click()]);
    const path=join(dir,name+'.mlproj');await event.saveAs(path);
    return readFile(path);
  }
  async function checkName(bytes,name){
    const {workspace}=await decodeProject(bytes);
    assert.equal(workspace.records.find(r=>r.id==='person:a')?.fields.name,name);
  }
  async function rename(from,to){
    const expand=button('展开「通信」的内容');
    if(await expand.isVisible())await expand.click();
    await button(from,contents).click();
    await button('编辑记录').click();
    const input=page.locator('#field-name');
    await input.fill(to);await input.press('Tab');await ready();
    await button('关闭编辑面板').click();
    await button(to,contents).waitFor();
  }
  await step('打开独立副本，仅在文件接口模拟拒绝写入与关闭回执丢失',async()=>{
    await page.evaluate(async({filename,bytes})=>{
      const handle=await (await navigator.storage.getDirectory()).getFileHandle(filename,{create:true});
      const initial=await handle.createWritable();
      await initial.write(Uint8Array.from(bytes));await initial.close();
      let first=true;
      Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:async()=>[{
        getFile:()=>handle.getFile(),
        requestPermission:async()=>{if(first){first=false;return 'denied';}return 'granted';},
        async createWritable(options){
          const stream=await handle.createWritable(options);
          return {
            write:data=>stream.write(data),abort:()=>stream.abort(),
            async close(){await stream.close();throw new DOMException('completion lost','AbortError');}
          };
        }
      }]});
    },{filename,bytes:Array.from(original)});
    await button('打开项目').click();
    await button('写回原文件').waitFor();
    await button('展开「通信」的内容').waitFor();
    await checkName(await readDisk(),'叶宁');
  });
  const initial=current();
  await step('改名后撤销，恢复原文件内容，再次编辑前检查状态',async()=>{
    await rename('叶宁','叶欣');
    await button('撤销').click();
    await button('叶宁',contents).waitFor();
    await openFile.click();
    await status.getByText('已打开',{exact:true}).waitFor();
    await closePanel.click();
    await button('重做').click();await button('叶欣',contents).waitFor();
  });
  await step('首次写回未授权，保留再次请求入口，文件未变化',async()=>{
    await button('写回原文件').click();
    await alert('未获得文件写入权限').waitFor();
    assert.ok(await button('写回原文件',files).isEnabled());
    assert.deepEqual(await readDisk(),original);
    await status.getByText('未写回',{exact:true}).waitFor();
  });
  await step('授权后写入成功但关闭回执丢失，显示待核对并保留写回前备份',async()=>{
    await button('写回原文件',files).click();
    await alert('写回结果尚不确定').waitFor();
    await status.getByText('待核对',{exact:true}).waitFor();
    assert.equal(await button('写回原文件').count(),0);
    const observed=await readDisk();await checkName(observed,'叶欣');
    await writeFile(join(dir,'回执丢失后磁盘.mlproj'),observed,{flag:'wx'});
    assert.deepEqual(await getCopy('下载写回前的备份','回执丢失后备份'),original);
    assert.ok(await alert('写回结果尚不确定').isVisible());
  });
  await step('另开原文件核对实际内容，旧会话的备份不进入新会话',async()=>{
    await button('重新打开原文件',files).click();
    await button('在新会话中打开').click();
    await status.getByText('已打开',{exact:true}).waitFor();
    assert.notEqual(current(),initial);
    assert.equal(await button('下载写回前的备份').count(),0);
    await checkName(await getCopy('下载项目副本','重新打开核查'),'叶欣');
    await closePanel.click();
  });
  await step('再次改名并在应用外删除临时文件，避免误报其他程序修改',async()=>{
    await rename('叶欣','叶青');
    await page.evaluate(async name=>(await navigator.storage.getDirectory()).removeEntry(name),filename);
    await button('写回原文件').click();
    await alert('找不到原文件').waitFor();
    assert.equal(await alert('其他程序修改').count(),0);
    assert.equal(await button('重新打开原文件',files).count(),0);
    assert.ok(await button('打开项目',files).isEnabled());
    assert.equal(await button('写回原文件').count(),0);
    await checkName(await getCopy('下载项目副本','丢失原文件后下载'),'叶青');
    assert.ok(await alert('找不到原文件').isVisible());
    assert.deepEqual(await readFile(source),original);
  });
}
