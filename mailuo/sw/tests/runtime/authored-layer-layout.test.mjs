import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {authoredLayerLayoutMode,automaticLayerConfirmation,planAuthoredLayerLayout,assignNewManualLayerPositions,ensureAuthoredLayerSpaces,inspectAuthoredLayerSpaces,setAuthoredLayerSpace} from '../../dist/view-engine/src/index.js';
import {importPack} from '../../dist/package-io/src/index.js';
import {prepareAuthoredSpatial,composePreparedAuthoredSpatial,deriveAuthoredLayerPlan} from '../../dist/spatial-engine/src/index.js';

const fixture=async()=>JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const sample=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8')).views[0].authoredDisplay;
test('automatic confirmation covers exactly the state removed on the chosen layer',()=>{
 const c=structuredClone(sample),[layer,other]=c.layers;
 const expected=[{id:layer.id,name:layer.name}];
 assert.deepEqual(automaticLayerConfirmation(c,layer.id),expected);
 layer.mailuoLayoutMode='auto';
 assert.deepEqual(automaticLayerConfirmation(c,layer.id),expected);
 const mine=c.nodeDisplays.filter(n=>n.layerId===layer.id);
 for(const n of mine){delete n.position;n.fixed=false;}
 assert.deepEqual(automaticLayerConfirmation(c,layer.id),[]);
 mine[0].fixed=true;
 assert.deepEqual(automaticLayerConfirmation(c,layer.id),expected);
 mine[0].position={x:1,y:0,extension:'kept'};
 const before=structuredClone(c);
 assert.throws(()=>automaticLayerConfirmation(c,layer.id),/额外数据/);
 assert.deepEqual(automaticLayerConfirmation(c,other.id),[{id:other.id,name:other.name}]);
 assert.deepEqual(c,before);
 assert.throws(()=>automaticLayerConfirmation(c,'absent'),/图层已不存在/);
});
test('manual transition captures every current display and auto releases only this layer',()=>{
 const original=structuredClone(sample),layer=sample.layers[0].id;
 const points=new Map(sample.nodeDisplays.filter(n=>n.layerId===layer).map((n,i)=>[n.id,{x:100+i*100,y:30}]));
 const manual=planAuthoredLayerLayout(sample,layer,'manual',points);
 assert.equal(authoredLayerLayoutMode(manual.layers[0]),'manual');
 for(const n of manual.nodeDisplays.filter(n=>n.layerId===layer))assert.deepEqual(n.position,points.get(n.id));
 assert.deepEqual(manual.nodeDisplays.filter(n=>n.layerId!==layer),original.nodeDisplays.filter(n=>n.layerId!==layer));
 const auto=planAuthoredLayerLayout(manual,layer,'auto');assert.equal(authoredLayerLayoutMode(auto.layers[0]),'auto');
 assert(auto.nodeDisplays.filter(n=>n.layerId===layer).every(n=>!Object.hasOwn(n,'position')));
 assert.deepEqual(sample,original);
});
test('explicit modes are validated and unknown position extensions stay protected',()=>{
 const bad=structuredClone(sample);bad.layers[0].mailuoLayoutMode='other';
 assert.throws(()=>planAuthoredLayerLayout(bad,bad.layers[0].id,'auto'),/排布模式|无法识别|无效/);
 const withExtra=structuredClone(sample);withExtra.nodeDisplays[0].position.extra='owned';
 assert.throws(()=>planAuthoredLayerLayout(withExtra,withExtra.layers[0].id,'auto'),/额外数据/);
 const recognized=structuredClone(sample);recognized.layers[0].mailuoLayoutMode='manual';
 const changed=planAuthoredLayerLayout(recognized,recognized.layers[0].id,'auto');assert.equal(changed.layers[0].mailuoLayoutMode,'auto');
});
test('legacy layers infer manual from coordinates and auto from an empty coordinate set',()=>{
 const layered=structuredClone(sample);delete layered.layers[0].mailuoLayoutMode;
 assert.equal(authoredLayerLayoutMode(layered.layers[0],layered.nodeDisplays.filter(n=>n.layerId===layered.layers[0].id)),'manual');
 const empty=structuredClone(layered);for(const node of empty.nodeDisplays)if(node.layerId===layered.layers[0].id){delete node.position;delete node.fixed;}
 assert.equal(authoredLayerLayoutMode(empty.layers[0],empty.nodeDisplays.filter(n=>n.layerId===empty.layers[0].id)),'auto');
});
test('new manual-layer displays acquire distinct positions without moving other nodes',()=>{
 const before=structuredClone(sample),layer=before.layers[0];layer.mailuoLayoutMode='manual';
 const next=structuredClone(before),a={id:'manual:new-a',entityId:'person:a',layerId:layer.id},b={id:'manual:new-b',entityId:'person:b',layerId:layer.id};
 next.nodeDisplays.push(a,b);const planned=assignNewManualLayerPositions(before,next);
 const one=planned.nodeDisplays.find(n=>n.id===a.id),two=planned.nodeDisplays.find(n=>n.id===b.id);
 assert(one.position&&two.position);assert.notDeepEqual(one.position,two.position);
 assert.deepEqual(planned.nodeDisplays.slice(0,before.nodeDisplays.length),before.nodeDisplays);
 assert.equal(Object.hasOwn(a,'position'),false);
 const repeat=assignNewManualLayerPositions(before,next);assert.deepEqual(repeat,planned);
});

