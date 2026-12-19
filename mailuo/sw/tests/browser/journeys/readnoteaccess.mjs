import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {decodeProject,encodeProject} from '../../../dist/project-files/src/index.js';

export async function run({page,step,button,openProject,dir}){
  const source=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const doc=await decodeProject(await readFile(source)),bytes=Buffer.from('{}');
  doc.manifest.resources.push({kind:'snapshot',path:'snapshots/unverified.json',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  doc.resources.set('snapshots/unverified.json',bytes);
  const input=join(dir,'只读项目.mlproj');await writeFile(input,await encodeProject(doc,{verifySnapshot:async()=>{}}));
  const reader=page.getByRole('region',{name:'记录内容'}),title='1758 年末再次观测到彗星';
  await openProject(input,{read:true});
  await step('只读项目查看记录，无写作入口',async()=>{
    await page.getByText('只读项目：来源或命名快照尚未验证。').waitFor();
    await button('层级').click();await page.getByLabel('搜索知识对象').fill(title);
    await page.getByRole('region',{name:'搜索结果'}).getByRole('button',{name:new RegExp('^'+title)}).first().click();
    await reader.getByRole('heading',{level:2,name:title}).waitFor();
    assert.equal(await button('写笔记',reader).count(),0);assert.equal(await button('继续写作',reader).count(),0);
  });
}
