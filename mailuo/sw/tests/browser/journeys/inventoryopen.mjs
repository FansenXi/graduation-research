// The same project should enter reading from both visible file entry points.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {checkCanvasCount} from './canvas-count.mjs';

export async function run({page,step,button,openProject}){
  const path=fileURLToPath(new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url));
  await openProject('newton',{read:true});
  await step('首页打开牛顿项目进入阅读',async()=>{
    await button('进入编辑').waitFor();
    await checkCanvasCount(page,52);
  });
  for(let i=0;i<2;i++)await step(`从项目文件第 ${i+1} 次打开同一项目`,async()=>{
    const oldSession=new URL(page.url()).searchParams.get('project-session');
    assert.ok(oldSession);
    await button('项目文件').click();
    const chooser=page.waitForEvent('filechooser');
    await button('打开项目').click();
    if(await button('切换并打开').isVisible())await button('切换并打开').click();
    await (await chooser).setFiles(path);
    await page.waitForFunction(old=>new URL(location.href).searchParams.get('project-session')!==old,oldSession,{timeout:30000});
    await button('进入编辑').waitFor({timeout:30000});
    await checkCanvasCount(page,52);
    if(await button('关闭项目文件').isVisible())await button('关闭项目文件').click();
    assert.equal(await button('预览全部图层').isVisible(),false);
  });
}
