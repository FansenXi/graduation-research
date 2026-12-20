// Run from sw: MAILUO_EDGE=/path/to/chromium node tests/browser/canvas-png-relation-overlays.cjs
const assert=require('node:assert/strict');
const {build}=require('esbuild');
const {chromium}=require('playwright-core');

(async()=>{
  const bundle=await build({entryPoints:['apps/web-react/src/spatial/canvas-png.ts'],bundle:true,write:false,
    format:'iife',globalName:'pngExport',platform:'browser',logLevel:'silent'});
  const browser=await chromium.launch({headless:true,...(process.env.MAILUO_EDGE?{executablePath:process.env.MAILUO_EDGE}:{channel:'msedge'})});
  try{
    const page=await browser.newPage({viewport:{width:500,height:300}});
    await page.setContent(`<style>
      body{margin:0} #host{position:relative;width:400px;height:250px}
      canvas{position:absolute;inset:0} #overlay{position:absolute;inset:0}
      [data-relation-caption]{position:absolute;box-sizing:border-box;left:180px;top:80px;width:58px;
        padding:2px 5px;border:1px solid #3a5362;border-radius:5px;white-space:normal;overflow-wrap:anywhere;
        font:14px sans-serif;line-height:1.35;text-align:center;color:#c5e2ef;background:#12212b}
      [data-relation-caption]:is(:hover,:focus-visible,[aria-pressed=true],[data-traced]){color:#fff;background:#1c4155;border-color:#9edcf7}
      [data-relation-leader]{position:absolute;left:0;top:0;height:1px;width:95px;background:#92b6ca;
        transform-origin:left center;transform:translate(70px,40px) rotate(0.3rad)}
      [data-relation-leader]::before{content:'';position:absolute;width:5px;height:5px;top:-2px;left:-2px;border-radius:50%;background:inherit}
    </style><div id="host"><canvas width="400" height="250"></canvas><div id="overlay">
      <div data-relation-leader="line"></div><button data-authored-edge-label="line" data-relation-caption="display" aria-pressed="true" data-traced="1">共同研究与资料整理</button>
    </div></div>`);
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const result=await page.evaluate(async()=>{
      const host=document.querySelector('#host'),canvas=host.querySelector('canvas'),caption=host.querySelector('button');
      caption.focus();
      const fills=[],arcs=[],boxes=[],rects=[];
      const originalText=CanvasRenderingContext2D.prototype.fillText,originalArc=CanvasRenderingContext2D.prototype.arc;
      const originalFill=CanvasRenderingContext2D.prototype.fill,originalRect=CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillText=function(text,x,y,...rest){fills.push({text,x,y,color:this.fillStyle});return originalText.call(this,text,x,y,...rest);};
      CanvasRenderingContext2D.prototype.arc=function(x,y,r,...rest){arcs.push({x,y,r});return originalArc.call(this,x,y,r,...rest);};
      CanvasRenderingContext2D.prototype.fill=function(...args){boxes.push(this.fillStyle);return originalFill.apply(this,args);};
      CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h){rects.push({w,h,color:this.fillStyle,rotation:this.getTransform().b});return originalRect.call(this,x,y,w,h);};
      const labels=new Map([['node',{visible:true,anchorX:300,anchorY:180,markerRadius:3,x:285,y:175,width:30,height:20}]]);
      const blob=await pngExport.captureCanvasPng(host,canvas,()=>{}, {records:[{renderId:'node',layerId:'one',topic:{}}],labels,edges:[]});
      const bitmap=await createImageBitmap(blob);
      return {fills,arcs,boxes,rects,width:bitmap.width,height:bitmap.height,hoverColor:getComputedStyle(caption).color};
    });
    assert.equal(result.hoverColor,'rgb(255, 255, 255)','fixture should exercise temporary highlighting');
    assert.ok(result.fills.length>3,'caption text must be painted');
    assert.ok(new Set(result.fills.map(item=>Math.round(item.y))).size>=2,'wrapped lines must use their DOM positions');
    assert.ok(result.fills.every(item=>item.color==='#c5e2ef'),'export must use the ordinary caption text colour');
    assert.ok(result.boxes.includes('#12212b'),'export must use the ordinary caption background');
    assert.ok(result.arcs.some(item=>item.r===2.5),'leader anchor must be painted');
    assert.ok(result.rects.some(item=>item.color==='#92b6ca'&&item.w===95&&Math.abs(item.rotation)>.1),'leader line must retain its rotation');
    assert.ok(result.width>=270,'crop must include the leader as well as the node');
    await page.setContent(`<style>
      body{margin:0} #host{position:relative;width:400px;height:250px} canvas,[data-authored-edge-labels]{position:absolute;inset:0}
      [data-relation-caption]{position:absolute;left:30px;top:30px;width:60px;height:40px;overflow:hidden;border:0;background:transparent;color:#123456}
      [data-link-mark]{position:absolute;width:20px;height:20px;border-radius:5px;background:#dd2200;color:#ffffff;font: bold 14px sans-serif}
      [data-link-mark]::before{content:"#";font-size:9px}
      [data-link-mark]::after{content:attr(data-link-mark)}
      [data-relation-caption] [data-link-mark]{left:50px;top:10px}
      [data-relation-caption][data-traced] [data-link-mark]{background:#00ff00;color:#000000}
      #direct{left:150px;top:30px} #hidden{left:210px;top:30px;display:none}
      #transparent{left:240px;top:30px;opacity:0}
    </style><div id="host"><canvas width="400" height="250"></canvas><div data-authored-edge-labels>
      <button data-authored-edge-label data-relation-caption data-traced="1" style="opacity:.5">标题<span data-link-mark="1"></span></button>
      <span id="direct" data-link-mark="12" data-link-end="node"></span>
      <span id="hidden" data-link-mark="3"></span><span id="transparent" data-link-mark="4"></span>
    </div></div>`);
    const marks=await page.evaluate(async()=>{
      const host=document.querySelector('#host'),canvas=host.querySelector('canvas');
      const calls=[];const fillText=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(value,x,y,...rest){calls.push({value,x,y,width:this.measureText(value).width,alpha:this.globalAlpha,color:this.fillStyle,align:this.textAlign,baseline:this.textBaseline});return fillText.call(this,value,x,y,...rest);};
      const blob=await pngExport.captureCanvasPng(host,canvas,()=>{}),bitmap=await createImageBitmap(blob);
      const labels=new Map([['node',{visible:true,anchorX:300,anchorY:180,markerRadius:3,x:285,y:175,width:30,height:20}]]);
      const cropped=await createImageBitmap(await pngExport.captureCanvasPng(host,canvas,()=>{},
        {records:[{renderId:'node',layerId:'one',topic:{}}],labels,edges:[]}));
      const copy=document.createElement('canvas');copy.width=bitmap.width;copy.height=bitmap.height;
      const ctx=copy.getContext('2d');ctx.drawImage(bitmap,0,0);
      const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
      return {calls,croppedWidth:cropped.width,inside:pixel(84,45),outside:pixel(92,45),direct:pixel(153,34),hidden:pixel(213,34),transparent:pixel(243,34)};
    });
    const nested=marks.calls.find(call=>call.value==='1'),direct=marks.calls.find(call=>call.value==='12');
    for(const [digits,cx,cy,alpha] of [[nested,90,50,.5],[direct,160,40,1]]){
      const prefix=marks.calls.find(c=>c.value==='#'&&c.y===cy);
      assert.ok(prefix,'the number must keep its prefix in PNG');
      for(const part of [prefix,digits])
        assert.deepEqual([part.y,part.alpha,part.color,part.align,part.baseline],[cy,alpha,'#ffffff','center','middle']);
      assert.equal(prefix.x+prefix.width/2,digits.x-digits.width/2,'prefix meets digits');
      assert.equal((prefix.x-prefix.width/2+digits.x+digits.width/2)/2,cx,'center the full number');
    }
    assert.ok(marks.calls.some(call=>call.value==='标'),'caption title remains painted');
    assert.ok(!marks.calls.some(call=>call.value==='3'||call.value==='4'),'hidden and transparent marks are omitted');
    assert.ok(marks.inside[0]>180&&marks.inside[3]>=125&&marks.inside[3]<=130,'clipped mark retains background and ancestor opacity');
    assert.equal(marks.outside[3],0,'ancestor overflow clips the mark');
    assert.ok(marks.direct[0]>180&&marks.direct[3]===255,'direct mark background is painted');
    assert.equal(marks.hidden[3],0);assert.equal(marks.transparent[3],0);
    assert.ok(marks.croppedWidth>=300,'crop includes the visible part of the nested mark');
    const trace=await page.evaluate(async()=>{
      const host=document.querySelector('#host'),canvas=host.querySelector('canvas');
      const style=document.createElement('style');
      style.textContent='.spatial-label{position:absolute;left:10px;top:160px;width:70px;height:30px;background:#b35224}'+
        '.spatial-label[data-traced]{background:#00ff00}';
      document.head.append(style);
      const label=document.createElement('div');
      label.className='spatial-label';label.dataset.traced='display';
      host.append(label);
      const blob=await pngExport.captureCanvasPng(host,canvas,()=>{});
      const bitmap=await createImageBitmap(blob);
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.canvas.width=bitmap.width;ctx.canvas.height=bitmap.height;
      ctx.drawImage(bitmap,0,0);
      return {id:label.dataset.traced,screen:getComputedStyle(label).backgroundColor,
        png:[...ctx.getImageData(16,166,1,1).data]};
    });
    assert.deepEqual(trace,{id:'display',screen:'rgb(0, 255, 0)',png:[179,82,36,255]});
    console.log('PASS relation caption, endpoint marks, trace restoration and leader PNG overlay');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
