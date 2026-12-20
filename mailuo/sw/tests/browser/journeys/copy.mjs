import assert from 'node:assert/strict';
import {join} from 'node:path';

export async function run({page,step,button,openProject,dir,width}){
  const label='副本重开核对',later='副本请求后的新输入';
  const badge=page.getByRole('button',{name:/查看 3 条判断/});
  const teaching=page.getByRole('region',{name:'关系详情'}).locator('details').filter({has:page.locator('summary',{hasText:'师生'})});
  const edit=page.getByRole('dialog',{name:'编辑判断'});
  const guard=page.getByRole('dialog',{name:'未保存的修改'});
  const files=page.getByRole('region',{name:'项目文件'});
  const path=join(dir,'副本核对-'+width+'.mlproj');
  const issues=[];
  const expectText=async(host,pattern,reason)=>{
    if(!pattern.test(await host.innerText()))issues.push(reason);
  };
  const editTeaching=async text=>{
    if(!await button('编辑判断',teaching).isVisible())await teaching.locator('summary').click();
    await button('编辑判断',teaching).click();
    await edit.getByLabel('简述').fill(text);
    await button('保存更改',edit).click();
    await edit.waitFor({state:'hidden'});
    await teaching.locator('summary').filter({hasText:text}).waitFor();
  };
  await openProject('demo');
  await step('点开师生，修改简述并保存语义',async()=>{
    await badge.click();
    await editTeaching(label);
  });
  await step('下载当前项目副本，核对下载请求和原文件状态',async()=>{
    await button('项目文件').click();
    const download=page.waitForEvent('download');
    await button('下载项目副本').click();
    await (await download).saveAs(path);
    await expectText(files,/当前内容 · 已请求下载/,'未区分副本覆盖当前内容');
    await expectText(files,/与当前内容不同/,'遗漏原文件与当前内容的差异');
    assert.equal(await button('写回原文件').isDisabled(),true);
  });
  await step('立即选择打开项目，核对保护与副本状态',async()=>{
    await button('打开项目').click();
    await guard.waitFor();
    await expectText(guard,/已请求副本 · 与原文件不同 · 可下载副本/,'副本请求、原文件差异或下载目标未说明');
  });
  await step('取消切换，回到主界面核对状态',async()=>{
    await button('取消',guard).click();
    await button('关闭项目文件').click();
    const status=page.locator('.project-unsaved-state');
    await status.waitFor();
    await expectText(status,/已请求副本 · 与原文件不同 · 可下载副本/,'顶栏未保留当前副本请求和原文件状态');
    assert.ok(await status.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),'顶栏截断了原文件状态');
  });
  await step('再次修改师生并打开项目菜单，检查旧副本状态',async()=>{
    await editTeaching(later);
    await button('项目文件').click();
    await expectText(files,/请求下载后有改动/,'新改动后旧副本未标记过期');
  });
  await step('撤销新改动，核对内容与上次副本重新一致',async()=>{
    await button('关闭项目文件').click();
    await button('撤销').click();
    await teaching.locator('summary').filter({hasText:label}).waitFor();
    await button('项目文件').click();
    await expectText(files,/当前内容 · 已请求下载/,'撤销恢复相同内容后仍显示副本过期');
  });
  await step('重做并尝试切换，确认还有副本未包含的新改动',async()=>{
    await button('关闭项目文件').click();
    await button('重做').click();
    await teaching.locator('summary').filter({hasText:later}).waitFor();
    await button('项目文件').click();
    await button('打开项目').click();
    await guard.waitFor();
    await expectText(guard,/副本请求后有改动/,'重做后切换提示未区分新改动');
  });
  await step('选择无效项目文件，核对错误和未切换的状态',async()=>{
    const choosing=page.waitForEvent('filechooser');
    await button('切换并打开',guard).click();
    await (await choosing).setFiles({name:'无效文件.mlproj',mimeType:'application/zip',buffer:Buffer.from('invalid')});
    await files.getByRole('alert').filter({hasText:'无法打开项目'}).waitFor();
    await expectText(files,/请求下载后有改动/,'打开失败后丢失副本状态');
  });
  await step('重新选择先前下载的副本，核对文件名和独立状态',async()=>{
    const choosing=page.waitForEvent('filechooser');
    await button('切换并打开',guard).click();
    await (await choosing).setFiles(path);
    await guard.waitFor({state:'hidden'});
    await files.getByText('副本核对-'+width+'.mlproj',{exact:false}).first().waitFor();
    assert.doesNotMatch(await files.innerText(),/当前内容 · 已请求下载|请求下载后有改动|原文件未写回/);
  });
  await step('点开副本的师生语义，检查简述、角色及来源',async()=>{
    await button('关闭项目文件').click();
    if(await button('进入编辑').isVisible()){await button('进入编辑').click();await button('预览').waitFor();}
    await badge.click();
    await teaching.locator('summary').click();
    await button('编辑判断',teaching).waitFor();
    const text=await teaching.innerText();
    assert.ok(text.includes(label)&&!text.includes(later));
    assert.match(text,/老师\s*陈冬/);
    assert.match(text,/学生\s*叶宁/);
    assert.ok(text.includes('来往书信汇编'));
  });
  assert.deepEqual(issues,[]);
}
