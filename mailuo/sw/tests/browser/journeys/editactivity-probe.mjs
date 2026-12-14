// Read-only, frame-based observation of trusted browser inputs. The browser's
// event timestamp is the origin; Playwright polling and screenshots are outside
// the measured interval. An animation callback is a paint opportunity, not a
// physical display measurement. Conditions describe visible user outcomes.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

function install(spec){
  const inputEvent=spec.event==='click'?'pointerdown':spec.event;
  const initial=window.__spatialDebug?.diagnose?.();
  const baseline=initial?.nodes?.find(n=>n.renderId===spec.renderId)?.screen;
  const before=new Set((initial?.nodes??[]).filter(n=>n.kind==='record'&&n.frame?.visible).map(n=>n.renderId));
  const sample=window.__activityProbe={name:spec.name,event:inputEvent,activation:spec.event,key:spec.key??null,
    feedbackCriterion:spec.feedback,completeCriterion:spec.complete,
    started:false,initialSerial:initial?.currentFrameSerial??null,feedbackMs:null,completeMs:null};
  const visible=el=>!!el&&el.getClientRects().length>0&&el.checkVisibility({opacityProperty:true,visibilityProperty:true});
  const text=(selector,value,exact=false)=>[...document.querySelectorAll(selector)].some(el=>visible(el)&&
    (exact?el.textContent.trim()===value:el.textContent.includes(value)));
  let released=false,trigger;
  function check(c,scene){
    if(c.all)return c.all.every(x=>check(x,scene));
    if(c.any)return c.any.some(x=>check(x,scene));
    switch(c.kind){
      case 'button':return [...document.querySelectorAll('button')].some(el=>visible(el)&&
        (el.getAttribute('aria-label')===c.name||el.textContent.trim()===c.name)&&(!c.enabled||!el.disabled));
      case 'text':return text(c.selector??'body *',c.value,!!c.exact);
      case 'label':return text('.spatial-label .spatial-label-text',c.name,true);
      case 'selected':return text('.spatial-label[data-selected="true"] .spatial-label-text',c.name,true);
      case 'value':{const el=document.querySelector(c.selector);return visible(el)&&el.value===c.value;}
      case 'visible':return [...document.querySelectorAll(c.selector)].some(visible);
      case 'hidden':return ![...document.querySelectorAll(c.selector)].some(visible);
      case 'pending':{
        const button=c.selector?document.querySelector(c.selector):trigger;
        if(!visible(button)||!button.matches('[data-edit-pending][aria-busy="true"]'))return false;
        const {left,top,width,height}=button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(left+width/2,top+height/2));
      }
      case 'pressed':return [...document.querySelectorAll('button')].some(el=>visible(el)&&
        (el.getAttribute('aria-label')===c.name||el.textContent.trim()===c.name)&&el.getAttribute('aria-pressed')==='true');
      case 'request':return performance.getEntriesByType('resource').some(r=>r.initiatorType==='fetch'&&
        r.startTime>=sample.start&&r.name.endsWith('/'+c.operation)&&r.responseEnd>0&&r.responseStatus===200);
      case 'pendingNode':return text('.pending-node',c.name);
      case 'geometry':{
        if(!scene||document.querySelector('.canvas-frame[data-projection-pending="true"]'))return false;
        const nodes=scene.nodes.filter(n=>n.kind==='record'&&n.frame?.visible);
        if(nodes.length!==c.count||!Number.isInteger(scene.currentFrameSerial)||scene.currentFrameSerial<=(sample.initialSerial??0))return false;
        if(c.added!==undefined&&nodes.filter(n=>!before.has(n.renderId)).length!==c.added)return false;
        if(c.names&&!c.names.every(name=>[...document.querySelectorAll('.spatial-label')].some(el=>
          visible(el)&&el.querySelector('.spatial-label-text')?.textContent===name&&nodes.some(n=>n.renderId===el.dataset.renderId))))return false;
        sample.canvasFrameSerial=scene.currentFrameSerial;
        if(Number.isFinite(scene.firstPublishedAt))sample.publishedMs=+(scene.firstPublishedAt-sample.start).toFixed(2);
        return true;
      }
      case 'moved':{
        const node=scene?.nodes.find(n=>n.renderId===spec.renderId&&n.frame?.visible);
        if(!node||!baseline)return false;
        const dx=node.screen.x-baseline.x,dy=node.screen.y-baseline.y;
        if(c.final){
          const committed=performance.getEntriesByType('resource').some(r=>r.initiatorType==='fetch'&&
            r.startTime>=sample.start&&r.name.endsWith('/commit-position-offset')&&r.responseEnd>0&&r.responseStatus===200);
          return released&&committed&&Math.hypot(dx-c.dx,dy-c.dy)<3;
        }
        return Math.hypot(dx,dy)>2;
      }
      default:throw Error('Unknown condition '+c.kind);
    }
  }
  const listener=event=>{
    if(!event.isTrusted||(spec.key&&event.key!==spec.key)||(inputEvent==='pointerdown'&&event.button!==0))return;
    if(spec.event==='pointermove'&&Math.hypot(event.clientX-spec.from.x,event.clientY-spec.from.y)<5)return;
    document.removeEventListener(inputEvent,listener,true);
    trigger=event.target instanceof Element?event.target.closest('button'):null;
    sample.started=true;sample.start=event.timeStamp;
    sample.dispatchMs=+(performance.now()-sample.start).toFixed(2);
    sample.eventMarker=window.__journeyTiming?.mark(event);
    if(spec.event==='click')document.addEventListener('click',e=>{
      if(e.isTrusted)sample.clickMs=+(e.timeStamp-sample.start).toFixed(2);
    },{capture:true,once:true});
    if(spec.event==='pointermove')document.addEventListener('pointerup',e=>{
      if(e.isTrusted){released=true;sample.releaseMs=+(e.timeStamp-sample.start).toFixed(2);
        sample.releaseDispatchMs=+(performance.now()-e.timeStamp).toFixed(2);}
    },{capture:true,once:true});
    function frame(){
      const now=performance.now(),ms=+(now-sample.start).toFixed(2);
      sample.firstFrameMs??=ms;
      const scene=spec.scene?window.__spatialDebug?.diagnose?.():null;
      if(sample.feedbackMs===null&&check(spec.feedback,scene))sample.feedbackMs=ms;
      if(check(spec.complete,scene)){
        sample.completeMs=ms;
        if(sample.releaseMs!==undefined)sample.releaseToCompleteMs=+(ms-sample.releaseMs).toFixed(2);
        if(sample.feedbackMs===null)sample.feedbackMs=ms;
        sample.requests=performance.getEntriesByType('resource').filter(r=>r.initiatorType==='fetch'&&r.startTime>=sample.start)
          .map(r=>({operation:new URL(r.name).pathname.split('/').at(-1),startMs:+(r.startTime-sample.start).toFixed(2),
            responseMs:+(r.responseEnd-sample.start).toFixed(2),status:r.responseStatus}));
        sample.done=true;return;
      }
      if(ms<18000)requestAnimationFrame(frame);else{sample.timeout=true;sample.done=true;}
    }
    requestAnimationFrame(frame);
  };
  document.addEventListener(inputEvent,listener,true);
}

