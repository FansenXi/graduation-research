import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {relationPairs,markWidth,markGap} from '../../apps/web-react/src/spatial/interaction/relation-pairs.ts';
import {semanticGeometry} from '../../apps/web-react/src/authored-edge-semantics.ts';

const bundle=await build({stdin:{contents:"export * from './apps/web-react/src/spatial/interaction/relation-marks.ts';export * from './apps/web-react/src/spatial/interaction/label-collision.ts';",resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'node'});
const {placeLinkEnds,LabelCollisionIndex,labelOverlaps}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

test('two displays of one judgment never share a key, even with interleaved branches and identical names',()=>{
  const relation={id:'r',typeId:'t',roles:{source:['a'],target:['b']}};
  const edges=['one','two','one','two'].map((hub,i)=>({relationId:'r',displayId:hub,branchId:'b'+i,renderId:'e'+i,
    endpointRenderIds:[hub,hub+(i<2?':a':':b')]}));
  const styles=new Map(edges.map(e=>[e.renderId,{color:'#ccaabb',opacity:1,arrow:'to-target',pattern:'dashed',widthPx:3}]));
  const result=semanticGeometry(edges,styles,[relation],()=>'核验');
  const plan=relationPairs(result);
  const keys=edges.map(e=>plan.displays.get(e.displayId).number);
  assert.ok(keys[0]&&keys[1]);
  assert.equal(keys[0],keys[2]);
  assert.equal(keys[1],keys[3]);
  assert.notEqual(keys[0],keys[1]);
  for(const [id,style] of styles)assert.deepEqual(result.styles.get(id),{...style,captionScope:'relation',semanticTitle:'核验'});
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
  // Right of the marker there is room for #12, but not #1 and #12 on one row.
  occupied.add({x:185+markWidth(12)+2,y:30,width:60,height:44});
  const result=placeLinkEnds(pairs,narrow,330,200,occupied);
  const [first,second]=pairs.map(({key})=>result.get(key).find(mark=>mark.end==='a'));
  assert.equal(first.x,second.x);
  assert.ok(first.y+first.height<second.y);
  assert.equal((first.y+second.y+second.height)/2,51);
});

test('one display can put a key inside one title and beside the other, never singly',()=>{
  const mixed=new Map(titles);
  const a={...titles.get('a'),keyStrip:{width:markWidth(1)+markGap,height:16,offsets:new Map([[1,{x:0,y:0}]])}};
  mixed.set('a',a);
  const marks=()=>placeLinkEnds([pairs[0]],mixed,330,200,room());
  const [first,other]=marks().get(1);
  assert.equal(first.end,'a');
  assert.ok(first.x>=a.x&&first.y>=a.y&&first.x+first.width<=a.x+a.width&&first.y+first.height<=a.y+a.height);
  assert.equal(other.end,'b');
  assert.ok(!labelOverlaps(other,mixed.get('b'),1));
  mixed.set('b',{...mixed.get('b'),visible:false});
  assert.equal(marks().size,0);
  mixed.delete('b');
  assert.equal(marks().size,0);
});

test('a row of fourteen keys can sit beside a short title when the wrapped block cannot fit',()=>{
  const keys=Array.from({length:14},(_,i)=>({key:i+1,ends:['shared','other'+i]}));
  // Three pixels on either side of the row. Include the printed number sign.
  const required=keys.reduce((n,{key})=>n+markWidth(key)+markGap,-markGap)+6;
  const layout=x=>{
    const table=new Map(['shared',...keys.map(k=>k.ends[1])].map((id,i)=>[id,
      {visible:true,renderId:id,x,y:12+i*27,width:75,height:20,anchorX:x+90,anchorY:22+i*27,markerRadius:8}]));
    const occupied=new LabelCollisionIndex(2);
    for(const item of table.values())occupied.add(item);
    return placeLinkEnds(keys,table,x+120,420,occupied);
  };
  assert.equal(layout(required-1).size,0);
  const result=layout(required);
  assert.equal(result.size,14);
  const row=keys.map(({key})=>result.get(key).find(m=>m.end==='shared'));
  for(const [i,m] of row.entries()){
    assert.ok(m.x>=3&&m.x+m.width<=required-3&&m.y===14);
    assert.ok(row.slice(0,i).every(n=>!labelOverlaps(n,m,1)));
  }
});

test('a wrapped key block below a title stays inside its reserved box',()=>{
  const shared={renderId:'shared',visible:true,x:70,y:20,width:100,height:60,anchorX:50,anchorY:30,markerRadius:8,
    keyStrip:{placement:'below',width:32,height:34,offsets:new Map([[1,{x:0,y:0}],[2,{x:0,y:18}]])}};
  const other=id=>({renderId:id,visible:true,x:260,y:id==='a'?100:150,width:50,height:20,anchorX:240,anchorY:id==='a'?110:160,markerRadius:8});
  const table=new Map([['shared',shared],['a',other('a')],['b',other('b')]]);
  const occupied=new LabelCollisionIndex(2);for(const title of table.values())occupied.add(title);
  const result=placeLinkEnds([{key:1,ends:['shared','a']},{key:2,ends:['shared','b']}],table,400,220,occupied);
  assert.equal(result.size,2);
  const marks=[1,2].map(key=>result.get(key).find(mark=>mark.end==='shared'));
  assert.equal(marks[0].x,104);assert.equal(marks[0].y,44);
  assert.equal(marks[1].y,62);
  for(const mark of marks)assert.ok(mark.y>=shared.y+20&&mark.y+mark.height<=shared.y+shared.height);
});

test('a visible subset packs against its title while retaining keys and wrap rows',()=>{
  const keyStrip={width:77,height:34,offsets:new Map([
    [1,{x:0,y:0}],[10,{x:21,y:0}],[11,{x:49,y:0}],
    [12,{x:0,y:18}],[13,{x:28,y:18}],
  ])};
  const table=new Map(titles);
  const host={...titles.get('a'),width:180,height:38,keyStrip};
  table.set('a',host);
  table.set('d',{...titles.get('c'),renderId:'d',y:180});
  const pairs=[{key:13,ends:['a','c']},{key:11,ends:['b','a']},
    {key:10,ends:['a','d']},{key:12,ends:['hidden','a']}];
  const placed=placeLinkEnds(pairs,table,500,250,new LabelCollisionIndex(2));
  const start=host.x+host.width-keyStrip.width-1;
  assert.equal(placed.size,3);
  for(const [key,dx,dy] of [[10,0,0],[11,markWidth(10)+markGap,0],[13,0,18]]){
    const mark=placed.get(key).find(m=>m.end==='a');
    assert.deepEqual([mark.key,mark.x,mark.y],[key,start+dx,host.y+2+dy]);
  }
  assert.equal(keyStrip.offsets.get(10).x,21,'keep the reservation for when the first key reappears');
});
