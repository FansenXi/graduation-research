import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/spatial/interaction/gestures.ts',import.meta.url))],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {attachGestures}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
class EventSource {
  listeners=new Map();style={};
  addEventListener(name,listener){const list=this.listeners.get(name)??[];list.push(listener);this.listeners.set(name,list);}
  removeEventListener(name,listener){this.listeners.set(name,(this.listeners.get(name)??[]).filter(item=>item!==listener));}
  fire(name,event){for(const listener of this.listeners.get(name)??[])listener(event);}
  closest(){return null;}
  getBoundingClientRect(){return {left:0,top:0};}
}
globalThis.Element=EventSource;

test('a quick Ctrl click is a separate additive tap even beside the previous click',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];
  globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>{},orbit:()=>{},interrupt:()=>{},
    tap:(point,type,modifiers)=>calls.push({point,type,modifiers}),doubleTap:()=>calls.push('double')}});
  const click=(pointerId,x,ctrlKey)=>{
    const event={target:host,pointerType:'mouse',pointerId,button:0,clientX:x,clientY:20,ctrlKey,metaKey:false,shiftKey:false};
    host.fire('pointerdown',event);win.fire('pointerup',event);
  };
  click(1,20,false);click(2,25,true);click(3,27,false);
  assert.deepEqual(calls,[{point:{x:20,y:20},type:'mouse',modifiers:{additive:false}},
    {point:{x:25,y:20},type:'mouse',modifiers:{additive:true}},
    {point:{x:27,y:20},type:'mouse',modifiers:{additive:false}}]);
  handle.dispose();
});

test('node drag emits a preview and one commit while suppressing camera pan and tap',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>calls.push('pan'),orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:(point)=>{calls.push(['begin',point]);return true;},
    moveNodeDrag:(point)=>calls.push(['move',point]),endNodeDrag:(commit)=>calls.push(['end',commit]),tap:()=>calls.push('tap')}});
  const event=(x,y)=>({target:host,pointerType:'mouse',pointerId:1,button:0,clientX:x,clientY:y,ctrlKey:false,metaKey:false,shiftKey:false});
  host.fire('pointerdown',event(20,20));win.fire('pointermove',event(40,30));win.fire('pointerup',event(40,30));
  assert.deepEqual(calls,[['begin',{x:20,y:20}],['move',{x:40,y:30}],['end',true]]);
  handle.dispose();
});

test('a cancelled node drag discards the preview and never commits',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>calls.push('pan'),orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>true,moveNodeDrag:()=>calls.push('move'),endNodeDrag:commit=>calls.push(['end',commit])}});
  const event=(x)=>({target:host,pointerType:'mouse',pointerId:1,button:0,clientX:x,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false});
  host.fire('pointerdown',event(20));win.fire('pointermove',event(40));win.fire('pointercancel',event(40));
  assert.deepEqual(calls,['move',['end',false]]);handle.dispose();
});

test('a click on a movable node still selects and an explicit cancellation drops a drag',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>calls.push('pan'),orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>{calls.push('begin');return true;},moveNodeDrag:()=>calls.push('move'),endNodeDrag:commit=>calls.push(['end',commit]),tap:()=>calls.push('tap')}});
  const event=(id,x)=>({target:host,pointerType:'mouse',pointerId:id,button:0,clientX:x,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false});
  host.fire('pointerdown',event(1,20));win.fire('pointerup',event(1,20));
  assert.deepEqual(calls,['tap']);
  calls.length=0;
  host.fire('pointerdown',event(2,20));win.fire('pointermove',event(2,40));handle.cancelInteraction();win.fire('pointerup',event(2,40));
  assert.deepEqual(calls,['begin','move',['end',false]]);handle.dispose();
});

test('a second pointer cancels the pending node drag before a pinch can start',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>calls.push('zoom'),pan:()=>{},orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>true,moveNodeDrag:()=>calls.push('move'),endNodeDrag:commit=>calls.push(['end',commit]),tap:()=>calls.push('tap')}});
  const event=(id,x)=>({target:host,pointerType:'touch',pointerId:id,button:0,clientX:x,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false});
  host.fire('pointerdown',event(1,20));win.fire('pointermove',event(1,40));host.fire('pointerdown',event(2,80));
  win.fire('pointerup',event(2,80));win.fire('pointerup',event(1,40));
  assert.deepEqual(calls,['move',['end',false]]);handle.dispose();
});

