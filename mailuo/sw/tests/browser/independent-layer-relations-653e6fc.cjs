'use strict';

// Independent two-relation, two-source check against the separately served candidate.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.MAILUO_PLAYWRIGHT_MODULE || 'playwright-core');
const out = process.env.MAILUO_BROWSER_EVIDENCE;
const base = process.env.MAILUO_BASE_URL;
if (!out || !base) throw Error('Set MAILUO_BROWSER_EVIDENCE and MAILUO_BASE_URL');
const sample = JSON.parse(fs.readFileSync(path.join(out, 'fixture.json'), 'utf8'));
const scenarios = [
  {layer:'通信', relation:'qa:relation:letters', display:'display:letters', branch:'letters:recipient', node:'node:b:letters', label:'甲乙通信', source:'甲乙来源', other:'丙丁来源', pos:{x:0,y:-120}},
  {layer:'人物', relation:'qa:relation:people', display:'display:people', branch:'people:recipient', node:'node:d:people', label:'丙丁通信', source:'丙丁来源', other:'甲乙来源', pos:{x:0,y:120}},
];
const id = (kind, value) => JSON.stringify([kind, 'view:layers', value]);
const results = [];

async function run() {
  const browser = await chromium.launch({headless:true, args:['--use-angle=swiftshader','--enable-unsafe-swiftshader'],
    ...(process.env.MAILUO_EDGE ? {executablePath:process.env.MAILUO_EDGE} : {channel:'msedge'})});
  try {
    for (const renderer of ['2d','3d']) {
      const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN',reducedMotion:'reduce'});
      page.setDefaultTimeout(6000);
      const result = {renderer, checks:[]};
      try {
        if (renderer === '2d') await page.addInitScript(() => {
          const proto=CanvasRenderingContext2D.prototype, paths=new WeakMap();
          const old={clear:proto.clearRect,begin:proto.beginPath,move:proto.moveTo,line:proto.lineTo,stroke:proto.stroke,fill:proto.fillText};
          const atlas=ctx=>!!ctx.canvas.dataset.atlasCanvas;
          const point=(ctx,x,y)=>{const m=ctx.getTransform(),d=Math.min(2,devicePixelRatio||1);return {x:(m.a*x+m.c*y+m.e)/d,y:(m.b*x+m.d*y+m.f)/d};};
          proto.clearRect=function(...a){if(atlas(this))window.__qaSegments=[];return old.clear.apply(this,a);};
          proto.beginPath=function(...a){if(atlas(this))paths.set(this,[]);return old.begin.apply(this,a);};
          proto.moveTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return old.move.call(this,x,y);};
          proto.lineTo=function(x,y){if(atlas(this))paths.get(this)?.push(point(this,x,y));return old.line.call(this,x,y);};
          proto.stroke=function(...a){const p=paths.get(this);if(atlas(this)&&p?.length===2)window.__qaSegments.push({from:p[0],to:p[1]});return old.stroke.apply(this,a);};
          proto.fillText=function(...a){if(atlas(this)){const m=this.getTransform(),d=Math.min(2,devicePixelRatio||1);window.__qaMatrix={x:m.e/d,y:m.f/d,scale:m.a/d};}return old.fill.apply(this,a);};
        });
        await page.goto(new URL(`?renderer=${renderer}`,base).href);
        await page.locator('input[type=file][accept=".json,.zip"]').setInputFiles({name:'independent-two-sources.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(sample))});
        await page.getByRole('status').filter({hasText:'已导入'}).waitFor();
        const list=page.getByRole('complementary',{name:'图层列表'});
        const canvas=page.locator(renderer==='2d'?'canvas.atlas-canvas':'.spatial-canvas-host canvas').first();
        for (const s of scenarios) {
          await list.getByRole('button',{name:`选择「${s.layer}」`,exact:true}).click();
          let points;
          if (renderer==='3d') {
            const ids=[id('relation-display',s.display),id('node-display',s.node)];
            await page.waitForFunction(ids=>ids.every(id=>window.__spatialDebug?.diagnose()?.nodes.some(n=>n.renderId===id&&n.frame?.weight>.99&&n.screen.inFront)),ids);
            points=await page.evaluate(ids=>ids.map(id=>window.__spatialDebug.diagnose().nodes.find(n=>n.renderId===id).screen),ids);
          } else {
            await page.waitForFunction(()=>window.__qaSegments?.length&&window.__qaMatrix);
            points=await page.evaluate(pos=>{const m=window.__qaMatrix, endpoint={x:m.x+m.scale*pos.x,y:m.y+m.scale*pos.y};
              const dist=p=>Math.hypot(p.x-endpoint.x,p.y-endpoint.y);
              const candidates=window.__qaSegments.filter(s=>Math.hypot(s.to.x-s.from.x,s.to.y-s.from.y)>20 && Math.min(dist(s.from),dist(s.to))<2);
              const s=candidates.sort((a,b)=>Math.hypot(b.to.x-b.from.x,b.to.y-b.from.y)-Math.hypot(a.to.x-a.from.x,a.to.y-a.from.y))[0];
              return s?[s.from,s.to]:null;},s.pos);
            assert.ok(points,`2D relation branch missing for ${s.display}`);
          }
          const box=await canvas.boundingBox(), click={x:box.x+(points[0].x+points[1].x)/2,y:box.y+(points[0].y+points[1].y)/2};
          const hit=await page.evaluate(({x,y})=>{const e=document.elementFromPoint(x,y);return {tag:e?.tagName,html:e?.outerHTML.slice(0,180)};},click);
          assert.equal(hit.tag,'CANVAS',`branch point obstructed: ${JSON.stringify({s,click,hit})}`);
          await page.mouse.click(click.x,click.y);
          const scope=page.getByLabel('当前关系线',{exact:true});
          await scope.getByText('技术信息',{exact:true}).click();
          await scope.getByText(s.display,{exact:true}).waitFor();
          await scope.getByText(s.relation,{exact:true}).waitFor();
          await scope.getByText(s.branch,{exact:true}).waitFor();
          await scope.getByText('收件人',{exact:true}).first().waitFor();
          const details=page.getByRole('region',{name:'选中关系'});
          await details.getByText(s.source,{exact:true}).waitFor();
          assert.equal(await details.getByText(s.other,{exact:true}).count(),0,'other relation source must not appear');
          await page.screenshot({path:path.join(out,`relation-${renderer}-${s.display.replaceAll(':','-')}.png`)});
          result.checks.push({layer:s.layer,relation:s.relation,display:s.display,branch:s.branch,role:'recipient',source:s.source,click});
          await page.getByRole('button',{name:'关闭关系详情'}).click();
        }
        result.status='PASS';
      } catch (error) {
        result.status='FAIL'; result.error=String(error.stack||error);
        await page.screenshot({path:path.join(out,`relation-${renderer}-FAIL.png`)}).catch(()=>{});
      } finally {
        results.push(result);
        fs.writeFileSync(path.join(out,'relations-results.json'),JSON.stringify({browser:browser.version(),base,results},null,2));
        console.log(result.status, renderer, JSON.stringify(result.checks),result.error||'');
        await page.close();
      }
    }
  } finally {await browser.close();}
  if(results.some(result=>result.status==='FAIL'))process.exitCode=1;
}
run().catch(error=>{console.error(error);process.exitCode=1;});
