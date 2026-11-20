'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const views=[
  {id:'view:horizontal',label:'横向观察',positions:{'sample:a':{x:-180,y:0},'sample:b':{x:180,y:0}},note:null},
  {id:'view:vertical',label:'纵向观察',positions:{'sample:a':{x:0,y:-180},'sample:b':{x:0,y:180}},hidden:[]},
];
const input={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:view-roundtrip',
  schema:{
    recordTypes:[{id:'sample',version:1,fields:[{id:'name',dataType:'text'}]}],
    relationTypes:[{id:'sample.relation',version:1,roles:{source:{min:1},target:{min:1}},fields:[]}],
  },
  records:[
    {id:'sample:a',typeId:'sample',schemaVersion:1,fields:{name:'样本甲'}},
    {id:'sample:b',typeId:'sample',schemaVersion:1,fields:{name:'样本乙'}},
  ],
  relations:[{id:'relation:both-views',typeId:'sample.relation',schemaVersion:1,roles:{source:['sample:a'],target:['sample:b']},fields:{}}],
  sources:[],views,
};

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const url=new URL('?renderer=3d',process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/').href;
  async function upload(page,contents,name='views.json'){
    const payload=Buffer.isBuffer(contents)?contents:Buffer.from(JSON.stringify(contents));
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
      name,mimeType:Buffer.isBuffer(contents)?'application/zip':'application/json',buffer:payload,
    });
  }
  const choice=page=>page.getByRole('combobox',{name:'当前视图'});
  const imported=page=>page.getByRole('status').filter({hasText:'已导入 2 条对象记录'}).waitFor();
  async function visualAxis(page,axis){
    await page.waitForFunction(axis=>{
      const items=window.__spatialDebug?.diagnose()?.nodes;
      const a=items?.find(node=>node.entityId==='sample:a');
      const b=items?.find(node=>node.entityId==='sample:b');
      if(!a?.frame?.visible||!b?.frame?.visible)return false;
      const [dx,dy]=a.projectionPosition.map((value,index)=>Math.abs(value-b.projectionPosition[index]));
      return axis==='x'?dx>0&&dy===0:dy>0&&dx===0;
    },axis);
  }
  async function exportPack(page){
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const bytes=fs.readFileSync(await (await download).path());
    const files=decodeZip(bytes);
    for(const key of ['records','relations','sources','views']){
      assert.deepEqual(JSON.parse(files[key+'.json']),input[key],key);
    }
    assert.equal(JSON.parse(files['manifest.json']).packId,input.id);
    return bytes;
  }
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await page.goto(url);
    await upload(page,input);
    await imported(page);
    assert.equal(await choice(page).inputValue(),views[0].id);
    await visualAxis(page,'x');
    const canvas=await page.locator('[data-spatial-canvas]').elementHandle();
    assert.ok(canvas);

    await choice(page).selectOption(views[1].id);
    await visualAxis(page,'y');
    assert.equal(await canvas.evaluate(old=>old===document.querySelector('[data-spatial-canvas]')),true);
    const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
    if(evidence)await page.screenshot({path:path.join(evidence,'workspace-second-view.png')});
    await page.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await page.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    await page.reload();
    assert.equal(await choice(page).inputValue(),views[1].id);
    await visualAxis(page,'y');
    const bytes=await exportPack(page);

    const restored=await browser.newPage();
    await restored.goto(url);
    await upload(restored,bytes,'views.zip');
    await imported(restored);
    assert.equal(await choice(restored).inputValue(),views[0].id);
    await choice(restored).selectOption(views[1].id);
    await visualAxis(restored,'y');
    await upload(restored,{...input,views:[views[0],views[0]]},'duplicate-view.json');
    await restored.getByRole('status').filter({hasText:/duplicate view/}).waitFor();
    assert.equal(await choice(restored).inputValue(),views[1].id);
    await exportPack(restored);
    console.log('PASS both authored views switch and survive refresh and ZIP restore; duplicate view IDs are rejected');
  }finally{
    await browser.close();
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