export function activityProbe({page,dir}){
  const report={budgetMs:50,method:'Trusted pointerdown, keydown, input or threshold-crossing pointermove timestamp to first requestAnimationFrame observing the described feedback or result; callback precedes physical paint. For drags, completeMs includes the gesture, releaseMs is the time until pointerup, and releaseToCompleteMs is the wait after pointerup.',samples:[],errors:[],fieldRequests:[]};
  let writes=Promise.resolve();
  const save=()=>{
    const body=JSON.stringify(report,null,2);
    writes=writes.then(()=>writeFile(join(dir,'activity-timings.json'),body));
    return writes;
  };
  const note=issue=>{report.errors.push(issue);void save().catch(()=>{});};
  const fieldRequests=new WeakMap();
  page.on('request',request=>{
    const operation=new URL(request.url()).pathname.split('/').at(-1);
    if(!['preview-field-intent','commit-field-intent'].includes(operation))return;
    const body=request.postDataJSON();
    const entry={operation,revision:body?.expectedRevision,requestId:body?.requestId,
      group:body?.intent?.groupId,edits:body?.intent?.edits};
    report.fieldRequests.push(entry);fieldRequests.set(request,entry);
  });
  page.on('response',response=>{const entry=fieldRequests.get(response.request());if(entry)entry.status=response.status();});
  page.on('pageerror',e=>note({kind:'pageerror',message:e.message}));
  page.on('requestfailed',r=>note({kind:'requestfailed',method:r.method(),path:new URL(r.url()).pathname,error:r.failure()?.errorText}));
  page.on('response',r=>{if(r.status()>=400)note({kind:'http',status:r.status(),path:new URL(r.url()).pathname});});
  return async function measure(spec,action){
    await page.evaluate(install,spec);
    let error;
    try{
      await action();
      await page.waitForFunction(()=>window.__activityProbe?.done,null,{timeout:20000});
    }catch(e){error=e;}
    const sample=await page.evaluate(()=>window.__activityProbe);
    sample.feedbackWithin50ms=sample.feedbackMs!==null&&sample.feedbackMs<=50;
    sample.completeWithin50ms=sample.completeMs!==null&&sample.completeMs<=50;
    if(sample.releaseMs!==undefined){
      sample.releaseToCompleteWithin50ms=Number.isFinite(sample.releaseToCompleteMs)&&sample.releaseToCompleteMs<=50;
    }
    report.samples.push(sample);await save();
    console.log(spec.name,JSON.stringify({feedback:sample.feedbackMs,complete:sample.completeMs,gestureUntilRelease:sample.releaseMs,releaseToComplete:sample.releaseToCompleteMs}));
    if(error)throw error;
    assert.ok(sample.started&&sample.done&&!sample.timeout,'未观察到真实输入或预期结果：'+spec.name);
    assert.ok(sample.feedbackMs!==null&&sample.completeMs!==null&&sample.completeMs>=sample.feedbackMs);
    return sample;
  };
}
