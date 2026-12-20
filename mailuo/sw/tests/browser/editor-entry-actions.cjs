const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const input=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const authored=input.views[0].authoredDisplay;
authored.relationDisplays[1].branches[0].nodeDisplayId='node:a:letters';
const button=(root,name)=>root.getByRole('button',{name,exact:true});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const {prepareWorkspaceBatch}=await import('../../dist/workspace-commands/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const load=async work=>{
      await page.locator('input[accept=".json,.zip"]').setInputFiles({name:'test.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(work))});
      await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
    };
    const saveLayers=async()=>{
      await button(panel,'保存图层').click();
      await panel.waitFor({state:'hidden'});
    };
    const layerConfig=async()=>{
      const pending=page.waitForEvent('download');
      await button(page,'导出 ZIP').click();
      const files=decodeZip(fs.readFileSync(await(await pending).path()));
      assert.deepEqual(JSON.parse(files['records.json']),input.records);
      assert.deepEqual(JSON.parse(files['relations.json']),input.relations);
      assert.deepEqual(JSON.parse(files['sources.json']),input.sources);
      const views=JSON.parse(files['views.json']);
      assert.deepEqual(views[1],input.views[1]);
      return views[0].authoredDisplay;
    };
    await page.goto(new URL('?renderer=2d',base).href);
    await load(input);
    const panel=page.getByRole('complementary',{name:'图层编辑器'});
    const show=()=>button(page,'编辑图层').click();
    const layers=page.getByRole('group',{name:'当前视图图层'});
    await layers.waitFor();
    await show();
    assert.equal(await button(panel,'上移图层').isDisabled(),true);
    await button(panel,'下移图层').click();
    await saveLayers();
    assert.deepEqual(await layers.locator('.authoring-layer-list__name').allTextContents(),['人物','通信']);
    await page.reload();
    await layers.waitFor();
    assert.deepEqual(await layers.locator('.authoring-layer-list__name').allTextContents(),['人物','通信']);
    const reordered=await layerConfig();

    await show();
    await panel.getByRole('combobox',{name:/^正在编辑的图层/}).selectOption('layer:letters');
    await button(panel,'删除图层').click();
    const impact=panel.getByRole('region',{name:'删除图层影响'});
    assert.match(await impact.innerText(),/2 个节点显示.*1 个关系显示.*1 条分支/);
    assert.match(await impact.innerText(),/受影响的其他图层：人物/);
    if(process.env.MAILUO_BROWSER_EVIDENCE)await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'remove-layer-impact.png')});
    await button(panel,'保留图层').click();
    await impact.waitFor({state:'hidden'});
    assert.deepEqual(await layerConfig(),reordered);
    await button(panel,'删除图层').click();
    await button(panel,'确认移除图层').click();
    await saveLayers();
    const ops=[{type:'view.edit',viewId:input.views[0].id,operations:[
      {type:'layer.move',id:'layer:letters',index:1},{type:'layer.remove',id:'layer:letters'},
    ]}];
    const expected=prepareWorkspaceBatch(input,ops).workspace.views[0].authoredDisplay;
    assert.deepEqual(await layerConfig(),expected);
    await show();
    await button(panel,'撤销视图修改').click();
    await panel.waitFor({state:'hidden'});
    assert.deepEqual(await layerConfig(),reordered);
    await show();
    await button(panel,'重做视图修改').click();
    await panel.waitFor({state:'hidden'});
    assert.deepEqual(await layerConfig(),expected);
    await show();
    await button(panel,'删除图层').click();
    await button(panel,'确认移除图层').click();
    await saveLayers();
    if(await layers.getByRole('button',{name:/展开图层列表/}).isVisible())
      await layers.getByRole('button',{name:/展开图层列表/}).click();
    await layers.getByText('还没有图层').waitFor();
    assert.deepEqual((await layerConfig()).layers,[]);

    await load({...input,views:[],records:[...input.records,{id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}}]});
    const search=page.getByRole('textbox',{name:'搜索知识对象'});
    await search.fill('甲');
    await button(page,'甲').click();
    const actions=page.getByRole('region',{name:'选中节点操作'});
    async function deleteSelected(){
      const shared=page.getByRole('button',{name:/^共享记录 · \d+ 处$/});
      if(await shared.isVisible()){
        if(await shared.getAttribute('aria-expanded')!=='true')await shared.click();
        await button(actions,'删除共享记录').click();
      }else await button(actions,'删除记录').click();
    }
    await button(actions,'编辑记录').click();
    assert.equal(await page.locator('#field-name').inputValue(),'甲');
    await button(page,'关闭编辑面板').click();
    await button(actions,'移动节点').click();
    await page.getByLabel('横坐标',{exact:true}).fill('24');
    await page.getByLabel('纵坐标',{exact:true}).fill('16');
    await button(page,'固定位置').click();
    await page.getByRole('status').filter({hasText:'已保存布局'}).waitFor();
    await button(page,'关闭编辑面板').click();
    await deleteSelected();
    const confirmation=page.getByRole('region',{name:'删除确认'});
    await confirmation.getByRole('alert').filter({hasText:'这个记录仍用于 1 条关系（通信别名）'}).waitFor();
    await button(confirmation,'关闭').click();
    await search.fill('丙');
    await button(page,'丙').click();
    await deleteSelected();
    await button(confirmation,'取消').click();
    await deleteSelected();
    await button(confirmation,'确认删除').click();
    await page.getByRole('status').filter({hasText:'已删除「丙」'}).waitFor();
    await search.fill('丙');
    assert.equal(await button(page,'丙').count(),0);
    await button(page,'撤销').click();
    await button(page,'丙').waitFor();
    console.log('PASS layer order, cross-layer removal preview, graph preservation, undo/redo, empty layer view and direct record edit/position/deletion');
  }finally{await browser.close();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