test('click and double click on a movable node do not start or cancel a drag',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>calls.push('pan'),orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>{calls.push('begin');return true;},
    endNodeDrag:()=>calls.push('end'),tap:()=>calls.push('tap'),doubleTap:()=>calls.push('double')}});
  const click=timeStamp=>{
    const event={target:host,pointerType:'mouse',pointerId:1,button:0,clientX:20,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false,timeStamp};
    host.fire('pointerdown',event);win.fire('pointerup',{...event,timeStamp:timeStamp+10});
  };
  click(100);click(260);assert.deepEqual(calls,['tap','double']);handle.dispose();
});

test('a rejected start is attempted once and never committed',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>calls.push('pan'),orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>{calls.push('begin');return false;},
    moveNodeDrag:()=>calls.push('move'),endNodeDrag:()=>calls.push('end'),tap:()=>calls.push('tap')}});
  const event=x=>({target:host,pointerType:'mouse',pointerId:1,button:0,clientX:x,clientY:20});
  host.fire('pointerdown',event(20));win.fire('pointermove',event(30));win.fire('pointermove',event(40));win.fire('pointerup',event(50));
  assert.deepEqual(calls,['begin']);handle.dispose();
});

test('only a consecutive pair of nearby taps within the input-time interval requests centering',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({wheelZoomSpeed:1}),callbacks:{
    zoom:()=>{},pan:()=>{},orbit:()=>{},interrupt:()=>{},tap:()=>calls.push('pick'),doubleTap:()=>calls.push('center')}});
  const click=(timeStamp,x=10,release='pointerup')=>{
    const event={target:host,pointerType:'mouse',pointerId:1,button:0,clientX:x,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false,timeStamp};
    host.fire('pointerdown',event);win.fire(release,{...event,timeStamp:timeStamp+10});
  };
  click(100);click(260);
  click(400);click(950);
  click(1000,100);
  click(1050,100,'pointercancel');click(1100,100);
  host.fire('wheel',{target:host,preventDefault(){},deltaMode:0,deltaY:30,clientX:100,clientY:20,timeStamp:1150});
  click(1200,100);
  assert.deepEqual(calls,['pick','center','pick','pick','pick','pick','pick']);
  handle.dispose();
});

test('a drag uses the release coordinates if the browser coalesced the last movement',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>{},orbit:()=>{},interrupt:()=>{},
    prepareNodeDrag:()=>true,beginNodeDrag:()=>true,moveNodeDrag:p=>calls.push(p.x),endNodeDrag:commit=>calls.push(commit)}});
  const event=x=>({target:host,pointerType:'mouse',pointerId:1,button:0,clientX:x,clientY:20});
  host.fire('pointerdown',event(20));win.fire('pointermove',event(40));win.fire('pointerup',event(45));
  host.fire('pointerdown',event(45));win.fire('pointerup',event(62));
  assert.deepEqual(calls,[40,45,true,62,true]);handle.dispose();
});

test('the platform may confirm a slower mouse double click, without converting ordinary clicks or Ctrl selections',()=>{
  const host=new EventSource(),win=new EventSource(),calls=[];
  globalThis.window=win;
  const handle=attachGestures(host,{getMotion:()=>({}),callbacks:{zoom:()=>{},pan:()=>{},orbit:()=>{},interrupt:()=>{},
    tap:()=>calls.push('select'),doubleTap:()=>calls.push('center')}});
  function click(timeStamp,detail,options={}){
    const mouse={target:host,pointerType:'mouse',pointerId:1,button:0,clientX:40,clientY:20,ctrlKey:false,metaKey:false,shiftKey:false,timeStamp,...options};
    host.fire('pointerdown',{...mouse,detail:0});host.fire('mousedown',{...mouse,detail});
    win.fire('pointerup',{...mouse,timeStamp:timeStamp+35,detail:0});
  }
  click(100,1);click(525,2);
  click(1000,1);click(1450,1);
  click(1900,2,{ctrlKey:true});click(2300,2);
  click(2725,2,{clientX:100}); // too far to represent the same gesture
  win.fire('blur',{});click(3150,2,{clientX:100});
  assert.deepEqual(calls,['select','center','select','select','select','select','select','select']);
  handle.dispose();
});
