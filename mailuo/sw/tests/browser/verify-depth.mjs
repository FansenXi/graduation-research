// From sw: node tests/browser/verify-depth.mjs /tmp/newton-depth
// Check the captured frames independently of the renderer; do not import its transfer function.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

const root=process.argv[2];
assert.ok(root,'Provide the evidence directory created by depth-journey.mjs');
for(const viewport of process.argv[3]?[process.argv[3]]:['narrow','wide']){
  const load=async name=>JSON.parse(await readFile(join(root,viewport,name+'.json'),'utf8'));
  const record=await load('steps'),motion=await load('motion');
  assert.equal(record.outcome,'passed');
  const stops=Object.fromEntries(record.steps.map(step=>[step.key,step.camera?.readingDepth]));
  const spacing=stops.gravity-stops.printing;
  const close=(x,y,why)=>assert.ok(Math.abs(x-y)<1e-5,why+' '+x+' vs '+y);
  let samples=0,measured=0;
  for(const [key,rows] of Object.entries(motion)){
    assert.ok(rows.length,key);
    let previous;
    for(const {readingDepth,opacity,optics,light} of rows){
      samples++;if(light)measured++;
      assert.equal(optics.length,4,key);
      for(const [i,layer] of optics.entries()){
        const d=i+(readingDepth-stops.gravity)/spacing;
        close(layer.delta,d,key+' layer distance');
        const b=d<=1?.70*Math.max(0,d):.70+2.30*(Math.pow(4,(d-1)/2)-1)/3;
        close(layer.spread,b,key+' exponential spread');
        if(d>=1)assert.equal(layer.sharp,0,key+' background entered the foreground');
        if(d>=0)close(layer.haze,layer.glass*(1-layer.sharp),key+' background handoff');
      }
      close(optics.reduce((sum,l)=>sum+l.sharp,0),1,key+' foreground handoff');
      if(key==='edition'||key==='return'){
        // This book is neither selected nor a landing. Its solid ink must
        // follow lens focus even when the logical layer has already changed.
        const endOpacity=motion.edition.at(-1).opacity;
        close(opacity,endOpacity*optics.at(-1).sharp,key+' premature book');
      }
      if(previous!==undefined){
        const travel=(readingDepth-previous)*(key==='return'?1:-1);
        assert.ok(travel>=-1e-5,key+' reversed unexpectedly');
      }
      previous=readingDepth;
    }
  }
  for(const [from,to] of [['descent','edition'],['edition','return']]){
    const between=motion[to].filter(row=>(row.readingDepth-stops[from])*(row.readingDepth-stops[to])<0);
    assert.ok(between.length>0,to+' missing intermediate frames');
    assert.ok(between.some(r=>r.opacity>0&&r.opacity<motion.edition.at(-1).opacity),to+' no blend sampled');
    const readings=motion[to].filter(r=>r.light);
    assert.ok(readings.length,to+' missing framebuffer reads');
    const start=readings[0].light.center,end=readings.at(-1).light.center;
    assert.ok(readings.some(r=>r.light.center>Math.min(start,end)+5&&r.light.center<Math.max(start,end)-5),
      to+' no intermediate brightness');
  }
  console.log(viewport,samples+' frames, '+measured+' framebuffer reads, four layers, forward and reverse passed');
}
