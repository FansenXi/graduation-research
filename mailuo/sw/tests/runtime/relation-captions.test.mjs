import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {semanticGeometry} from '../../apps/web-react/src/authored-edge-semantics.ts';


const bundle=await build({stdin:{contents:"export * from './relation-captions.ts';export * from './label-collision.ts';",
  resolveDir:process.cwd()+'/apps/web-react/src/spatial/interaction'},
  bundle:true,write:false,format:'esm',platform:'node',logLevel:'silent'});
const {placeCrowdedCaptions,LabelCollisionIndex,labelOverlaps}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));

const relation={id:'r',typeId:'t',roles:{a:['john'],b:['lily'],unused:[]}};
function style(data,initial={},resolve=id=>id==='t'?'编辑':'校对'){
  const model=semanticGeometry([{renderId:'a',relationId:'r'}],new Map([['a',initial]]),[data],resolve);
  return model?.styles.get('a');
}

test('ordinary and single-assertion binary names use the same display contract',()=>{
  assert.equal(style(relation).semanticTitle,'编辑');
  const item={relationTypeId:'q',roles:relation.roles};
  const single={...relation,mailuoSemantics:{items:[item]}};
  assert.equal(style(single).semanticTitle,'校对');
  assert.equal(style(single,{roleLabel:'版本校订',captionScope:'relation'}).semanticTitle,'版本校订');
  const explicit={roleLabel:'责任编辑',captionScope:'branch'};
  assert.deepEqual(style(relation,explicit),explicit);
  assert.equal(style({...relation,mailuoSemantics:{items:[{...item,completion:{}}]}}),undefined);
});

test('drafts, self links, groups, placeholder names and type keys do not become direct captions',()=>{
  for(const patch of [{mailuoRelationCompletion:{}},{roles:{a:['john'],b:['john']}},
    {roles:{a:['john','lily']}},{roles:{a:['john'],b:['lily','tom']}},{typeId:'relation.default.1'}]){
    assert.equal(style({...relation,...patch}),undefined);
  }
  assert.equal(style(relation,{},id=>id),undefined);
  assert.equal(style(relation,{},()=> ' '),undefined);
});

const line=(id,displayId,x,y,end)=>({renderId:id,relationId:'r',displayId,from:{x,y},to:{x:end,y}});
const req=(renderId,displayId,patch={})=>({renderId,relationId:'r',displayId,scope:'relation',width:72,height:22,...patch});
test('a crowded caption can cross its own stroke and follow the second branch of its display only',()=>{
  const lines=[line('a','one',6,76,20),line('b','one',6,76,190),line('c','two',90,150,210)];
  const obstacles=new LabelCollisionIndex(2);
  obstacles.add({x:0,y:0,width:55,height:100});
  const result=placeCrowdedCaptions([req('a','one'),req('c','two')],lines,obstacles,300,240);
  const a=result.get('a'),c=result.get('c');
  assert.equal(a.anchorLineId,'b');
  assert.ok(a.rect.x>=57&&a.rect.y<76&&a.rect.y+22>76);
  assert.equal(c.anchorLineId,'c');
  assert.ok(!labelOverlaps(a.rect,c.rect,2));
});

test('a close parallel line forces a leader, without moving a role or covering either line',()=>{
  const lines=[line('a','one',100,100,120),line('b','two',50,105,210)];
  const result=placeCrowdedCaptions([req('a','one'),req('b','two',{scope:'branch'})],lines,new LabelCollisionIndex(2),300,240);
  assert.equal(result.size,1);
  const {rect,anchor,leaderEnd}=result.get('a');
  assert.ok(leaderEnd&&anchor.y===100);
  assert.ok(rect.y+rect.height<100||rect.y>105||rect.x>210||rect.x+rect.width<50);
});

test('margin names stay distinct, exclude absent displays and yield to controls when no room remains',()=>{
  const lines=[line('a','one',60,65,180),line('b','two',120,80,240)];
  const requests=[req('a','one'),req('b','two'),req('c','absent')],index=new LabelCollisionIndex(2);
  index.add({x:0,y:0,width:300,height:290});
  const result=placeCrowdedCaptions(requests,lines,index,300,400);
  assert.equal(result.size,2);
  const [a,b]=result.values();
  assert.ok(a.margin&&b.margin&&!labelOverlaps(a.rect,b.rect,2));
  assert.ok(a.rect.y>290&&b.rect.y>290);
  index.add({x:0,y:290,width:300,height:110});
  assert.equal(placeCrowdedCaptions(requests,lines,index,300,400).size,0);
});

test('unobstructed bottom rows read in display order even for unequal caption lengths',()=>{
  const ids=['a','b','c','d'];
  const lines=ids.map((id,i)=>line(id,id,60+i*10,60,150));
  const requests=ids.map((id,i)=>req(id,id,{width:[80,130,100,115][i]}));
  const occupied=new LabelCollisionIndex(2);
  occupied.add({x:0,y:0,width:300,height:280});
  const placed=placeCrowdedCaptions(requests,lines,occupied,300,500);
  assert.equal(placed.size,4);
  assert.ok([...placed.values()].every(entry=>entry.margin));
  const order=[...placed.keys()].sort((a,b)=>{
    const p=placed.get(a).rect,q=placed.get(b).rect;
    return p.y-q.y||p.x-q.x;
  });
  assert.deepEqual(order,ids);
});

test('background suppression measures attenuation relative to authored opacity',async()=>{
  const bundle=await build({entryPoints:['apps/web-react/src/spatial/interaction/relation-captions.ts'],bundle:true,write:false,format:'esm',platform:'node'});
  const {suppressBackgroundCaption}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
  const state={focused:true,selected:false,opacity:.25,authoredOpacity:.25};
  assert.equal(suppressBackgroundCaption(state),false,'a deliberately translucent current-layer caption remains');
  assert.equal(suppressBackgroundCaption({...state,opacity:.25*.76}),false,'ordinary focus dimming retains the authored caption');
  assert.equal(suppressBackgroundCaption({...state,opacity:.05}),true,'strong depth attenuation is suppressed');
  assert.equal(suppressBackgroundCaption({...state,opacity:.05,selected:true}),false,'selected relationships remain');
  assert.equal(suppressBackgroundCaption({...state,opacity:.05,focused:false}),false,'ordinary view retains authored content');
});
