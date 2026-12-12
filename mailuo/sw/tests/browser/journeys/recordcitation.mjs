// A synthetic second project. Only the file is generated. All reading starts on the home page.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createEmptyProject,decodeProject,encodeProject,replaceProjectWorkspace} from '../../../dist/project-files/src/index.js';
import {migrateWorkspaceV2ToV3} from '../../../dist/package-io/src/index.js';

async function project(dir){
  const w=JSON.parse(await readFile(new URL('../../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
  const sourceId='source:letter',pageId='p1';
  const locator={sourceId,pageId,versionId:'v1',range:{start:0,end:2},excerpt:'甲乙'};
  w.formatVersion='0.5.2';w.exchange={format:'mailuo-exchange',version:1};
  w.sourceVersions=[{sourceId,versionId:'v1',label:'原稿',pages:[{pageId,text:'甲乙通信'}]},
    {sourceId,versionId:'v2',label:'校订稿',pages:[{pageId,text:'新录甲乙通信'}]}];
  w.citations=[{id:'citation:person',target:{kind:'record',id:'person:a'},locator,originalLocator:structuredClone(locator),status:'unverified'}];
  const empty=await decodeProject(await createEmptyProject('记录引文核对'));
  w.id=empty.manifest.projectId;w.views[0].id=empty.manifest.defaultViewId??w.views[0].id;
  const bytes=await encodeProject(await replaceProjectWorkspace(empty,new TextEncoder().encode(JSON.stringify(await migrateWorkspaceV2ToV3(w)))));
  const file=join(dir,'记录引文核对.mlproj');
  await writeFile(file,bytes,{flag:'wx'});return file;
}

export async function run({page,button,dir,openProject,step}){
  await openProject(await project(dir));
  const data=page.getByRole('region',{name:'记录内容'});
  const letters=page.getByRole('region',{name:'「通信」的节点和关系'});
  const citation=data.locator('summary').filter({hasText:'记录引文'});
  const version=data.getByLabel('核对目标版本');
  await step('展开通信图层，点甲，核对只有引文的来源',async()=>{
    await button('展开「通信」的内容').click();
    await letters.getByRole('button',{name:/^甲/}).first().click();
    await citation.waitFor();
    assert.match(await data.innerText(),/通信来源/);
  });
  await step('展开记录引文，校订稿位置已改变，不给候选正文加已核实标记',async()=>{
    await citation.click();
    await version.selectOption({label:'校订稿'});
    await data.getByText('需重新定位',{exact:true}).waitFor();
    assert.equal(await data.locator('mark').count(),0);
    assert.equal(await data.getByRole('button',{name:/采用这个位置|确认新位置/}).count(),0);
  });
  await step('切换原稿，只有匹配的原文高亮，仍待人工确认',async()=>{
    await version.selectOption({label:'原稿'});
    await data.getByText('待人工确认',{exact:true}).waitFor();
    assert.equal(await data.locator('mark').innerText(),'甲乙');
    assert.equal(await data.getByRole('button',{name:'确认当前定位'}).count(),0);
  });
  await step('点乙，确认不会出现甲的引文',async()=>{
    await letters.getByRole('button',{name:/^乙/}).first().click();
    await data.getByRole('heading',{name:'乙',exact:true}).waitFor();
    assert.equal(await citation.count(),0);
    assert.doesNotMatch(await data.innerText(),/通信来源/);
  });
}
