const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const baseUrl=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173').replace(/\/$/,'');
const evidenceDir=process.env.MAILUO_BROWSER_EVIDENCE;
(async()=>{
 const browser=await chromium.launch({headless:true,
  ...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900},locale:"zh-CN"});
  await page.goto(baseUrl+'/motion-lab.html');
  const scene=page.getByLabel('场景'),state=page.locator('output');
  const canvas=page.locator('canvas');
  const box=await canvas.boundingBox();
  async function wheel(delta){
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(0,delta);
  }
  await scene.selectOption('multi');
  await wheel(-1100);
  await page.getByText('专题结构 · 工匠制造 / 航海与经度',{exact:true}).waitFor();
  await scene.selectOption('remap');
  await page.evaluate(()=>{
    const canvas=document.querySelector('canvas');
    const stream=canvas.captureStream(30);
    const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});
    const chunks=[];
    recorder.ondataavailable=event=>chunks.push(event.data);
    const ready=new Promise(resolve=>{
      recorder.onstop=()=>{
        stream.getTracks().forEach(track=>track.stop());
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}));
      };
    });
    window.labRecording={recorder,ready};
    recorder.start();
  });
  await page.waitForTimeout(400);
  await wheel(-2700);
  await page.waitForFunction(()=>Number(document.querySelector('output').dataset.cameraZ)<-10.95);
  await page.getByLabel('微观活动').selectOption('voyage');
  await page.waitForFunction(()=>Number(document.querySelector('output').dataset.cameraX)>1.99);
  await wheel(2700);
  await page.waitForFunction(()=>document.querySelector('output').dataset.macroTarget==='航海与经度'&&
    Number(document.querySelector('output').dataset.cameraZ)>12&&Number(document.querySelector('output').dataset.cameraX)>3.99);
  assert.match(await state.innerText(),/返回 航海与经度/);
  if(evidenceDir){
    fs.mkdirSync(evidenceDir,{recursive:true});
    await page.screenshot({path:path.join(evidenceDir,'motion-lab-remap.png')});
  }
  await page.waitForTimeout(500);
  const data=await page.evaluate(()=>{window.labRecording.recorder.stop();return window.labRecording.ready;});
  const buffer=Buffer.from(data,'base64');
  assert.ok(buffer.length>4096);
  if(evidenceDir)fs.writeFileSync(path.join(evidenceDir,'motion-lab-remap.webm'),buffer);
  console.log('PASS recorded Motion Lab traversal and cross-anchor exit:',buffer.length,'bytes');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
