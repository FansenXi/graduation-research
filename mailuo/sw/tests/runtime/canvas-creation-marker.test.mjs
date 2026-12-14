import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import {resolve} from 'node:path';

const {outputFiles}=await build({stdin:{
  contents:"export {trackCreationMarker} from './canvas-creation-marker';export {publishCanvasFrame} from './spatial/canvas-frames';",
  resolveDir:resolve('apps/web-react/src'),
},bundle:true,platform:'node',format:'esm',write:false});
const {trackCreationMarker,publishCanvasFrame}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

function setup(t){
  t.mock.timers.enable({apis:['setTimeout']});
  const observers=new Set();
  globalThis.ResizeObserver=class{
    constructor(update){this.update=update;}
    observe(){observers.add(this.update);}
    disconnect(){observers.delete(this.update);}
  };
  t.after(()=>{delete globalThis.ResizeObserver;});
  const ready=new Set(),finished=[];
  let checks=0,projects=0;
  const canvas={current:{hasDisplayFrame:id=>{checks++;return ready.has(id);}}};
  function mount(id){
    const element={offsetParent:{clientWidth:500},firstElementChild:{clientWidth:80},
      hidden:false,style:{setProperty(key,value){this[key]=value;}},toggleAttribute(key,value){this[key]=value;}};
    const draft={anchor:{x:320,y:110},project:()=>{projects++;return draft.anchor;}};
    const stop=trackCreationMarker(element,canvas,draft,id?{renderId:id,finish:()=>finished.push(id)}:undefined);
    return {element,draft,stop};
  }
  return {observers,ready,finished,canvas,mount,counts:()=>[checks,projects]};
}

test('pending creation follows camera and resize events but never schedules its own frames',t=>{
  const {observers,canvas,mount,counts}=setup(t);
  const {element,draft,stop}=mount();
  assert.equal(element.style.left,'320px');
  // No requestAnimationFrame in this host. Saving may outlive the marker timeout.
  t.mock.timers.tick(4000);
  assert.deepEqual(counts(),[0,1]);
  publishCanvasFrame({current:canvas.current});
  assert.deepEqual(counts(),[0,1]);
  draft.anchor={x:480,y:11};
  publishCanvasFrame(canvas);
  assert.equal(element.style.left,'480px');
  assert.equal(element.style.top,'11px');
  assert.equal(element.style['--label-offset'],'-64px');
  assert.equal(element['data-below'],true);
  element.offsetParent.clientWidth=620;
  element.firstElementChild.clientWidth=100;
  const [resize]=observers;
  resize();
  assert.equal(element.style['--label-offset'],'-50px');
  draft.anchor=null;
  publishCanvasFrame(canvas);
  assert.equal(element.hidden,true);
  draft.anchor={x:140,y:230};
  publishCanvasFrame(canvas);
  assert.equal(element.hidden,false);
  assert.equal(element['data-below'],false);
  stop();
  assert.equal(observers.size,0);
  const before=counts();
  resize();
  publishCanvasFrame(canvas);
  assert.deepEqual(counts(),before);
});

test('handoff observes the first visible frame even if publication preceded mount or the handle changes',t=>{
  const {observers,ready,finished,canvas,mount,counts}=setup(t);
  ready.add('existing');
  mount('existing');
  assert.deepEqual(finished,['existing']);
  assert.equal(observers.size,0);
  const {element}=mount('new');
  publishCanvasFrame(canvas);
  assert.equal(element.hidden,false);
  canvas.current=null;
  publishCanvasFrame(canvas);
  assert.deepEqual(finished,['existing']);
  canvas.current={hasDisplayFrame:id=>id==='new'};
  publishCanvasFrame(canvas);
  assert.equal(element.hidden,true);
  assert.deepEqual(finished,['existing','new']);
  assert.equal(observers.size,0);
  const before=counts();
  publishCanvasFrame(canvas);
  t.mock.timers.tick(5000);
  assert.deepEqual(counts(),before);
  assert.deepEqual(finished,['existing','new']);
});

test('another publication or cleanup cannot extend or inherit an earlier deadline',t=>{
  const {observers,finished,mount}=setup(t);
  const first=mount('first');
  t.mock.timers.tick(1000);
  mount('second');
  const gone=mount('gone');
  gone.stop();
  t.mock.timers.tick(999);
  assert.deepEqual(finished,[]);
  t.mock.timers.tick(1);
  assert.deepEqual(finished,['first']);
  first.stop();
  assert.equal(observers.size,1);
  t.mock.timers.tick(1000);
  assert.deepEqual(finished,['first','second']);
  assert.equal(observers.size,0);
});
