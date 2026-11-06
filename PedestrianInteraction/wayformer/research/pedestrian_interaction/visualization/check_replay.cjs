const {chromium}=require('C:/Users/UID06604/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const fs=require('fs');
const path=require('path');
(async()=>{
 const out=__dirname;const browser=await chromium.launch({headless:true,channel:'msedge'});
 const page=await browser.newPage({viewport:{width:900,height:1100},deviceScaleFactor:1});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('file:///'+path.join(out,'pedestrian-evaluation-replay.html').replaceAll('\\','/'));
 const frame=page.frameLocator('iframe');await frame.locator('#ped-eval-replay').waitFor();
 await frame.locator('#ped-time').waitFor();await page.waitForTimeout(800);
 const checks=[];
 for(const width of [320,736,1024]){
  await page.setViewportSize({width,height:1100});await page.waitForTimeout(150);
  const report=await frame.locator('#ped-eval-replay').evaluate(el=>({width:el.getBoundingClientRect().width,scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,paths:el.querySelectorAll('svg path').length,metrics:el.querySelector('#ped-metrics').textContent}));
  if(report.scroll>report.client+1||report.paths<4)throw Error('Layout or plot failure '+JSON.stringify(report));checks.push({width,...report});
 }
 await page.setViewportSize({width:900,height:1100});
 await frame.locator('#ped-play').click();await page.waitForTimeout(350);await frame.locator('#ped-play').click();
 const clock=await frame.locator('#ped-clock').innerText();if(clock==='0.0秒')throw Error('Playback did not advance');
 await frame.locator('#ped-model').selectOption('vehicle_v3_2s_6p5s');await frame.locator('#ped-candidates').check();await frame.locator('#ped-best').check();
 const count=await frame.locator('svg path').count();if(count<8)throw Error('Candidate toggle failed');
 await frame.locator('#ped-candidates').uncheck();
 await frame.locator('#ped-model').selectOption('bicycle_1s_epoch54');await frame.locator('#ped-case').selectOption('C006');
 await frame.locator('#ped-time').fill('3');await frame.locator('#ped-time').dispatchEvent('input');
 await page.screenshot({path:path.join(out,'recorded_replay_preview.png'),fullPage:true});
 await frame.locator('#ped-case').selectOption('S0032');await frame.locator('#ped-action').selectOption('1');
 await frame.locator('#ped-time').fill('3.5');await frame.locator('#ped-time').dispatchEvent('input');
 await page.screenshot({path:path.join(out,'interaction_replay_preview.png'),fullPage:true});
 const mechanism=await frame.locator('#ped-metrics').innerText();if(!mechanism.includes('发生接触'))throw Error('Wrong mechanism case or metrics: '+mechanism);
 if(!(await frame.locator('#ped-candidates-label').isHidden()))throw Error('Wrong controls shown for mechanism');
 await frame.locator('#ped-action').selectOption('2');const changed=await frame.locator('#ped-metrics').innerText();if(changed===mechanism)throw Error('Action change did not update result');
 const identifiers=await frame.locator('#ped-case option').evaluateAll(options=>options.map(o=>o.value));
 for(const identifier of identifiers){await frame.locator('#ped-case').selectOption(identifier);const valid=await frame.locator('svg').evaluate(el=>!el.innerHTML.includes('NaN')&&el.querySelectorAll('path').length>=3);if(!valid)throw Error('Invalid plot '+identifier);}
 await page.emulateMedia({colorScheme:'dark'});await page.setViewportSize({width:320,height:1100});await frame.locator('#ped-case').selectOption('C007');await page.screenshot({path:path.join(out,'mobile_dark_preview.png'),fullPage:true});
 if(errors.length)throw Error(JSON.stringify(errors));
 fs.writeFileSync(path.join(out,'browser_validation.json'),JSON.stringify({status:'PASSED',checks,all_cases_checked:identifiers.length,playback_clock:clock,candidate_paths:count,mechanism_metrics:mechanism,dark_mobile_checked:true,page_errors:errors},null,2));
 console.log(JSON.stringify({status:'PASSED',widths:checks.map(x=>x.width),candidate_paths:count,playback_clock:clock}));await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
