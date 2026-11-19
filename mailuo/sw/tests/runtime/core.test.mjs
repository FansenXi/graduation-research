import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {SchemaRegistry} from '../../dist/schema-engine/src/index.js';
import {WorkspaceEditor,blankSnapshot} from '../../dist/command-engine/src/index.js';
import {SemanticProjector} from '../../dist/projection-engine/src/semantic.js';
import {CameraController} from '../../dist/camera-engine/src/index.js';
import {exportPack,importPack,joinPack} from '../../dist/package-io/src/index.js';
import {ShardedPackReader} from '../../dist/data-engine/src/index.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const base=path.join(root,'domain-packs/history-of-science');
const schema=new SchemaRegistry(JSON.parse(await fs.readFile(path.join(base,'schemas/history-types.json'),'utf8')));
const manifest=JSON.parse(await fs.readFile(path.join(base,'manifest.json'),'utf8'));
// Invalid legacy schemas are rejected, never silently normalized.
let rejectedLegacy=false;
try { schema.registerRelationType({id:'invalid.legacy.roles',version:1,roles:['source','target'],fields:[]}); }
catch (error) { rejectedLegacy=/role-to-constraint/.test(String(error)); }
assert.ok(rejectedLegacy,'legacy array roles must fail loudly');
let rejectedConstraint=false;
try { schema.registerRelationType({id:'invalid.cardinality',version:1,roles:{source:{min:2,max:1}},fields:[]}); }
catch { rejectedConstraint=true; }
assert.ok(rejectedConstraint,'invalid role cardinality must fail loudly');

