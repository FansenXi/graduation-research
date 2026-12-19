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

test('a short link can lead through its own endpoint marker to nearby free space',()=>{
  const top={x:398.4,y:235.3,width:30,height:30};
  const bottom={x:397.6,y:280.6,width:30,height:30};
  const index=new LabelCollisionIndex(2);
  const obstacles=[top,bottom,{x:432,y:223,width:117,height:55},
    {x:257,y:268,width:137,height:55},{x:431,y:330,width:100,height:21},
    {x:433,y:194,width:103,height:21},{x:307,y:210,width:38,height:21},
    {x:399,y:189,width:30,height:30}];
  for(const box of obstacles)index.add(box);
  const lines=[
    {renderId:'top',relationId:'r',displayId:'short',from:{x:413,y:273},to:{x:413.4,y:250.3}},
    {renderId:'bottom',relationId:'r',displayId:'short',from:{x:413,y:273},to:{x:412.6,y:295.6}},
    {renderId:'other',relationId:'other',displayId:'other',from:{x:241,y:336},to:{x:412.6,y:295.6}},
  ];
  const request=req('top','short',{width:128,height:22});
  const result=placeCrowdedCaptions([request],lines,index,564,724,new Map([['short',[top,bottom]]]));
  const placement=result.get('top');
  assert.ok(placement?.leaderEnd&&!placement.margin);
  assert.equal(placement.anchorLineId,'bottom');
  assert.ok(placement.rect.x>=429&&placement.rect.y<330,JSON.stringify(placement));
  assert.ok(Math.hypot(placement.leaderEnd.x-placement.anchor.x,placement.leaderEnd.y-placement.anchor.y)<40);
  for(const box of obstacles){
    assert.ok(!labelOverlaps(placement.rect,box,0));
    if(box===bottom)continue;
    for(let i=0;i<=100;i++){
      const t=i/100,x=placement.anchor.x+(placement.leaderEnd.x-placement.anchor.x)*t;
      const y=placement.anchor.y+(placement.leaderEnd.y-placement.anchor.y)*t;
      assert.ok(!(x>=box.x&&x<=box.x+box.width&&y>=box.y&&y<=box.y+box.height));
    }
  }
});

test('an endpoint-enclosed branch can anchor a short leader without using the margin',()=>{
  // Every sampled point of this short branch lies in its own endpoint marker.
  // The unobstructed space beside the marker can still hold the full caption.
  for(const mirror of [false,true]){
    const endpoint={x:85,y:85,width:30,height:30},occupied=new LabelCollisionIndex(2);
    occupied.add(endpoint);
    const branch={renderId:'branch',relationId:'r',displayId:'short',
      from:{x:100,y:mirror?110:90},to:{x:100,y:100}};
    const placement=placeCrowdedCaptions([req('branch','short',{width:72,height:22})],[branch],occupied,300,240,
      new Map([['short',[endpoint]]])).get('branch');
    assert.ok(placement?.leaderEnd&&!placement.margin,JSON.stringify(placement));
    assert.ok(!labelOverlaps(placement.rect,endpoint,2));
    assert.ok(Math.hypot(placement.leaderEnd.x-placement.anchor.x,placement.leaderEnd.y-placement.anchor.y)<60);
  }
});

test('another overlapping obstacle still blocks an endpoint-enclosed anchor',()=>{
  const endpoint={x:85,y:85,width:30,height:30},other={...endpoint},occupied=new LabelCollisionIndex(2);
  occupied.add(endpoint);occupied.add(other);
  const branch={renderId:'branch',relationId:'r',displayId:'short',from:{x:100,y:90},to:{x:100,y:100}};
  const placement=placeCrowdedCaptions([req('branch','short',{width:72,height:22})],[branch],occupied,300,240,
    new Map([['short',[endpoint]]])).get('branch');
  assert.ok(!placement||placement.margin,JSON.stringify(placement));
});

test('ignoring one endpoint marker does not ignore another overlapping obstacle',()=>{
  const index=new LabelCollisionIndex(2),endpoint={x:10,y:10,width:30,height:30};
  const title={x:25,y:10,width:30,height:30};
  index.add(endpoint);index.add(title);
  assert.equal(index.collides({x:12,y:15,width:2,height:2},endpoint),false);
  assert.equal(index.collides({x:28,y:15,width:2,height:2},endpoint),true);
});

