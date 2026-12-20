import {chooseCommand} from '../authoring/menus.mjs';
// Compare a real excerpt with an explicitly synthetic exercise page, create
// one child topic through the visible writing controls, and inspect the saved
// project after undo, redo and reopen. No workspace state is injected.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {config,download,load} from '../authoring/files.mjs';

const layerName='著作、书信与手稿';
const letterTitle='汉弗莱的回忆信';
const mockTitle='模拟材料 · 印前核对练习';
const mockVersion='模拟练习版本';
const mockPage='模拟练习页';
const mockText='模拟练习：🌒 甲在印前核对誊写稿。';
const mockExcerpt='甲在印前核对誊写稿。';
const topicTitle='印前誊写与核对';
const topicNote='汉弗莱回忆自己曾誊写；模拟练习中的核对情节只用于比较，不作为历史事实。';

function locator(source,version,page,excerpt){
  const offset=page.text.indexOf(excerpt);
  assert.ok(offset>=0,'引用内容必须来自所选页面');
  const start=Array.from(page.text.slice(0,offset)).length;
  return {sourceId:source.id,versionId:version.versionId,pageId:page.pageId,
    range:{start,end:start+Array.from(excerpt).length},excerpt};
}

// Removing just the newly created objects must restore the whole prior
// workspace, including every original record, relation, display and layer.
function checkExtraction(before,after,parent,expectedLocators){
  const oldRecords=new Set(before.records.map(item=>item.id));
  const oldTypes=new Set(before.schema.recordTypes.map(item=>item.id));
  const oldNodes=new Set(config(before).nodeDisplays.map(item=>item.id));
  const oldCitations=new Set(before.citations.map(item=>item.id));
  const addedRecords=after.records.filter(item=>!oldRecords.has(item.id));
  const addedTypes=after.schema.recordTypes.filter(item=>!oldTypes.has(item.id));
  const addedNodes=config(after).nodeDisplays.filter(item=>!oldNodes.has(item.id));
  const addedCitations=after.citations.filter(item=>!oldCitations.has(item.id));
  assert.equal(addedRecords.length,1);
  assert.equal(addedNodes.length,1);
  assert.equal(addedCitations.length,2);
  assert.ok(addedTypes.length<=1);
  const [record]=addedRecords,[node]=addedNodes;
  assert.equal(record.fields.name,topicTitle);
  assert.equal(record.mailuoNote,topicNote);
  assert.equal(node.entityId,record.id);
  assert.equal(node.mailuoParentDisplayId,parent.id);
  assert.equal(node.layerId,parent.layerId);
  assert.equal(node.fixed,true);
  assert.ok(Number.isFinite(node.position?.x)&&Number.isFinite(node.position?.y));
  assert.ok(!config(before).nodeDisplays.some(old=>old.layerId===node.layerId&&old.position&&
    old.position.x===node.position.x&&old.position.y===node.position.y));
  assert.ok(after.schema.recordTypes.some(type=>type.id===record.typeId));
  if(addedTypes.length)assert.equal(addedTypes[0].id,record.typeId);
  assert.equal(new Set(addedCitations.map(item=>item.id)).size,2);
  for(const [i,citation] of addedCitations.entries()){
    assert.deepEqual(citation.target,{kind:'record',id:record.id});
    assert.equal(citation.status,'unverified');
    assert.deepEqual(citation.locator,expectedLocators[i]);
    assert.deepEqual(citation.originalLocator,expectedLocators[i]);
  }
  const reduced=structuredClone(after);
  reduced.records=reduced.records.filter(item=>oldRecords.has(item.id));
  reduced.schema.recordTypes=reduced.schema.recordTypes.filter(item=>oldTypes.has(item.id));
  config(reduced).nodeDisplays=config(reduced).nodeDisplays.filter(item=>oldNodes.has(item.id));
  reduced.citations=reduced.citations.filter(item=>oldCitations.has(item.id));
  assert.deepEqual(reduced,before);
  assert.equal(config(after).layers.find(item=>item.id===parent.layerId).visible,false);
  return {record,node};
}