const reader=new ShardedPackReader(manifest,{text: p=>fs.readFile(path.join(base,p),'utf8')});
let assertions=0;
const check=(ok,msg)=>{assert.ok(ok,msg);assertions++};
const records=[];for(const shard of manifest.files.filter(f=>f.kind==='record')){
  for(const line of (await fs.readFile(path.join(base,shard.path),'utf8')).trim().split('\n'))records.push(JSON.parse(line));
}
const relations=await reader.getRelations(),sources=await reader.getSources();
check(records.length===67,'record count');check(relations.length===94,'relation count');check(sources.length===7,'source count');
check((await reader.getRecord('m:auzout'))?.fields.name==='阿德里安·奥祖','shard resolver');
const snapshot={records:new Map(records.map(x=>[x.id,x])),relations:new Map(relations.map(x=>[x.id,x])),sources:new Map(sources.map(x=>[x.id,x])),revision:0};
check([...snapshot.records.values()].every(r=>schema.validateRecord(r).ok),'base record validity');
check([...snapshot.relations.values()].every(r=>schema.validateRelation(r,snapshot.records).ok),'base relation validity');
const editor=new WorkspaceEditor(snapshot,schema);
const type={id:'research.trade',label:'仪器贸易',version:1,fields:[{id:'name',dataType:'string',required:true},{id:'amount',dataType:'quantity'},{id:'currency',dataType:'string'}]};
editor.transact([{type:'schema.publish',value:type}]);
const tx=editor.transact([{type:'record.upsert',value:{id:'trade:01',typeId:'research.trade',schemaVersion:1,fields:{name:'示范交易',amount:{value:20,unit:'pound'},currency:'GBP'}}}]);
check(tx.changedIds.includes('trade:01'),'custom type and record');
check(editor.snapshot.records.has('trade:01'),'record saved');
check(editor.undo()&&!editor.snapshot.records.has('trade:01'),'undo');
check(editor.redo()&&editor.snapshot.records.has('trade:01'),'redo');
let failed=false;try{editor.transact([{type:'record.upsert',value:{id:'trade:bad',typeId:'research.trade',schemaVersion:1,fields:{name:'Bad',amount:'nonsense'}}}]);}catch{failed=true;}
check(failed&&!editor.snapshot.records.has('trade:bad'),'invalid transaction rollback');
failed=false;try{editor.transact([{type:'record.delete',id:'m:auzout'}]);}catch{failed=true;}
check(failed&&editor.snapshot.records.has('m:auzout'),'referenced record protected');
const relType={id:'research.purchase',version:1,roles:{buyer:{min:1,max:1},seller:{min:1,max:1},goods:{min:1,max:2}},fields:[]};
// New relation type registry must also be editable, via a schema command in later increments.
const reg=editor.schema;reg.registerRelationType(relType);
const altEditor=new WorkspaceEditor(editor.snapshot,reg);
altEditor.transact([{type:'relation.upsert',value:{id:'purchase:01',typeId:'research.purchase',schemaVersion:1,roles:{buyer:['m:auzout'],seller:['m:boyle'],goods:['m:burattini']},fields:{}}}]);
check(altEditor.snapshot.relations.has('purchase:01'),'multi-role relation');
const port=exportPack('test',altEditor.snapshot,reg);
const recovered=importPack(JSON.parse(JSON.stringify(port)));
check(recovered.editor.snapshot.records.size===68,'package record roundtrip');
check(recovered.editor.snapshot.relations.size===95,'package relation roundtrip');
failed=false;try{joinPack(port,{...port,records:[{...port.records[0],fields:{name:'conflicting'}}]});}catch{failed=true;}
check(failed,'package collision protection');
const projection=new SemanticProjector({granularityField:'tier',overviewTiers:['macro'],rules:[{id:'macro',enterZoom:0,exitZoom:0,allowedTiers:['macro']},{id:'detail',enterZoom:1.8,exitZoom:1.55,allowedTiers:['macro','micro']}],portalLinks:{telescope:['m:auzout','m:boyle']}});
const context=(zoom)=>({zoom,focusIds:['telescope'],expandedIds:new Set(),viewport:{width:1200,height:800},filters:{}});
const macro=projection.project(snapshot.records,relations,context(1));
const micro=projection.project(snapshot.records,relations,context(2));
check(macro.level==='macro'&&micro.level==='detail','LOD thresholds');
check(micro.nodes.some(n=>n.entityId==='m:auzout'),'micro revealed via portal');
check(projection.project(snapshot.records,relations,context(1.65)).level==='detail','LOD hysteresis');
check(projection.project(snapshot.records,relations,context(1.5)).level==='macro','LOD retreat');
check(micro.nodes.filter(n=>n.kind==='record').every(n=>snapshot.records.has(n.entityId)),'no invented facts');
let now=0,queue=new Map(),key=0;
const scheduler={now:()=>now,request:cb=>{queue.set(++key,cb);return key;},cancel:k=>queue.delete(k)};
let cameraUpdates=0;const camera=new CameraController({x:0,y:0,scale:1},scheduler,()=>cameraUpdates++);
const advance=(dt)=>{now+=dt;const callbacks=[...queue.values()];queue.clear();callbacks.forEach(fn=>fn(now));};
camera.animateTo({x:100,y:20,scale:2},400);advance(200);check(camera.getState().x>0&&camera.getState().x<100,'camera interpolation');
camera.animateTo({x:-80,y:40,scale:1.5},400);advance(200);check(camera.getState().x>-80&&camera.getState().x<100,'interruptible from current state');
const before=camera.getState(),anchorX=260,anchorY=160;const worldX=(anchorX-before.x)/before.scale,worldY=(anchorY-before.y)/before.scale;
camera.zoomAt(anchorX,anchorY,1.3);const after=camera.getState();check(Math.abs(after.x+after.scale*worldX-anchorX)<1e-8&&Math.abs(after.y+after.scale*worldY-anchorY)<1e-8,'pinch/wheel anchor invariance');
console.log(JSON.stringify({passed:assertions,base:{records:records.length,relations:relations.length,sources:sources.length},runtime:{customType:true,transactions:true,undoRedo:true,multirole:true,roundtrip:true,lod:true,camera:true}},null,2));
