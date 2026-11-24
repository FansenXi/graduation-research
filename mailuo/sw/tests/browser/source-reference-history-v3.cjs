'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const button=(root,name)=>root.getByRole('button',{name,exact:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function snapshot(page){return page.evaluate(async()=>{
  const key='workspace:'+new URL(location.href).searchParams.get('workspace');
  const h=await import('/src/workspace-history-cache.ts'),w=await import('/src/workspace.ts');
  const saved=await h.readWorkspaceHistoryCache(key);return w.materializeWorkspace(w.workspaceFromLocalSession(saved.workspace));
});}
async function waitName(page,id,name){const end=Date.now()+15000;while(Date.now()<end){if((await snapshot(page)).records.find(record=>record.id===id)?.fields.name===name)return;await page.waitForTimeout(100);}throw Error(`record ${id} did not update to ${name}`);}
async function shot(page,name){if(evidence)await page.screenshot({path:path.join(evidence,name)});}
async function run(){
  const codec=await import('../../dist/project-files/src/index.js');
  const fixture=JSON.parse(fs.readFileSync(path.join(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.formatVersion='0.5.2';fixture.exchange={format:'mailuo-exchange',version:1};fixture.views=fixture.views.slice(0,1);
  fixture.schema.recordTypes[0].fields.push({id:'friend',label:'同伴',dataType:'record-reference'},
    {id:'evidence',label:'依据',dataType:'source-reference'},{id:'note',label:'说明',dataType:'string'});
  fixture.schema.relationTypes[0].id='history.rel.test';fixture.relations[0].typeId='history.rel.test';
  fixture.schema.relationTypes[0].fields.push({id:'source_ids',dataType:'array'});
  const source={sources:[{id:'source:letter',title:'导入来源',uri:'https://example.test/source'}],
    records:[{id:'person:a',typeId:'fixture.person',schemaVersion:1,fields:{name:'导入甲',friend:'person:b',evidence:'source:letter',note:'person:b'}},
      {id:'person:b',typeId:'fixture.person',schemaVersion:1,fields:{name:'导入乙'}}],
    relations:[{id:'relation:letter',typeId:'history.rel.test',schemaVersion:1,roles:{sender:['person:a'],recipient:['person:b'],author:['person:a']},
      fields:{alias:'导入通信',source_id:'source:letter',source_ids:['source:letter']}}]};
  fixture.sources.push({id:'source:other',title:'目标第二旧来源',uri:'https://example.test/old2'});
  source.sources.push({id:'source:other',title:'导入第二来源',uri:'https://example.test/new2'});
  source.relations[0].fields.source_ids.push('source:other');
  const original=Buffer.from(await codec.convertWorkspaceToCurrentProject(Buffer.from(JSON.stringify(fixture)),{name:'实例导入测试',sourceName:'输入.json'}));
  const input=Buffer.from(JSON.stringify(source,null,2));
  console.log('workspace sha256='+hash(original));console.log('input sha256='+hash(input));
  if(evidence){fs.mkdirSync(evidence,{recursive:true});fs.writeFileSync(path.join(evidence,'workspace.mlproj'),original,{flag:'wx'});fs.writeFileSync(path.join(evidence,'input.json'),input,{flag:'wx'});}
  const browser=await chromium.launch({headless:true,channel:'msedge',args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const context=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN',acceptDownloads:true});
  await context.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
  const page=await context.newPage();page.setDefaultTimeout(12000);
  try{
    await page.goto(new URL('?renderer=3d',base).href);await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await button(page,'项目文件').click();const chooser=page.waitForEvent('filechooser');await button(page,'打开项目').click();
    const prompt=page.getByRole('dialog',{name:'未保存的修改'});if(await prompt.isVisible())await button(prompt,'切换并打开').click();
    await(await chooser).setFiles({name:'workspace.mlproj',mimeType:'application/zip',buffer:original});await page.getByText('实例导入测试',{exact:true}).waitFor();
    await button(page,'项目文件').click();
    await page.getByLabel('搜索知识对象').fill('甲');await button(page,'甲').click();await button(page,'记录').click();
    await page.locator('#field-name').fill('原有甲已编辑');await waitName(page,'person:a','原有甲已编辑');const before=await snapshot(page);
    await page.getByText('导入实例 JSON',{exact:true}).click();const file=page.getByLabel('实例 JSON 文件',{exact:true});
    await file.setInputFiles({name:'碰撞批次.json',mimeType:'application/json',buffer:input});
    if(process.env.MAILUO_BASELINE_PROBE==='1'){
      await page.getByRole('alert').filter({hasText:'已存在'}).waitFor();await shot(page,'collision-rejected.png');
      console.log('BASELINE collision='+await page.getByRole('alert').textContent());assert.deepEqual(await snapshot(page),before);
      const unique=structuredClone(source),map={'person:a':'baseline:a','person:b':'baseline:b','relation:letter':'baseline:r','source:letter':'baseline:s'};
      for(const row of unique.sources)row.id=map[row.id];
      for(const row of unique.records){row.id=map[row.id];if(row.fields.friend)row.fields.friend=map[row.fields.friend];if(row.fields.evidence)row.fields.evidence=map[row.fields.evidence];}
      for(const row of unique.relations){row.id=map[row.id];for(const role of Object.keys(row.roles))row.roles[role]=row.roles[role].map(id=>map[id]);row.fields.source_id=map[row.fields.source_id];row.fields.source_ids=row.fields.source_ids.map(id=>map[id]);}
      const uniqueBytes=Buffer.from(JSON.stringify(unique,null,2));console.log('noncollision input sha256='+hash(uniqueBytes));
      if(evidence)fs.writeFileSync(path.join(evidence,'noncollision-input.json'),uniqueBytes,{flag:'wx'});
      await file.setInputFiles({name:'不碰撞批次.json',mimeType:'application/json',buffer:uniqueBytes});await button(page,'确认导入实例').click();
      await page.getByRole('status').filter({hasText:'实例已导入'}).waitFor();await page.waitForTimeout(1500);const imported=await snapshot(page);
      console.log('BASELINE after import records='+imported.records.length+' added='+imported.records.some(r=>r.id==='baseline:a'));
      await button(page,'关闭编辑面板').click();await button(page,'撤销').click();await page.waitForTimeout(1500);
      const undone=await snapshot(page);console.log('BASELINE after undo imported='+undone.records.some(r=>r.id==='baseline:a')+' original-name='+undone.records.find(r=>r.id==='person:a')?.fields.name+' status='+JSON.stringify(await page.getByRole('status').allTextContents()));
      await shot(page,'baseline-undo.png');return;
    }
    try{await button(page,'确认导入实例').waitFor({timeout:6000});}catch(error){await shot(page,'failure.png');console.log('preview alert='+JSON.stringify(await page.getByRole('alert').allTextContents()));throw error;}
    await page.getByText('碰撞批次.json · 2 条记录 · 1 条关系 · 2 条来源',{exact:true}).waitFor();
    await button(page,'取消导入实例').click();assert.deepEqual(await snapshot(page),before);
    await file.setInputFiles({name:'碰撞批次.json',mimeType:'application/json',buffer:input});await button(page,'确认导入实例').click();
    await page.getByRole('status').filter({hasText:'实例已导入'}).waitFor();const after=await snapshot(page);
    const a=after.records.find(r=>r.fields.name==='导入甲'),b=after.records.find(r=>r.fields.name==='导入乙');
    const relation=after.relations.find(r=>r.fields.alias==='导入通信'),importedSource=after.sources.find(s=>s.title==='导入来源');
    assert.ok(a&&b&&relation&&importedSource);assert.notEqual(a.id,'person:a');assert.notEqual(b.id,'person:b');
    assert.notEqual(relation.id,'relation:letter');assert.notEqual(importedSource.id,'source:letter');
    assert.deepEqual(a.fields,{name:'导入甲',friend:b.id,evidence:importedSource.id,note:'person:b'});
    assert.deepEqual(relation.roles,{sender:[a.id],recipient:[b.id],author:[a.id]});
    assert.equal(relation.fields.source_id,importedSource.id);
    assert.deepEqual(after.views,before.views);assert.deepEqual(after.records.find(r=>r.id==='person:a'),before.records.find(r=>r.id==='person:a'));
    assert.deepEqual(after.relations.find(r=>r.id==='relation:letter'),before.relations.find(r=>r.id==='relation:letter'));
    assert.deepEqual(after.sources.find(s=>s.id==='source:letter'),before.sources.find(s=>s.id==='source:letter'));
    const importedOther=after.sources.find(s=>s.title==='导入第二来源');assert.ok(importedOther);assert.notEqual(importedOther.id,'source:other');assert.deepEqual(relation.fields.source_ids,[importedSource.id,importedOther.id]);
    const mapping={records:{'person:a':a.id,'person:b':b.id},relations:{'relation:letter':relation.id},sources:{'source:letter':importedSource.id}};
    console.log('mapping='+JSON.stringify(mapping));
    if(evidence){fs.writeFileSync(path.join(evidence,'mapping.json'),JSON.stringify(mapping,null,2),{flag:'wx'});
      fs.writeFileSync(path.join(evidence,'before.json'),JSON.stringify(before,null,2),{flag:'wx'});
      fs.writeFileSync(path.join(evidence,'after.json'),JSON.stringify(after,null,2),{flag:'wx'});}
    await shot(page,'imported.png');await button(page,'关闭编辑面板').click();await button(page,'撤销').click();
    await page.getByRole('status').filter({hasText:'已撤销'}).waitFor();assert.deepEqual(await snapshot(page),before);
    await button(page,'重做').click();await page.getByRole('status').filter({hasText:'已重做'}).waitFor();assert.deepEqual(await snapshot(page),after);
    console.log('PASS collision remapped, original unchanged, one undo and redo');
    await page.reload();await page.getByRole('group',{name:'当前视图图层'}).waitFor();assert.deepEqual(await snapshot(page),after);
    await shot(page,'after-refresh.png');await button(page,'项目文件').click();await shot(page,'project-panel.png');
    const download=page.waitForEvent('download',{timeout:20000});download.catch(()=>{});
    const recovery=page.waitForEvent('filechooser');await button(page,'使用原项目恢复副本').click();
    await(await recovery).setFiles({name:'workspace.mlproj',mimeType:'application/zip',buffer:original});
    const output=fs.readFileSync(await(await download).path());console.log('output sha256='+hash(output));
    if(evidence)fs.writeFileSync(path.join(evidence,'output.mlproj'),output,{flag:'wx'});
    const reopenedContext=await browser.newContext({viewport:{width:1440,height:900},locale:'zh-CN'});
    await reopenedContext.addInitScript(()=>Object.defineProperty(window,'showOpenFilePicker',{configurable:true,value:undefined}));
    const reopened=await reopenedContext.newPage();reopened.setDefaultTimeout(12000);
    try{
      await reopened.goto(new URL('?renderer=3d',base).href);await reopened.getByRole('heading',{name:'空工作区'}).waitFor();
      await button(reopened,'项目文件').click();const picker=reopened.waitForEvent('filechooser');await button(reopened,'打开项目').click();
      const warning=reopened.getByRole('dialog',{name:'未保存的修改'});if(await warning.isVisible())await button(warning,'切换并打开').click();
      await(await picker).setFiles({name:'output.mlproj',mimeType:'application/zip',buffer:output});await reopened.getByText('实例导入测试',{exact:true}).waitFor();
      const restored=await snapshot(reopened);assert.deepEqual(restored.records,after.records);assert.deepEqual(restored.relations,after.relations);
      assert.deepEqual(restored.sources,after.sources);assert.deepEqual(restored.views,after.views);await shot(reopened,'reopened.png');
    }finally{await reopenedContext.close();}
    console.log('PASS refresh and project copy reopening retain identities and references');
    await button(page,'项目文件').click();await button(page,'记录').click();await page.getByText('导入实例 JSON',{exact:true}).click();
    const importFile=page.getByLabel('实例 JSON 文件',{exact:true});
    const outside=structuredClone(source);outside.records.splice(1,1);outside.records[0].fields.friend='person:a';
    await importFile.setInputFiles({name:'批次外引用.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(outside))});
    await page.getByRole('alert').filter({hasText:'不在导入批次'}).waitFor();assert.deepEqual(await snapshot(page),after);
    const invalid=structuredClone(source);invalid.relations[0].fields.source_ids=[{sourceId:'source:letter'}];
    await importFile.setInputFiles({name:'无效来源.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
    await page.getByRole('alert').filter({hasText:'source_ids'}).waitFor();assert.deepEqual(await snapshot(page),after);
    console.log('PASS outside-batch participant and invalid source_ids reject without partial import');
    await importFile.setInputFiles({name:'碰撞批次.json',mimeType:'application/json',buffer:input});await button(page,'确认导入实例').waitFor();
    const other=await context.newPage();other.setDefaultTimeout(12000);await other.goto(page.url());
    await other.getByRole('group',{name:'当前视图图层'}).waitFor();await other.getByLabel('搜索知识对象').fill('原有甲已编辑');await button(other,'原有甲已编辑').click();
    await button(other,'记录').click();await other.locator('#field-name').fill('另一页修改');await waitName(other,'person:a','另一页修改');
    const concurrent=await snapshot(other);await button(page,'确认导入实例').click();
    await page.getByRole('alert').filter({hasText:'工作区已变化'}).waitFor();assert.deepEqual(await snapshot(other),concurrent);
    await page.getByText('碰撞批次.json · 2 条记录 · 1 条关系 · 2 条来源',{exact:true}).waitFor();await shot(page,'stale-preview.png');await other.close();
    console.log('PASS stale preview rejects other-tab edit and preserves selected source');
  }catch(error){await shot(page,'failure.png');throw error;}finally{await context.close();await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
