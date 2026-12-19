import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {decodeProject,replaceEditedProjectWorkspace,encodeProject} from '../../dist/project-files/src/index.js';
// Copy the real Newton case and add distinct notes and record citations to both subjects.
const dir=resolve(process.argv[2]);await mkdir(dir,{recursive:true});
const original=resolve('../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj');
const project=await decodeProject(await readFile(original)),w=structuredClone(project.workspace);
const first=w.records.find(x=>x.id==='guide:comet'),second=w.records.find(x=>x.id==='local:event-comet-prediction');
first.mailuoNote='导读独有笔记';second.mailuoNote='预言独有笔记';
const c=w.citations[0];
w.citations.push({...structuredClone(c),id:'citation:test-first',target:{kind:'record',id:first.id}});
w.citations.push({...structuredClone(c),id:'citation:test-second',target:{kind:'record',id:second.id},locator:{...c.locator,excerpt:'before it went to the Press'},originalLocator:{...c.originalLocator,excerpt:'before it went to the Press'}});
const fixture=join(dir,'materials.mlproj');await writeFile(fixture,await encodeProject(await replaceEditedProjectWorkspace(project,w)));
process.env.MAILUO_READER_PROJECT=fixture;
const {runReader,newtonCase}=await import('./reader-journey.mjs');
await runReader(async({page,button,point,press,step})=>{
 await point('selected',newtonCase.comet);await step('read',['click','读正文'],()=>button('读正文').click());
 await press('compare','比较','核对资料');await point('paired','1705 年预言彗星回归');
 const a=page.getByRole('region',{name:'内容 · 预言彗星再次回归'}),b=page.getByRole('region',{name:'内容 · 1705 年预言彗星回归'});
 assert.match(await a.innerText(),/导读独有笔记/);assert.doesNotMatch(await a.innerText(),/预言独有笔记/);
 assert.match(await b.innerText(),/预言独有笔记/);assert.doesNotMatch(await b.innerText(),/导读独有笔记/);
 await a.getByText('记录引文 · 1').click();await b.getByText('记录引文 · 1').click();
 assert.match(await a.innerText(),/I copied out, before it went to the Press/);
 assert.match(await b.innerText(),/before it went to the Press/);
 await page.screenshot({path:join(dir,'materials-expanded.png')});
 await press('return','返回记录','返回原记录');
 assert.match(await page.getByRole('region',{name:'记录内容'}).innerText(),/导读独有笔记/);
});