function manualDrawing(points,groups){
 const layerId='draw';
 const nodeDisplays=points.map(([x,y],index)=>({id:'node:'+index,entityId:'record:'+index,layerId,position:{x,y},fixed:true}));
 const relationDisplays=groups.map((group,index)=>({id:'display:'+index,relationId:'relation:'+index,layerId,
   branches:group.map((node,branch)=>({id:'branch:'+branch,role:'member',nodeDisplayId:nodeDisplays[node].id,participantId:nodeDisplays[node].entityId}))}));
 return {format:'mailuo-authored-display',version:1,layers:[{id:layerId,name:'Layer',visible:true}],nodeDisplays,relationDisplays};
}
function withNewNode(before,attrs={}){
 const added={id:'new',entityId:'new-record',layerId:'draw',...attrs};
 const next={...before,nodeDisplays:[...before.nodeDisplays,added]};
 const planned=assignNewManualLayerPositions(before,next);
 assert.deepEqual(planned.nodeDisplays.slice(0,-1),before.nodeDisplays);
 assert.deepEqual(planned.relationDisplays,before.relationDisplays);
 return planned.nodeDisplays.at(-1);
}
test('a new unconnected record stays off both existing links in a row of three discoveries',()=>{
 const before=manualDrawing([[-300,0],[0,0],[300,0]],[[0,1],[1,2]]);
 const snapshot=structuredClone(before),placed=withNewNode(before);
 assert.ok(placed.fixed);
 const {x,y}=placed.position;
 assert.ok(Math.abs(y)>40||Math.abs(x)>356,'new node footprint intersects the horizontal trajectory');
 assert.deepEqual(withNewNode(before),placed);
 assert.deepEqual(before,snapshot);
 // A deliberate placement belongs to the author, even directly on the line.
 assert.deepEqual(withNewNode(before,{position:{x:104,y:0}}).position,{x:104,y:0});
});
test('new records avoid each visible hyperedge arm and can use free space between participants',()=>{
 // The top arm crosses the origin, although no pairwise chord does.
 const crossing=manualDrawing([[0,-300],[-300,300],[300,300]],[[0,1,2]]);
 const point=withNewNode(crossing).position;
 assert.ok(Math.abs(point.x)>56||point.y>140||point.y< -340);
 // The origin is on a pairwise chord, but clear of all three arms.
 const clear=manualDrawing([[-300,0],[300,0],[0,300]],[[0,1,2]]);
 assert.deepEqual(withNewNode(clear).position,{x:0,y:0});
});
test('placement follows a displaced hub when participants on a single row need a bend',()=>{
 // The row at y=60 clears the origin. The off-axis hub at (-183⅓,28)
 // sends its right arm through the footprint at the origin.
 const bent=manualDrawing([[-600,60],[-300,60],[350,60]],[[0,1,2]]);
 assert.notDeepEqual(withNewNode(bent).position,{x:0,y:0});
});
test('manual placement checks finite segments, their clearance and only the receiving layer',()=>{
 const diagonal=manualDrawing([[-250,-220],[250,280]],[[0,1]]);
 assert.notDeepEqual(withNewNode(diagonal).position,{x:0,y:0},'nearby diagonal crosses the new record footprint');
 const outside=manualDrawing([[200,0],[400,0]],[[0,1]]);
 assert.deepEqual(withNewNode(outside).position,{x:0,y:0},'extension of a distant branch is free');
 diagonal.layers.push({id:'other',name:'Other',visible:true,mailuoLayoutMode:'manual'});
 assert.deepEqual(withNewNode(diagonal,{layerId:'other'}).position,{x:0,y:0});
 diagonal.layers[0].mailuoLayoutMode='auto';
 assert.equal(withNewNode(diagonal).position,undefined);
});
test('changing one layer mode leaves another automatic layer at the same positions',async()=>{
 const data=await fixture();
 const graph=importPack(data).editor.snapshot,view=structuredClone(data.views[0]);
 for(const n of view.authoredDisplay.nodeDisplays){delete n.position;delete n.fixed;}
 const project=async v=>composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view:v,snapshot:graph}));
 const first=await project(view),other=view.authoredDisplay.nodeDisplays.filter(n=>n.layerId==='layer:people').map(n=>n.id);
 const manual=structuredClone(view);manual.authoredDisplay=planAuthoredLayerLayout(view.authoredDisplay,'layer:letters','manual',first.nodePositions);
 const second=await project(manual);for(const id of other)assert.deepEqual(second.nodePositions.get(id),first.nodePositions.get(id));
 const automatic=structuredClone(manual);automatic.authoredDisplay=planAuthoredLayerLayout(manual.authoredDisplay,'layer:letters','auto');
 const third=await project(automatic);for(const id of other)assert.deepEqual(third.nodePositions.get(id),first.nodePositions.get(id));
});
test('first layout edit locks the pre-edit transform once and never rewrites an existing space',async()=>{
 const data=await fixture(),graph=importPack(data).editor.snapshot,view=structuredClone(data.views[0]);
 const prepared=await prepareAuthoredSpatial({view,snapshot:graph});
 assert.equal(prepared.status,'authored');
 const config=view.authoredDisplay,spaces=inspectAuthoredLayerSpaces(config).spaces;
 assert.equal(spaces.size,0);
 const plan=deriveAuthoredLayerPlan(config,prepared.layout,prepared.unitScale,undefined,id=>spaces.get(id));
 const transforms=new Map([...plan.transforms].map(([id,transform])=>[id,{scale:transform.scale,originX:transform.originX,originY:transform.originY}]));
 const locked=ensureAuthoredLayerSpaces(config,transforms);
 const saved=inspectAuthoredLayerSpaces(locked);assert.equal(saved.issues.length,0);assert.equal(saved.spaces.size,config.layers.length);
 for(const layer of config.layers)assert.deepEqual(saved.spaces.get(layer.id),transforms.get(layer.id));
 const fixed=setAuthoredLayerSpace(locked,{type:'layer.space.set',id:config.layers[0].id,scale:2.5,originX:7,originY:-3});
 const replay=ensureAuthoredLayerSpaces(fixed,transforms);
 assert.deepEqual(inspectAuthoredLayerSpaces(replay).spaces.get(config.layers[0].id),{scale:2.5,originX:7,originY:-3});
});
test('explicit automatic mode can reflow creation positions while undeclared legacy coordinates remain exact',async()=>{
 const data=await fixture(),graph=importPack(data).editor.snapshot,view=structuredClone(data.views[0]);
 const legacy=composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view,snapshot:graph}));
 for(const node of view.authoredDisplay.nodeDisplays)assert.deepEqual(legacy.nodePositions.get(node.id),node.position);
 view.authoredDisplay.layers[0].mailuoLayoutMode='auto';
 const automatic=composePreparedAuthoredSpatial(await prepareAuthoredSpatial({view,snapshot:graph}));
 assert(view.authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:letters').some(node=>JSON.stringify(automatic.nodePositions.get(node.id))!==JSON.stringify(node.position)));
 for(const node of view.authoredDisplay.nodeDisplays.filter(node=>node.layerId==='layer:people'))assert.deepEqual(automatic.nodePositions.get(node.id),node.position);
});
