const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');

const base=process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173/';
const fixture=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../fixtures/authored-view-two-layers.json'),'utf8'));
const input=page=>page.locator('input[accept=".json,.zip"]');
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const resume=page=>page.getByRole('link',{name:'继续上次的工作区'});
const file=(value,name='workspace.json')=>({name,mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))});

async function run(){
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
    const packs=[];
    page.on('request',request=>{if(new URL(request.url()).pathname.includes('/packs/'))packs.push(request.url());});
    await page.goto(base);
    await button(page,'导入工作区').waitFor();
    assert.equal(await page.locator('canvas').count(),0);
    assert.equal(await resume(page).count(),0);
    assert.deepEqual(packs,[]);
    if(process.env.MAILUO_BROWSER_EVIDENCE)await page.screenshot({path:path.join(process.env.MAILUO_BROWSER_EVIDENCE,'workspace-home.png')});

    await input(page).setInputFiles(file({format:'invalid'}));
    await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
    await page.getByRole('alert').filter({hasText:'导入失败'}).waitFor();
    assert.equal(await resume(page).count(),0);
    await button(page,'新建工作区').click();
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    const blankUrl=page.url();
    assert.ok(new URL(blankUrl).searchParams.get('workspace'));
    await button(page,'返回工作区首页').click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'保留草稿并继续'}).click();
    await button(page,'导入工作区').waitFor();
    assert.equal(new URL(await resume(page).getAttribute('href'),base).href,blankUrl);

    await input(page).setInputFiles(file(fixture));
    await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
    await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    const importUrl=page.url();
    assert.notEqual(importUrl,blankUrl);
    await button(page,'返回工作区首页').click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'保留草稿并继续'}).click();
    await resume(page).waitFor();
    assert.equal(new URL(await resume(page).getAttribute('href'),base).href,importUrl);
    await resume(page).click();
    await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    assert.equal(page.url(),importUrl);
    const selection=page.waitForEvent('filechooser');
    await button(page,'导入到新工作区').click();
    await page.getByRole('dialog',{name:'未保存的修改'}).getByRole('button',{name:'保留草稿并继续'}).click();
    const tiny={...fixture,id:'independent:tiny',records:[],relations:[],sources:[],views:[]};
    await(await selection).setFiles(file(tiny));
    await page.getByRole('dialog',{name:'导入工作区副本'}).getByRole('button',{name:'导入副本'}).click();
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    assert.notEqual(page.url(),importUrl);
    await page.goto(importUrl);
    await page.getByRole('group',{name:'当前视图图层'}).waitFor();
    await page.goto(blankUrl);
    await page.getByRole('heading',{name:'空工作区'}).waitFor();
    await page.goto(new URL('?pack=history-seed&renderer=2d',base).href);
    await page.getByRole('heading',{name:'知识的形成与传递'}).waitFor();
    assert.ok(packs.length>0);
    console.log('PASS start without a corpus, invalid import, create, isolated import, resume and explicit legacy corpus');
  }finally{await browser.close();}
}

run().catch(error=>{console.error(error);process.exitCode=1;});