export async function run(ctx){
  const {page,step,button,openProject,dir}=ctx;
  const file=new URL('../../../../案例项目/牛顿时代的科学协作/牛顿时代的三项科学发现_分类阅读.mlproj',import.meta.url);
  const bytes=await readFile(file),original=await load(file);
  const letter=original.records.find(item=>item.fields.name===letterTitle);
  const parent=config(original).nodeDisplays.find(item=>item.entityId===letter.id);
  const realSource=original.sources.find(item=>item.title.startsWith('汉弗莱·牛顿致'));
  const realVersion=original.sourceVersions.find(item=>item.sourceId===realSource.id);
  const realPage=realVersion.pages[0],realExcerpt=realPage.text;
  assert.ok(letter&&parent&&realSource&&realVersion&&realExcerpt);
  assert.equal(config(original).layers.find(item=>item.id===parent.layerId).visible,false);
  const entry=page.locator('.source-entry').filter({has:page.locator('summary').filter({hasText:mockTitle})});
  const reader=page.getByRole('region',{name:'记录内容'});
  const group=page.getByRole('region',{name:'「'+layerName+'」的节点和关系'});
  const writing=page.getByRole('dialog',{name:'主题写作'});
  const label=(name,host=page)=>host.getByLabel(name,{exact:true});
  async function save(name){
    const workspace=await download(ctx,name);
    return workspace;
  }
  async function selectTopic(name){
    if(!await group.isVisible())await button('展开「'+layerName+'」的内容').click();
    await group.getByRole('button',{name:new RegExp('^'+name)}).first().click();
    await reader.getByRole('heading',{name:new RegExp('^'+name)}).waitFor();
  }
  async function hiddenLayer(){
    const show=button('显示「'+layerName+'」');
    const temporary=button('保留显示「'+layerName+'」');
    await show.or(temporary).first().waitFor();
    if(await show.isVisible())assert.equal(await show.getAttribute('aria-pressed'),'false');
    else await temporary.waitFor(); // temporary display has not changed the saved layer
  }
  async function history(action){
    await button(action).click();
    await page.getByRole('status').filter({hasText:'已'+action}).waitFor();
  }
  async function selectedText(field){
    return field.evaluate(element=>element.value.slice(element.selectionStart,element.selectionEnd));
  }
  async function continueWriting(){
    await selectTopic(topicTitle);
    await button('继续写作',reader).click();
    await writing.waitFor();
    assert.equal(await label('主题笔记',writing).inputValue(),topicNote);
    const quotes=writing.getByRole('list',{name:'已存引文'});
    await quotes.waitFor();
    assert.equal(await quotes.getByRole('listitem').count(),2);
    await quotes.getByText(realExcerpt,{exact:true}).waitFor();
    await quotes.getByText(mockExcerpt,{exact:true}).waitFor();
    await button('关闭',writing).click();
    await writing.waitFor({state:'hidden'});
  }

  await openProject('newton');
  let before,after,mockSource,mockSourceVersion;
  await step('在来源中新建明确标注模拟的练习材料，录入一页正文',async()=>{
    await chooseCommand(button,'资料','管理来源');
    await label('来源标题').fill(mockTitle);
    await button('创建来源').click();
    await entry.locator('summary').first().click();
    await button('添加正文版本',entry).click();
    await label('版本名称',entry).fill(mockVersion);
    await button('添加页面',entry).click();
    await label('页面名称',entry).last().fill(mockPage);
    await label('正文',entry).last().fill(mockText);
    await button('保存正文版本',entry).click();
    await entry.getByText(mockVersion+' · '+mockPage,{exact:true}).waitFor();
    await button('关闭编辑面板').click();
    before=await save('添加模拟材料');
    assert.equal(before.sources.length,original.sources.length+1);
    assert.equal(before.sourceVersions.length,original.sourceVersions.length+1);
    mockSource=before.sources.find(item=>item.title===mockTitle);
    assert.ok(mockSource);
    mockSourceVersion=before.sourceVersions.find(item=>item.sourceId===mockSource.id);
    assert.ok(mockSourceVersion);
    assert.equal(mockSourceVersion.label,mockVersion);
    assert.equal(mockSourceVersion.pages.length,1);
    assert.equal(mockSourceVersion.pages[0].label,mockPage);
    assert.equal(mockSourceVersion.pages[0].text,mockText);
    const reduced=structuredClone(before);
    reduced.sources=reduced.sources.filter(item=>item.id!==mockSource.id);
    reduced.sourceVersions=reduced.sourceVersions.filter(item=>item.sourceId!==mockSource.id);
    assert.deepEqual(reduced,original);
  });
  await step('在默认隐藏图层中临时打开回忆信，进入主题写作并选择提炼子主题',async()=>{
    await hiddenLayer();
    await selectTopic(letterTitle);
    await button('写笔记',reader).click();
    await writing.waitFor();
    await button('提炼子主题',writing).click();
  });
  await step('并排查看回忆信与模拟材料，用鼠标和键盘各收一段原文',async()=>{
    const left=writing.getByRole('region',{name:'资料一'});
    const right=writing.getByRole('region',{name:'资料二'});
    assert.equal(await label('资料一来源',left).inputValue(),realSource.id);
    assert.equal(await label('资料一版本',left).inputValue(),realVersion.versionId);
    assert.equal(await label('资料一页面',left).inputValue(),realPage.pageId);
    await button('与项目资料对照',writing).click();
    await left.waitFor();await right.waitFor();
    assert.equal(await label('资料一来源',left).inputValue(),realSource.id);
    assert.equal(await label('资料一版本',left).inputValue(),realVersion.versionId);
    assert.equal(await label('资料一页面',left).inputValue(),realPage.pageId);
    assert.equal(await label('资料二来源',right).inputValue(),mockSource.id);
    await label('资料一来源',left).selectOption(realSource.id);
    await label('资料二来源',right).selectOption(mockSource.id);
    assert.equal(await label('资料一版本',left).inputValue(),realVersion.versionId);
    assert.equal(await label('资料一页面',left).inputValue(),realPage.pageId);
    assert.equal(await label('资料二版本',right).inputValue(),mockSourceVersion.versionId);
    assert.equal(await label('资料二页面',right).inputValue(),mockSourceVersion.pages[0].pageId);
    const a=left.getByRole('textbox',{name:'资料一正文'});
    const b=right.getByRole('textbox',{name:'资料二正文'});
    assert.equal(await a.inputValue(),realPage.text);
    assert.equal(await b.inputValue(),mockText);
    const first=await left.boundingBox(),second=await right.boundingBox();
    assert.ok(first&&second&&second.x>=first.x+first.width-1&&
      second.y<first.y+first.height&&first.y<second.y+second.height,'两份资料应在桌面上并排显示');
    // Triple-click the short, single-line letter excerpt with the real mouse.
    await a.click({clickCount:3});
    assert.equal(await selectedText(a),realExcerpt);
    await button('收下选文',left).click();
    // Select the end of the exercise page with actual keystrokes. The emoji
    // before this passage makes its code-point offset differ from UTF-16.
    await b.click();await page.keyboard.press('End');
    await page.keyboard.down('Shift');
    for(let i=0;i<Array.from(mockExcerpt).length;i++)await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    assert.equal(await selectedText(b),mockExcerpt);
    await button('收下选文',right).click();
    await label('主题名称',writing).fill(topicTitle);
    await label('主题笔记',writing).fill(topicNote);
  });
  await step('创建子主题并下载副本，核对两条引用、笔记、父子显示和原项目',async()=>{
    await button('创建子主题',writing).click();
    await page.getByRole('status').filter({hasText:/^已创建子主题，已保存 2 条引文$/}).waitFor();
    await writing.waitFor({state:'hidden'});
    await hiddenLayer();
    after=await save('对照后提炼');
    checkExtraction(before,after,parent,[locator(realSource,realVersion,realPage,realExcerpt),
      locator(mockSource,mockSourceVersion,mockSourceVersion.pages[0],mockExcerpt)]);
    assert.deepEqual(await readFile(file),bytes);
  });
  await step('一次撤销提炼，恢复添加模拟材料后的完整项目',async()=>{
    await history('撤销');await hiddenLayer();
    assert.deepEqual(await save('撤销提炼'),before);
  });
  await step('一次重做提炼，恢复笔记、两条引用和隐藏图层的父子显示',async()=>{
    await history('重做');await hiddenLayer();
    assert.deepEqual(await save('重做提炼'),after);
  });
  await step('在新子主题继续写作，核对已保存的笔记',async()=>{
    await continueWriting();
  });
  await step('返回首页并准备重开下载副本',async()=>{
    await button('返回工作区首页').click();
    const warning=page.getByRole('dialog',{name:'未保存的修改'});
    await warning.or(button('新建项目')).first().waitFor();
    if(await warning.isVisible())await button('返回首页',warning).click();
    await button('新建项目').waitFor();
  });
  await openProject(join(dir,'重做提炼.mlproj'));
  await step('重开后核对项目、隐藏状态及子主题可继续写作',async()=>{
    await hiddenLayer();
    const reopened=await save('重开对照结果');
    assert.deepEqual(reopened,after);
    checkExtraction(before,reopened,parent,[locator(realSource,realVersion,realPage,realExcerpt),
      locator(mockSource,mockSourceVersion,mockSourceVersion.pages[0],mockExcerpt)]);
    await continueWriting();
    assert.deepEqual(await readFile(file),bytes);
  });
  const panel=page.getByRole('region',{name:'锁定编辑 · '+topicTitle,exact:true});
  async function takeFrom(name){
    const pane=panel.getByRole('region',{name,exact:true});
    for(const field of ['来源','版本','页面']){
      const pick=label(name+field,pane);
      assert.equal(await pick.getAttribute('title'),await pick.locator('option:checked').innerText());
    }
    const text=await label(name+'正文',pane).inputValue();
    await label(name+'查找原句',pane).fill(Array.from(text.trim()).slice(0,3).join(''));
    const take=button('收下选文',pane);
    const area=await pane.boundingBox(),target=await take.boundingBox();
    assert.ok(area&&target&&target.y+target.height<=area.y+area.height+1,name+'的操作应在本栏内');
    await take.click();
    await pane.getByText('已收下',{exact:true}).waitFor();
  }
  await step('将双资料对照切到浮窗，收下第一份的原文',async()=>{
    await button('继续写作',reader).click();
    await button('对照资料',writing).click();
    await button('浮窗写作',writing).click();
    await button('资料',panel).click();
    await takeFrom('资料一');
    await button('待保存引文 · 1',panel).waitFor();
  });
  await step('停靠到右侧，滚到第二份资料，收下另一条原文',async()=>{
    await button('停靠右侧',panel).click();
    await takeFrom('资料二');
    await button('待保存引文 · 2',panel).click();
    assert.equal(await label('主题笔记',panel).inputValue(),topicNote);
  });
}
