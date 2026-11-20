import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/spatial/interaction/gestures.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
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
