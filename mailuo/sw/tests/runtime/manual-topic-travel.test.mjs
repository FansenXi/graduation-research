// Optional AUTHOR_INPUT points to the author's actual project; without it this
// replays the same three-node geometry in a generated workspace.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/index.js';
import {applyTopicEdit} from '../../dist/workspace-commands/src/topic-edit.js';
const manual=()=>({format:'mailuo-workspace',formatVersion:'0.5.3',id:'travel-generated',exchange:{format:'mailuo-exchange',version:1},
 schema:{recordTypes:[{id:'test.type',version:1,label:'测试',fields:[{id:'name',dataType:'string'}]}],relationTypes:[]},relations:[],sources:[],
 records:['根','交通','住宿'].map((name,i)=>({id:'r:'+i,typeId:'test.type',schemaVersion:1,fields:{name},revision:1})),
 views:[{id:'default',positions:{},authoredDisplay:{format:'mailuo-authored-display',version:1,layers:[{id:'l',name:'图层',visible:true,mailuoLayoutMode:'manual'}],
 nodeDisplays:[[0,0,null],[-150,0,'n:0'],[150,0,'n:0']].map(([x,y,parent],i)=>({id:'n:'+i,entityId:'r:'+i,layerId:'l',position:{x,y},fixed:true,...(parent?{mailuoParentDisplayId:parent}:{})})),relationDisplays:[]}}]});
test('travel branch creation extends outwards while retaining original geometry',async()=>{
 const before=process.env.AUTHOR_INPUT?(await decodeProject(await readFile(process.env.AUTHOR_INPUT))).workspace:manual();
 const snapshot=structuredClone(before),view=before.views[0],record=before.records.find(r=>r.fields.name==='交通');
 const anchor=view.authoredDisplay.nodeDisplays.find(n=>n.entityId===record.id);
 const after=applyTopicEdit(before,{type:'topic.edit',action:'child',viewId:view.id,displayId:anchor.id,name:'交通安排',recordId:'test:manual-new-record',nodeId:'test:manual-new-node',typeId:'test.manual'});
 const added=after.views[0].authoredDisplay.nodeDisplays.find(n=>n.id==='test:manual-new-node');
 assert.equal(added.position.x,anchor.position.x-150);assert.equal(added.mailuoParentDisplayId,anchor.id);
 assert.deepEqual(before,snapshot);for(const node of view.authoredDisplay.nodeDisplays)assert.deepEqual(after.views[0].authoredDisplay.nodeDisplays.find(n=>n.id===node.id),node);
});
