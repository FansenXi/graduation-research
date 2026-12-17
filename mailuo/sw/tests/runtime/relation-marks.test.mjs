import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {semanticGeometry} from '../../apps/web-react/src/authored-edge-semantics.ts';

const bundle=await build({stdin:{contents:"export * from './apps/web-react/src/spatial/interaction/relation-marks.ts';export * from './apps/web-react/src/spatial/interaction/label-collision.ts';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'});
const {placeLinkEnds,LabelCollisionIndex,labelOverlaps}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

test('two displays of one judgment never share a key, even with interleaved branches and identical names',()=>{
  const relation={id:'r',typeId:'t',roles:{source:['a'],target:['b']}};
  const edges=['one','two','one','two'].map((hub,i)=>({relationId:'r',displayId:hub,branchId:'b'+i,renderId:'e'+i,
    endpointRenderIds:[hub,hub+(i<2?':a':':b')]}));
  const styles=new Map(edges.map(e=>[e.renderId,{color:'#ccaabb',opacity:1,arrow:'to-target',pattern:'dashed',widthPx:3}]));
  const result=semanticGeometry(edges,styles,[relation],()=>'核验');
  const keys=edges.map(e=>result.styles.get(e.renderId).linkKey);
  assert.ok(keys[0]&&keys[1]);
  assert.equal(keys[0],keys[2]);
  assert.equal(keys[1],keys[3]);
  assert.notEqual(keys[0],keys[1]);
  for(const [id,style] of styles)assert.deepEqual(result.styles.get(id),{...style,linkKey:keys[+id[1]],captionScope:'relation',semanticTitle:'核验'});
  assert.equal(semanticGeometry(edges,styles,[{...relation,roles:{...relation.roles,target:['b','c']}}],()=>'核验'),undefined);
  assert.equal(semanticGeometry(edges,styles,[{...relation,mailuoRelationCompletion:{}}],()=>'核验'),undefined);
});

const titles=new Map(['a','b','c','hidden'].map((renderId,i)=>[renderId,{renderId,visible:renderId!=='hidden',
  x:58,y:40+i*32,width:100,height:22,anchorX:172,anchorY:51+i*32,markerRadius:8}]));
function room(){
  const occupied=new LabelCollisionIndex(2);
  for(const title of titles.values()){
    occupied.add(title);
    occupied.add({x:title.anchorX-10,y:title.anchorY-10,width:20,height:20});
  }
  return occupied;
}
const pairs=[{key:1,ends:['a','b']},{key:12,ends:['c','a']}];
test('a shared participant shows both keys on its own row and clears other labels and controls',()=>{
  const occupied=room();
  const control={x:0,y:25,width:50,height:38};
  occupied.add(control);
  const result=placeLinkEnds(pairs,titles,330,200,occupied);
  assert.deepEqual([...result.keys()].sort(),[1,12]);
  const seen=[control,...titles.values()];
  for(const {key,ends} of pairs){
    assert.deepEqual(result.get(key).map(m=>m.end).sort(),ends.slice().sort());
    for(const mark of result.get(key)){
      assert.ok(seen.every(other=>!labelOverlaps(mark,other,1)));
      assert.equal(mark.y+mark.height/2,titles.get(mark.end).anchorY);
      seen.push(mark);
    }
  }
});

test('no dangling numbers for missing, obstructed, collapsed or repeated participants',()=>{
  const occupied=room();
  occupied.add({x:0,y:95,width:330,height:32});
  const result=placeLinkEnds([...pairs,{key:2,ends:['a']},{key:3,ends:['b','b']},
    {key:4,ends:['b','hidden']},{key:5,ends:['b','missing']},{key:6,ends:['a','b','c']}],titles,330,200,occupied);
  assert.deepEqual([...result.keys()],[1]);
  assert.equal(result.get(1).length,2);
});

test('a two-line label can stack keys when a single row would reach a neighbouring title',()=>{
  const narrow=new Map(titles);
  narrow.set('a',{...titles.get('a'),height:28,y:37});
  const occupied=room();
  occupied.add({x:0,y:30,width:54,height:44});
  occupied.add({x:208,y:30,width:60,height:44});
  const result=placeLinkEnds(pairs,narrow,330,200,occupied);
  const [first,second]=pairs.map(({key})=>result.get(key).find(mark=>mark.end==='a'));
  assert.equal(first.x,second.x);
  assert.ok(first.y+first.height<second.y);
  assert.equal((first.y+second.y+second.height)/2,51);
});
