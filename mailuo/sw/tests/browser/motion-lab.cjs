const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.MAILUO_PLAYWRIGHT_MODULE||'playwright-core');
const baseUrl=(process.env.MAILUO_BASE_URL||'http://127.0.0.1:5173').replace(/\/$/,'');
const evidenceDir=process.env.MAILUO_BROWSER_EVIDENCE;
async function verifyTraceRoundTrip(browser,page,wheel){
  await page.getByLabel('场景').selectOption('entry');
  const settings=[
    ['镜头倾角','6'],['镜头朝向','12'],['镜头阻尼','90'],['焦平面距离','10'],
    ['前景淡出','0.62'],['背景淡出','0.31'],['双指灵敏度','1.25'],['切层滞回','0.2'],['景深模糊','0.65'],
  ];
  for(const [label,value] of settings)await page.getByLabel(label,{exact:true}).fill(value);
  const canvas=page.locator('canvas');
  const blurred=await canvas.screenshot();
  await page.getByLabel('景深模糊').fill('0');
  assert.notDeepEqual(await canvas.screenshot(),blurred);
  await page.getByLabel('景深模糊').fill('0.65');
  await page.getByRole('button',{name:'记录轨迹',exact:true}).click();
  await wheel(-1300);
  await page.waitForFunction(()=>Number(document.querySelector('output').dataset.cameraZ)<.5);
  await page.getByRole('button',{name:'结束记录',exact:true}).click();
  const pending=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出轨迹',exact:true}).click();
  const raw=fs.readFileSync(await (await pending).path());
  const trace=JSON.parse(raw);
  assert.equal(trace.formatVersion,1);
  assert.equal(trace.inputs.length,1);
  assert.ok(trace.frames.length>2);
  assert.ok(Math.abs(trace.frames.at(-1).position[0]+1)<.1);
  const independent=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
  await independent.goto(baseUrl+'/motion-lab.html');
  const file=independent.locator('#trace-file');
  await file.setInputFiles({name:'motion.json',mimeType:'application/json',buffer:raw});
  await independent.getByText('已导入轨迹，可重播',{exact:true}).waitFor();
  await independent.getByRole('button',{name:'重播轨迹',exact:true}).click();
  await independent.waitForFunction(()=>!document.querySelector('#replay').disabled);
  for(const [label,value] of settings)assert.equal(await independent.getByLabel(label,{exact:true}).inputValue(),value);
  assert.equal(Number(await independent.locator('output').getAttribute('data-camera-z')),
    +trace.frames.at(-1).position[2].toFixed(3));
  await file.setInputFiles({name:'broken.json',mimeType:'application/json',buffer:Buffer.from('{}')});
  await independent.getByText('无法读取轨迹，请选择有效的轨迹 JSON',{exact:true}).waitFor();
  assert.ok(await independent.getByRole('button',{name:'重播轨迹',exact:true}).isEnabled());
  await independent.context().close();
  console.log('PASS Motion Lab focus, lens settings, cross-session replay and invalid trace rejection');
}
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
  const section=page.getByRole('button',{name:'钟表制造',exact:true});
  await section.click();
  assert.equal(await section.getAttribute('aria-pressed'),'true');
  const voyageSection=page.getByRole('button',{name:'航海应用',exact:true});
  await voyageSection.click();
  assert.equal(await voyageSection.getAttribute('aria-pressed'),'true');
  assert.equal(await section.getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:'技术传播',exact:true}).click();
  await wheel(-1600);
  await page.locator('#member-label').filter({hasText:/弗罗曼蒂尔/}).waitFor();
  await page.getByRole('heading',{name:'作坊协作与技术传播'}).waitFor();
  await page.locator('#section-members').getByText(/弗罗曼蒂尔/).first().waitFor();
  assert.doesNotMatch(await page.locator('#section-members').innerText(),/乌得勒支/);
  const memberCount=await page.locator('#section-members li').count();
  assert.ok(memberCount>1);
  assert.equal(Number(await page.locator('#section-members').getAttribute('data-graph-members')),memberCount);
  const networkCount=Number(await page.locator('#section-members').getAttribute('data-network-members'));
  assert.ok(networkCount>memberCount,'unfocused records remain in the shared network');
  const panel=page.locator('#section-members');
  const gap=Number(await panel.getAttribute('data-minimum-gap'));
  const before=Number(await panel.getAttribute('data-crossings-before'));
  const after=Number(await panel.getAttribute('data-crossings-after'));
  assert.ok(gap>=.34-1e-8,'layout must preserve minimum node separation');
  const nodeEdgeBefore=Number(await panel.getAttribute('data-node-edge-conflicts-before'));
  const nodeEdgeAfter=Number(await panel.getAttribute('data-node-edge-conflicts-after'));
  assert.ok(nodeEdgeBefore>0,'fixture should contain a line passing through an unrelated node');
  assert.equal(nodeEdgeAfter,0,'rearranging nodes should clear the lines');
  assert.ok(after<=before,'layout should not add crossings to the shared timekeeping network');
  console.log('PASS node-edge clearance', {nodeEdgeBefore,nodeEdgeAfter});
  console.log('PASS layout separation and crossing reduction', {gap,before,after});
  if(evidenceDir){
    fs.mkdirSync(evidenceDir,{recursive:true});
    await page.screenshot({path:path.join(evidenceDir,'motion-lab-shared-network.png')});
  }
  await page.waitForFunction(()=>Number(document.querySelector('output').dataset.cameraZ)<-10.95);
  assert.ok(Math.abs(Number(await state.getAttribute('data-camera-x')))<.02);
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
  await page.locator('#member-label').filter({hasText:/航海计时/}).waitFor();
  assert.equal(Number(await page.locator('#section-members').getAttribute('data-network-members')),networkCount);
  assert.equal(await page.locator('.node-label:visible').count(),1);
  await wheel(2700);
  await page.waitForFunction(()=>document.querySelector('output').dataset.macroTarget==='航海与经度'&&
    Number(document.querySelector('output').dataset.cameraZ)>12&&Number(document.querySelector('output').dataset.sceneX)<-1.99);
  assert.ok(Math.abs(Number(await state.getAttribute('data-camera-x'))-2)<.02,'centered withdrawal keeps lateral camera position');
  assert.match(await state.innerText(),/返回 航海与经度/);
  await page.locator('.node-label[data-active=true]').filter({hasText:'航海与经度'}).waitFor();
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
  await verifyTraceRoundTrip(browser,page,wheel);
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
