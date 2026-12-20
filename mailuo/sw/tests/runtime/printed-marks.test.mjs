import assert from 'node:assert/strict';
import test from 'node:test';
import {printedMarks} from '../browser/authoring/printed-marks.mjs';

// Synthetic pixels: 19x16 nameplates, a narrow grey connector beneath
// the first one, and a fixed dark glyph. No application renderer or palette.
const color='rgb(255, 191, 140)';
const keys=Array.from({length:3},()=>({color,opacity:.85}));
function paint(count,{empty=-1,wrong=-1}={}){
  const width=124,height=26,data=new Uint8ClampedArray(width*height*4);
  for(let i=0;i<count;i++)for(let y=0;y<16;y++)for(let x=0;x<19;x++){
    const offset=4*((y+5)*width+4+28*i+x);
    const paper=i===0&&x===10?[111,120,127]:[14,20,28];
    const ink=i===wrong?[130,186,223]:[255,191,140];
    const text=i!==empty&&y>3&&y<12&&(x===5||x===14);
    data.set(text?[18,29,34,255]:[...ink.map((c,j)=>c*.85+paper[j]*.15),255],offset);
  }
  return {data,width,height};
}
test('one printed number straddling grey and dark backgrounds is one complete component',async()=>{
  assert.deepEqual(await printedMarks({keys,raster:paint(3)}),[color,color,color]);
});
test('missing, duplicated, blank and wrong-color numbers remain detectable',async()=>{
  for(const [count,options,n] of [[2,{},2],[4,{},4],[3,{empty:1},2],[3,{wrong:1},2]]){
    const detected=await printedMarks({keys,raster:paint(count,options)});
    assert.equal(detected.length,n);
    assert.notDeepEqual(detected,keys.map(k=>k.color));
  }
});
