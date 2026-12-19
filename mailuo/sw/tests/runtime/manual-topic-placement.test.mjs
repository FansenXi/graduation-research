import test from 'node:test';
import assert from 'node:assert/strict';
import {initialTopicPosition,placeManualTopicChildren} from '../../dist/view-engine/src/authored-layer-layout.js';

const layerId='layer';
const node=(id,x,y,parent)=>({id,entityId:'r:'+id,layerId,position:{x,y},fixed:true,...(parent?{mailuoParentDisplayId:parent}:{})});
const view=nodes=>({format:'mailuo-authored-display',version:1,layers:[{id:layerId,name:'L',visible:true,mailuoLayoutMode:'manual'}],nodeDisplays:nodes,relationDisplays:[]});

test('children follow hand-arranged branches in all four directions and avoid occupied slots',()=>{
 for(const [x,y,axis,sign] of [[-150,0,'x',-1],[150,0,'x',1],[0,-150,'y',-1],[0,150,'y',1]]){
  const root=node('root',0,0),anchor=node('anchor',x,y,'root');
  anchor.position.extension='author metadata';
  const blocked=node('obstacle',x+(axis==='x'?sign*150:0),y+(axis==='y'?sign*150:0));
  const c=view([root,anchor,blocked]),snapshot=structuredClone(c);
  const point=initialTopicPosition(c,anchor,'child');
  assert.equal(point[axis],anchor.position[axis]+sign*150);
  assert.deepEqual(Object.keys(point).sort(),['x','y']);
  assert.notDeepEqual(point,blocked.position);
  assert.deepEqual(c,snapshot);
 }
});
test('a relation crossing the preferred child slot redirects the new node',()=>{
 const root=node('root',0,0),anchor=node('anchor',-150,0,'root');
 const top=node('top',-300,-200),bottom=node('bottom',-300,200);
 const c=view([root,anchor,top,bottom]);
 c.relationDisplays=[{id:'link',relationId:'r:link',layerId,branches:[top,bottom].map((n,i)=>
   ({id:'branch:'+i,role:'member',nodeDisplayId:n.id,participantId:n.entityId}))}];
 const result=initialTopicPosition(c,anchor,'child');
 assert.equal(result.x,-300);assert.ok(Math.abs(result.y)>240);
});
test('long relation arms skip blocked rows while distant diagonal bounds stay available',()=>{
 const root=node('root',0,0),anchor=node('anchor',-150,0,'root');
 const drawing=(a,b)=>{const c=view([root,anchor,a,b]);c.relationDisplays=[{id:'link',relationId:'r:link',layerId,
  branches:[a,b].map((n,i)=>({id:'b:'+i,role:'member',nodeDisplayId:n.id,participantId:n.entityId}))}];return c;};
 const vertical=drawing(node('a',-300,-1e20),node('b',-300,1e20));
 const clear=initialTopicPosition(vertical,anchor,'child');
 assert.equal(clear.x,-300);assert.ok(Math.abs(clear.y)>1e20);
 const diagonal=drawing(node('a',-1000,-1000),node('b',400,400));
 assert.deepEqual(initialTopicPosition(diagonal,anchor,'child'),{x:-300,y:0});
});
test('siblings remain near their anchor and children follow an existing turn',()=>{
 const root=node('root',0,0),left=node('left',-150,0,'root'),turn=node('turn',-150,-150,'left');
 const c=view([root,left,turn]);
 assert.deepEqual(initialTopicPosition(c,left,'child'),{x:0,y:-150});
 const sibling=initialTopicPosition(c,left,'sibling');
 assert.equal(sibling.x,-150);assert.equal(Math.abs(sibling.y),78);
});
test('a distant sibling remains in its established column',()=>{
 const root=node('root',0,0),near=node('near',-150,0,'root'),far=node('far',-150,234,'root');
 const result=initialTopicPosition(view([root,near,far]),far,'sibling');
 assert.equal(result.x,-150);assert.equal(result.y,312);
 assert.deepEqual(initialTopicPosition(view([root,near,far]),far,'child'),{x:-300,y:234});
});
test('very large finite coordinates still advance and exhausted numeric range fails promptly',()=>{
 const large=1e25,root=node('root',large,large),anchor=node('anchor',large-1e14,large,'root');
 const child=initialTopicPosition(view([root,anchor]),anchor,'child');
 assert.ok(Number.isFinite(child.x)&&child.x<anchor.position.x);
 const sibling=initialTopicPosition(view([root,anchor]),anchor,'sibling');
 assert.ok(Number.isFinite(sibling.y)&&sibling.y>anchor.position.y);
 const edge=node('edge',Number.MAX_VALUE,0);
 assert.throws(()=>initialTopicPosition(view([edge]),edge,'child'),/没有可放置/);
});
test('attached forests preserve each branch direction and reserve space without changing old nodes',()=>{
 const root=node('root',0,0),left=node('left',-150,0,'root'),c=view([root,left]),snapshot=structuredClone(c);
 const additions=[{id:'a',entityId:'r:a',layerId,mailuoParentDisplayId:'left'},
  {id:'b',entityId:'r:b',layerId,mailuoParentDisplayId:'a'},
  {id:'c',entityId:'r:c',layerId,mailuoParentDisplayId:'left'}];
 const out=placeManualTopicChildren(c,layerId,additions);
 assert.deepEqual(out.map(n=>n.position),[{x:-300,y:0},{x:-450,y:0},{x:-300,y:78}]);
 assert.deepEqual(c,snapshot);assert.ok(out.every(n=>n.fixed));
 c.layers[0].mailuoLayoutMode='auto';assert.equal(initialTopicPosition(c,left,'child'),undefined);
});
