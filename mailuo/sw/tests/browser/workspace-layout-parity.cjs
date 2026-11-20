'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const record=(id,name)=>({id,typeId:'sample',schemaVersion:1,fields:{name}});
const points={
  'sample:a':{x:-400,y:60},
  'sample:b':{x:190,y:390},
  'sample:c':{x:230,y:-240},
};
const newRecord=record('sample:d','第四个样本');
const views=[
  {id:'view:first',label:'布置样本',positions:{}},
  {id:'view:other',label:'第二份视图',positions:{'sample:a':{x:72,y:43}}},
];
const input={
  format:'mailuo-workspace',formatVersion:'0.5.1',id:'workspace:layout',
  schema:{
    recordTypes:[{id:'sample',version:1,fields:[{id:'name',dataType:'string',required:true}]}],
    relationTypes:[{id:'test.link',version:1,roles:{source:{min:1},target:{min:1}},fields:[]}],
  },
  records:[record('sample:a','样本甲'),record('sample:b','样本乙'),record('sample:c','样本丙')],
  relations:[{id:'link:ab',typeId:'test.link',schemaVersion:1,roles:{source:['sample:a'],target:['sample:b']},fields:{}}],
  sources:[],views,
};
const viewEdit=(operations)=>({type:'view.edit',viewId:views[0].id,operations});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'mailuo-layout-parity-'));
  const base=new URL('?renderer=3d',process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/').href;
  function write(filename,value){
    const absolute=path.join(directory,filename);
    fs.writeFileSync(absolute,JSON.stringify(value));
    return absolute;
  }
  function applyCli(workspace,operations,label){
    const output=path.join(directory,label+'-output.json');
    execFileSync(process.execPath,[path.resolve(__dirname,'../../tools/workspace-edit.mjs'),'apply',
      '--workspace',write(label+'-base.json',workspace),'--operations',write(label+'-commands.json',operations),'--output',output]);
    return JSON.parse(fs.readFileSync(output,'utf8'));
  }
  function payload(name,value){return {name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))};}
  async function open(page,contents){
    await page.goto(base);
    await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles(contents);
    await page.getByRole('status').filter({hasText:/已导入 \d+ 条对象记录/}).waitFor();
  }
  async function inspectRecord(page,name){
    await page.getByRole('textbox',{name:'搜索知识对象'}).fill(name);
    await page.getByRole('button',{name,exact:true}).click();
  }
  async function exportArchive(page,expected){
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
    const bytes=fs.readFileSync(await (await download).path());
    const files=decodeZip(bytes);
    for(const key of ['schema','records','relations','sources','views']){
      assert.deepEqual(JSON.parse(files[key+'.json']),expected[key],key);
    }
    return bytes;
  }
  const layout=page=>page.getByRole('group',{name:'当前视图中的位置'});
  const saved=page=>page.getByRole('status').filter({hasText:'已保存布局'}).waitFor();
  try{
    const positions=Object.entries(points).map(([id,position])=>({type:'position.set',id,...position}));
    const expected=applyCli(input,[viewEdit(positions),{type:'record.upsert',expectedRevision:0,value:newRecord}],'positions');
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await open(page,payload('workspace.json',input));
    await page.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'记录',exact:true}).click();
    for(const {id,fields:{name}} of input.records){
      await inspectRecord(page,name);
      await layout(page).getByLabel('横坐标',{exact:true}).fill(String(points[id].x));
      await layout(page).getByLabel('纵坐标',{exact:true}).fill(String(points[id].y));
      await layout(page).getByRole('button',{name:'固定位置',exact:true}).click();
      await saved(page);
      await layout(page).getByText(/已固定/).waitFor();
    }
    await page.getByText('导入实例 JSON',{exact:true}).click();
    await page.getByLabel('实例 JSON 文件',{exact:true}).setInputFiles(payload('record.json',{records:[newRecord]}));
    await page.getByRole('button',{name:'确认导入实例',exact:true}).click();
    await page.getByRole('status').filter({hasText:'实例已导入'}).waitFor();
    await page.waitForFunction(()=>{
      const nodes=window.__spatialDebug?.diagnose()?.nodes.filter(item=>item.frame?.visible&&item.entityId)??[];
      return nodes.length===4&&new Set(nodes.map(item=>item.projectionPosition.join(','))).size===4;
    });
    const fixedPositions=await page.evaluate(ids=>Object.fromEntries(window.__spatialDebug.diagnose().nodes
      .filter(item=>ids.includes(item.entityId)).map(item=>[item.entityId,item.projectionPosition])),Object.keys(points));
    for(const [id,{x,y}] of Object.entries(points)){
      assert.ok(Math.abs(fixedPositions[id][0]-x*.01)<1e-8);
      assert.ok(Math.abs(fixedPositions[id][1]+y*.01)<1e-8);
    }
    const archive=await exportArchive(page,expected);

    const restored=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    await open(restored,{name:'workspace.zip',mimeType:'application/zip',buffer:archive});
    await restored.getByRole('navigation',{name:'工作模式'}).getByRole('button',{name:'记录',exact:true}).click();
    await inspectRecord(restored,input.records[0].fields.name);
    const chosen=layout(restored);
    assert.equal(await chosen.getByLabel('横坐标',{exact:true}).inputValue(),String(points['sample:a'].x));
    await restored.getByRole('button',{name:'保存到本地缓存',exact:true}).click();
    await restored.getByRole('status').filter({hasText:'已保存到本地缓存'}).waitFor();
    // Force a durable write failure to prove the record keeps its last saved position and its draft.
    await restored.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(...args){
        IDBObjectStore.prototype.put=put;
        throw new DOMException('测试存储失败','QuotaExceededError');
      };
    });
    await chosen.getByLabel('横坐标',{exact:true}).fill('-391');
    await chosen.getByRole('button',{name:'固定位置',exact:true}).click();
    await chosen.getByRole('alert').filter({hasText:'测试存储失败'}).waitFor();
    assert.equal(await chosen.getByLabel('横坐标',{exact:true}).inputValue(),'-391');
    await exportArchive(restored,expected);

    const released=applyCli(expected,[viewEdit([{type:'position.remove',id:'sample:a'}])],'release');
    await chosen.getByRole('button',{name:'解除固定',exact:true}).click();
    await saved(restored);
    await chosen.getByText(/自动布局/).waitFor();
    await restored.waitForFunction(previous=>{
      const point=window.__spatialDebug.diagnose().nodes.find(item=>item.entityId==='sample:a')?.projectionPosition;
      return Array.isArray(point)&&point.join(',')!==previous;
    },fixedPositions['sample:a'].join(','));
    await exportArchive(restored,released);
    await chosen.getByRole('button',{name:'撤销布局',exact:true}).click();
    await saved(restored);
    await chosen.getByText(/已固定/).waitFor();
    await exportArchive(restored,expected);
    await chosen.getByRole('button',{name:'重做布局',exact:true}).click();
    await saved(restored);
    await chosen.getByText(/自动布局/).waitFor();
    await exportArchive(restored,released);
    console.log('PASS three fixed positions, fourth automatic, durable rollback, undo/redo and GUI/CLI layout parity');
  }finally{
    await browser.close();
    for(const name of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,name));
    fs.rmdirSync(directory);
  }
}

run().catch(error=>{console.error(error);process.exitCode=1;});
