// Read-only timing for one trusted user input. A frame callback is a paint
// opportunity, not physical display time. No screenshots, sleeps or Node-side
// polling are included in the browser-clock interval.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';

function arm(trigger,spec){
  const initial=window.__spatialDebug?.diagnose?.();
  const sample=window.__edgeResponse={name:spec.name,event:spec.event,feedback:null,pendingMs:null,resultMs:null,
    firstFrameMs:null,maxFrameGapMs:0,frameCount:0,initialSerial:initial?.currentFrameSerial??null,started:false};
  const shown=el=>{
    if(!el||!el.isConnected||!el.getClientRects().length||!el.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
    const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight;
  };
  const els=selector=>[...document.querySelectorAll(selector)].filter(shown);
  const condition=c=>{
    if(c.all)return c.all.every(condition);
    if(c.any)return c.any.some(condition);
    switch(c.kind){
      case 'visible':return els(c.selector).length>0;
      case 'hidden':return els(c.selector).length===0;
      case 'text':return els(c.selector).some(el=>c.exact?el.textContent.trim()===c.text:el.textContent.includes(c.text));
      case 'button':return els('button').some(el=>(el.getAttribute('aria-label')===c.label||el.textContent.trim()===c.label)&&(!c.enabled||!el.disabled));
      case 'checkbox':return els('input[type="checkbox"]').some(el=>
        [...el.labels].some(label=>label.textContent.trim()===c.label)&&el.matches(c.disabled?':disabled':':enabled')&&
        (c.checked===undefined||el.checked===c.checked));
      case 'checked':return trigger instanceof HTMLInputElement&&trigger.checked===c.value&&shown(trigger);
      case 'triggerValue':return (trigger instanceof HTMLInputElement||trigger instanceof HTMLTextAreaElement)&&shown(trigger)&&trigger.value===c.value;
      case 'request':return performance.getEntriesByType('resource').some(r=>r.initiatorType==='fetch'&&
        r.startTime>=sample.start&&c.operations.some(op=>r.name.endsWith('/'+op))&&r.responseEnd>0&&r.responseStatus===200);
      case 'value':{const el=document.querySelector(c.selector);return shown(el)&&el.value===c.value;}
      case 'order':{
        const names=els('.authoring-layer-list__select').map(el=>el.getAttribute('aria-label'));
        return JSON.stringify(names)===JSON.stringify(c.names.map(name=>'选择「'+name+'」'));
      }
      case 'scene':{
        if(document.querySelector('.canvas-frame[data-projection-pending="true"]'))return false;
        const d=window.__spatialDebug?.diagnose?.();if(!d)return false;
        if(c.stable&&window.__spatialDebug?.snapshot?.()?.animating!==false)return false;
        const records=d.nodes.filter(n=>n.kind==='record'&&n.frame?.visible);
        if(c.count!==undefined&&records.length!==c.count)return false;
        if(c.names&&!c.names.every(name=>els('.spatial-label').some(el=>{
          const text=el.querySelector('.spatial-label-text'),node=records.find(n=>n.renderId===el.dataset.renderId);
          if(text?.textContent!==name||!node)return false;
          if(!c.readableNames)return true;
          const canvas=document.querySelector('.spatial-canvas-host canvas'),host=canvas?.closest('.spatial-canvas-host');
          if(!canvas||!host||!node.screen?.inFront||node.screen.x<0||node.screen.y<0||node.screen.x>=canvas.clientWidth||node.screen.y>=canvas.clientHeight)return false;
          const canvasRect=canvas.getBoundingClientRect();
          const uncovered=(x,y)=>{const hit=document.elementFromPoint(x,y);return hit===canvas||hit===el||el.contains(hit);};
          if(!uncovered(canvasRect.left+node.screen.x,canvasRect.top+node.screen.y)||Number(getComputedStyle(el).opacity)<.85)return false;
          const range=document.createRange();range.selectNodeContents(text);
          const lines=[...range.getClientRects()],bounds=[el.getBoundingClientRect(),host.getBoundingClientRect()];
          return lines.length>0&&lines.every(r=>r.width>0&&r.height>0&&bounds.every(b=>
            r.left>=b.left-1&&r.top>=b.top-1&&r.right<=b.right+1&&r.bottom<=b.bottom+1)&&
            r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&uncovered((r.left+r.right)/2,(r.top+r.bottom)/2));
        })))return false;
        if(c.expected&&!c.expected.every(item=>records.some(n=>{
          if(n.renderId!==item.renderId||n.layerId!==item.layerId)return false;
          if(!c.inViewport)return true;
          const canvas=document.querySelector('.spatial-canvas-host canvas');
          return !!canvas&&n.screen?.inFront&&n.screen.x>=0&&n.screen.y>=0&&n.screen.x<canvas.clientWidth&&n.screen.y<canvas.clientHeight;
        })))return false;
        if(c.newFrame&&(!Number.isInteger(d.currentFrameSerial)||d.currentFrameSerial<=(sample.initialSerial??0)))return false;
        if(c.newProjection&&(!Number.isFinite(d.firstPublishedAt)||d.firstPublishedAt<sample.start))return false;
        sample.canvasFrameSerial=d.currentFrameSerial;
        if(Number.isFinite(d.firstPublishedAt))sample.publishedMs=+(d.firstPublishedAt-sample.start).toFixed(2);
        return true;
      }
      default:throw Error('Unknown edge criterion '+c.kind);
    }
  };
  const pending=()=>{
    const root=spec.pendingWithin?document.querySelector(spec.pendingWithin):document;
    const target=spec.pendingSelector?document.querySelector(spec.pendingSelector):spec.pendingButton&&root?
      [...root.querySelectorAll('button')].find(el=>shown(el)&&(el.getAttribute('aria-label')===spec.pendingButton||el.textContent.trim()===spec.pendingButton)):trigger;
    if(!shown(target)||!target.matches('button[data-edit-pending][aria-busy="true"]'))return false;
    const rect=target.getBoundingClientRect(),x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    if(x<0||x>=innerWidth||y<0||y>=innerHeight)return false;
    const hit=document.elementFromPoint(x,y);return !!hit&&(hit===target||target.contains(hit));
  };
  const type=spec.event==='click'?'pointerdown':spec.event;
  const onInput=event=>{
    if(!event.isTrusted||(type==='pointerdown'&&event.button!==0)||(spec.key&&event.key!==spec.key))return;
    trigger.removeEventListener(type,onInput,true);
    sample.started=true;sample.start=event.timeStamp;sample.dispatchMs=+(performance.now()-sample.start).toFixed(2);
    sample.eventMarker=window.__journeyTiming?.mark(event);
    let last=0;
    function frame(){
      const ms=+(performance.now()-sample.start).toFixed(2);sample.firstFrameMs??=ms;
      sample.maxFrameGapMs=Math.max(sample.maxFrameGapMs,+(ms-last).toFixed(2));last=ms;sample.frameCount++;
      if(sample.pendingMs===null&&pending()){sample.pendingMs=ms;if(!sample.feedback)sample.feedback={kind:'pending-button',ms};}
      if(spec.feedback&&condition(spec.feedback)&&!sample.feedback)sample.feedback={kind:spec.feedbackName??'visible-change',ms};
      if(spec.observation&&sample.observationMs==null&&condition(spec.observation))sample.observationMs=ms;
      if(sample.resultMs===null&&condition(spec.complete)){
        sample.resultMs=ms;
        if(!sample.feedback)sample.feedback={kind:'result',ms};
      }
      if(sample.resultMs!==null&&(!spec.observation||sample.observationMs!=null||ms-sample.resultMs>=(spec.observeForMs??1000))){
        sample.requests=performance.getEntriesByType('resource').filter(r=>r.initiatorType==='fetch'&&r.startTime>=sample.start)
          .map(r=>({operation:new URL(r.name).pathname.split('/').at(-1),startMs:+(r.startTime-sample.start).toFixed(2),
            responseMs:r.responseEnd?+(r.responseEnd-sample.start).toFixed(2):null,status:r.responseStatus}));
        sample.done=true;return;
      }
      if(ms<25000)requestAnimationFrame(frame);else{sample.done=true;sample.timeout=true;}
    }
    requestAnimationFrame(frame);
  };
  trigger.addEventListener(type,onInput,true);
}

export function edgeResponse({page,dir},{collect=true}={}){
  const report={budgetMs:50,method:'Trusted pointerdown or keydown to first RAF observing a visible action-specific change; pending only for the specified action button, visible, unobstructed button carrying data-edit-pending and aria-busy=true. Result time is a separate UI outcome, not a physical-paint or server durability measurement.',samples:[]};
  const save=()=>writeFile(join(dir,'edge-response.json'),JSON.stringify(report,null,2));
  return async function measure(locator,spec,action){
    await locator.evaluate(arm,spec);let error;
    try{await action();await page.waitForFunction(()=>window.__edgeResponse?.done,null,{timeout:28000});}catch(e){error=e;}
    const sample=await page.evaluate(()=>window.__edgeResponse);
    sample.feedbackWithin50ms=sample.feedback!==null&&sample.feedback.ms<=50;
    sample.resultWithin50ms=sample.resultMs!==null&&sample.resultMs<=50;
    report.samples.push({...sample,observationMs:sample.observationMs??null,pendingTarget:spec.pendingSelector??spec.pendingButton??'input target',feedbackCriterion:spec.feedback??null,resultCriterion:spec.complete,
      observationCriterion:spec.observation??null,observationWindowMs:spec.observation?(spec.observeForMs??1000):null});
    if(collect)await save();
    console.log(spec.name,JSON.stringify({feedback:sample.feedback,pendingMs:sample.pendingMs,resultMs:sample.resultMs}));
    if(error)throw error;
    assert.ok(sample.started&&sample.done&&!sample.timeout,'未观察到输入或操作结果：'+spec.name);
    assert.ok(sample.feedback&&sample.resultMs!==null&&sample.feedback.ms<=sample.resultMs);
    return sample;
  };
}