test('a relation title on either branch names that display only, independently of paint order',()=>{
  const edges=['x','y','x','y'].map((hub,i)=>({relationId:'r',renderId:'e'+i,branchId:'b'+i,displayId:hub,endpointRenderIds:[hub,'node'+i]}));
  const styles=new Map(edges.map(edge=>[edge.renderId,{opacity:1}]));
  const caption={opacity:1,roleLabel:'预言与后来的观测',captionScope:'relation'};
  styles.set('e2',caption);
  const labels=list=>semanticGeometry(list,styles,[relation],()=>'史料关联').styles;
  for(const order of [edges,[...edges].reverse()]){
    const result=labels(order);
    assert.deepEqual(edges.map(edge=>result.get(edge.renderId).semanticTitle),['预言与后来的观测','史料关联','预言与后来的观测','史料关联']);
  }
  styles.set('e0',{...caption,roleLabel:'提出预言'});
  assert.equal(labels(edges).get('e2').semanticTitle,undefined);
  assert.equal(labels(edges).get('e0').roleLabel,'提出预言');
  styles.set('e0',{...caption,roleLabel:'发信人',captionScope:'branch'});
  assert.equal(labels(edges).get('e0').semanticTitle,undefined);
  styles.set('e0',{opacity:1});styles.set('e2',{...caption,opacity:0});
  assert.equal(labels(edges).get('e0').semanticTitle,'史料关联');
});

test('a short relation at a canvas edge finds the row between obstacle boundaries in either role order',()=>{
  // The 22px name fits in the narrow row below the endpoint and above
  // another node; fixed offsets skip that row and previously chose margin.
  for(const reversed of [false,true])for(const mirror of [false,true])for(const shift of [0,390]){
    const reflect=box=>({...box,x:mirror?564-box.x-box.width:box.x,y:box.y+shift});
    const pt=p=>({x:mirror?564-p.x:p.x,y:p.y+shift});
    const top=reflect({x:487.4,y:189.5,width:30,height:30});
    const bottom=reflect({x:485.65,y:246.7,width:30,height:30});
    const obstacles=[top,bottom,reflect({x:294,y:205,width:190,height:38}),
      reflect({x:398,y:165,width:158,height:21}),reflect({x:376.3,y:246.7,width:30,height:30}),
      reflect({x:483.9,y:303,width:30,height:30}),reflect({x:377,y:308,width:103,height:21}),
      reflect({x:372,y:281,width:38,height:21})];
    const index=new LabelCollisionIndex(2);for(const box of obstacles)index.add(box);
    const lines=[
      {renderId:'bottom',relationId:'r',displayId:'short',from:pt({x:501.53,y:233.22}),to:pt({x:500.65,y:261.7})},
      {renderId:'top',relationId:'r',displayId:'short',from:pt({x:501.53,y:233.22}),to:pt({x:502.41,y:204.5})},
    ];
    if(reversed)lines.reverse();
    const placement=placeCrowdedCaptions([req(lines[0].renderId,'short',{width:84,height:22})],lines,index,564,724,
      new Map([['short',[top,bottom]]])).get(lines[0].renderId);
    assert.ok(placement?.leaderEnd&&!placement.margin,JSON.stringify({mirror,reversed,shift,placement}));
    assert.equal(placement.anchorLineId,'bottom');
    assert.equal(placement.rect.y,279+shift);
    assert.ok(Math.hypot(placement.leaderEnd.x-placement.anchor.x,placement.leaderEnd.y-placement.anchor.y)<70);
    for(const obstacle of obstacles)assert.ok(!labelOverlaps(placement.rect,obstacle,2));
  }
});

test('reading uses the declared judgment before a generic type without masking authored labels or mixing assertions',()=>{
  const data={...relation,fields:{heading:'发布记录',name:'非展示字段'}};
  const read=(r,style={},field='heading')=>semanticGeometry([{relationId:'r',renderId:'a'}],new Map([['a',style]]),[r],()=>'资料关联',field)?.styles.get('a')?.semanticTitle;
  assert.equal(read(data),'发布记录');
  assert.equal(read(data,{},'missing'),'资料关联');
  assert.equal(read(data,{roleLabel:'版本线索',captionScope:'relation'}),'版本线索');
  assert.equal(read({...data,mailuoSemantics:{items:[{roles:data.roles,relationTypeId:'q',fields:{heading:'引文归属'}}]}}),'引文归属');
  assert.equal(read({...data,mailuoSemantics:{items:[{roles:data.roles,relationTypeId:'q',fields:{}}]}}),'资料关联');
  assert.equal(read({...data,mailuoRelationCompletion:{}}),undefined);
  assert.equal(style(data).semanticTitle,'编辑');
});

test('an isolated margin name follows both ends horizontally, even with a blocked centre or mirrored branch',()=>{
  for(const width of [600,1152,1440])for(const mirror of [true,false])for(const centerBlocked of [true,false]){
    const anchor=Math.round(width*(mirror?.75:.25)),dx=mirror?-80:80;
    const source=line('a','one',anchor-dx,100,anchor+dx);
    const request=req('a','one',{width:110});
    const index=new LabelCollisionIndex(2);
    index.add({x:0,y:0,width,height:400});
    const blocker={x:anchor-26,y:504,width:52,height:40};
    if(centerBlocked)index.add(blocker);
    const result=placeCrowdedCaptions([request],[source],index,width,600).get('a');
    assert.ok(result?.margin);
    if(centerBlocked)assert.ok(!labelOverlaps(result.rect,blocker,2));
    const distance=Math.abs(result.rect.x+result.rect.width/2-anchor);
    assert.ok(distance<=(centerBlocked?90:1),JSON.stringify({width,anchor,centerBlocked,distance}));
  }
});
