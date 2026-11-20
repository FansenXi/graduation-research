'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const origin=process.env.MAILUO_BASE_URL||'http://127.0.0.1:8399';
const evidence=process.env.MAILUO_BROWSER_EVIDENCE;
const graph=require('../fixtures/authored-view-two-layers.json');
const scenario=structuredClone(graph);
scenario.schema.relationTypes[0].roles.sender.label='写信人';
scenario.schema.relationTypes[0].roles.recipient.label='收信人';
scenario.schema.relationTypes.push({id:'fixture.commission',version:1,label:'委托制作',
  roles:{client:{min:1,max:1,label:'委托人'},worker:{min:1,max:1,label:'制造者'}},
  fields:[{id:'source_id',dataType:'source-reference'}]});
scenario.relations.push({id:'relation:commission',typeId:'fixture.commission',schemaVersion:1,
  roles:{client:['person:b'],worker:['person:a']},fields:{source_id:'source:contract'}});
scenario.sources.push({id:'source:contract',title:'制作合同'});
scenario.views[0].authoredDisplay.relationDisplays.push({id:'display:commission',relationId:'relation:commission',layerId:'layer:letters',
  branches:[{id:'client',role:'client',participantId:'person:b',nodeDisplayId:'node:b:letters'},
    {id:'worker',role:'worker',participantId:'person:a',nodeDisplayId:'node:a:letters'}]});

async function run(){
  const {decodeZip}=await import('../../dist/archive-engine/src/index.js');
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    for(const renderer of ['2d','3d']){
      const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      await page.goto(new URL(`?renderer=${renderer}`,origin).href);
      await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({
        name:'两种关系.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(scenario)),
      });
      const input=page.getByRole('textbox',{name:'搜索知识对象'});
      await input.focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.activeElement.textContent.trim()),'查找可见关系');
      await page.keyboard.press('Enter');
      const lookup=page.getByRole('searchbox',{name:'按名称查找可见关系'});
      await lookup.waitFor();
      await page.keyboard.press('Tab');
      assert.equal(await lookup.evaluate(node=>node===document.activeElement),true);
      await page.keyboard.type('委托人');
      const choice=page.getByRole('button',{name:'委托制作 · 通信 · 委托人 · 乙',exact:true});
      await choice.waitFor();
      assert.equal(await lookup.inputValue(),'委托人');
      await page.keyboard.press('Tab');
      assert.equal(await choice.evaluate(node=>node===document.activeElement),true,
        await page.evaluate(()=>`focus on ${document.activeElement?.outerHTML.slice(0,250)}`));
      await page.keyboard.press('Enter');
      const detail=page.getByRole('region',{name:'关系详情',exact:true});
      await detail.getByText('制作合同',{exact:true}).waitFor();
      assert.equal(await detail.evaluate(node=>node===document.activeElement),true);
      assert.equal(await detail.getByText('通信来源',{exact:true}).count(),0);
      if(evidence){
        fs.mkdirSync(evidence,{recursive:true});
        await page.screenshot({path:path.join(evidence,`relation-keyboard-${renderer}.png`)});
      }
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      assert.equal(await choice.evaluate(node=>node===document.activeElement),true);
      await lookup.fill('通信 人物 收信人');
      const letter=page.getByRole('button',{name:'通信别名 · 人物 · 收信人 · 乙',exact:true});
      await letter.focus();
      await page.keyboard.press('Enter');
      await detail.getByText('通信来源',{exact:true}).waitFor();
      assert.equal(await detail.getByText('制作合同',{exact:true}).count(),0);
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'导出 ZIP',exact:true}).click();
      const files=decodeZip(fs.readFileSync(await (await download).path()));
      assert.deepEqual(JSON.parse(files['relations.json']),scenario.relations);
      assert.deepEqual(JSON.parse(files['sources.json']),scenario.sources);
      assert.deepEqual(JSON.parse(files['views.json']),scenario.views);
      await page.close();
      console.log(`PASS ${renderer} keyboard-only branch inspection, two relationship sources and focus return`);
    }
  }finally{await browser.close();}
}
run().catch(error=>{console.error(error);process.exitCode=1;});
