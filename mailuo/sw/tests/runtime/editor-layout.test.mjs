import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';

const source=await build({entryPoints:['apps/web-react/src/pinned-window-storage.ts'],bundle:true,format:'cjs',write:false});
function layout(localStorage){
  const module={exports:{}};
  runInNewContext(source.outputFiles[0].text,{module,localStorage,window:{innerWidth:1280}});
  return module.exports;
}
const plain=value=>JSON.parse(JSON.stringify(value));

test('The editor restores only the chosen session and stores positions without project content',()=>{
  const rows=new Map();
  const {readEditorLayout,writeEditorLayout}=layout({getItem:key=>rows.get(key),setItem:(key,value)=>rows.set(key,value)});
  const frame={x:77,y:100,width:326,height:495};
  const choice={hierarchy:{place:'hidden'},inspector:{place:'floating',frame}};
  writeEditorLayout('a',{...choice,record:'private',inspector:{...choice.inspector,frame:{...frame,text:'private'}}});
  assert.deepEqual(plain(readEditorLayout('a',1280)),choice);
  assert.deepEqual(plain(readEditorLayout('b',1280)),{hierarchy:{place:'docked'},inspector:{place:'docked'}});
  assert.equal(rows.size,1);
  assert.ok(![...rows.values()][0].includes('private'));
});

test('Invalid or denied preferences cannot hide unrelated panels or stop a project opening',()=>{
  const fail=()=>{throw Error('denied');};
  const api=layout({getItem:fail,setItem:fail});
  assert.doesNotThrow(()=>api.writeEditorLayout('closed',api.defaultLayout(1280)));
  assert.deepEqual(plain(api.readEditorLayout('closed',750)),{hierarchy:{place:'hidden'},inspector:{place:'docked'}});
  for(const raw of ['{','x'.repeat(1025),'{"hierarchy":{"place":"floating","frame":{"x":0,"y":0,"width":-20,"height":1}},"inspector":{"place":"typo"}}']){
    const recovered=layout({getItem:()=>raw}).readEditorLayout('bad',1280);
    assert.equal(recovered.inspector.place,'docked');
    assert.equal(recovered.hierarchy.frame,undefined);
  }
});
