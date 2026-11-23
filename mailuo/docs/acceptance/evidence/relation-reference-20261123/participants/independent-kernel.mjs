import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';
import * as cmd from '../../dist/workspace-commands/src/index.js';
const dir=new URL('./independent-kernel/',import.meta.url);fs.mkdirSync(dir,{recursive:true});
const v2=JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
v2.formatVersion='0.5.2';v2.exchange={format:'mailuo-exchange',version:1};v2.views=v2.views.slice(0,1);v2.schema.relationTypes[0].roles.author.min=0;
v2.records.push({id:'person:c',typeId:'fixture.person',schemaVersion:1,fields:{name:'丙'}});
for(const l of ['letters','people'])v2.views[0].authoredDisplay.nodeDisplays.push({id:`node:c:${l}`,entityId:'person:c',layerId:`layer:${l}`,position:{x:410,y:l==='letters'?70:170}});
const before=await migrateWorkspaceV2ToV3(v2); const s=structuredClone(before.relations[0]);s.id='relation:independent'; before.relations.push(s);
const bad=structuredClone(before.views[0].authoredDisplay.relationDisplays[0]);bad.id='display:unrelated';bad.relationId=s.id;bad.branches.find(b=>b.id==='recipient').participantId='person:c';before.views[0].authoredDisplay.relationDisplays.push(bad);
const original=structuredClone(before); const draft=structuredClone(before.relations[0]);draft.roles.recipient=['person:c'];
function save(name,obj){const text=JSON.stringify(obj,null,2);fs.writeFileSync(new URL(name,dir),text);console.log(name+' sha256='+createHash('sha256').update(text).digest('hex'));}
save('before.json',before);
await assert.rejects(cmd.prepareWorkspaceBatchV3(before,[{type:'relation.upsert',expectedRevision:0,value:draft}]),/分支失效/);assert.deepEqual(before,original);console.log('PASS direct incomplete batch rejected without mutating input');
const plan=cmd.planRelationParticipantEdit(before,draft);assert.equal(plan.ready,true);const staged=await cmd.prepareWorkspaceBatchV3(before,plan.operations);
assert.deepEqual(staged.workspace.relations.find(r=>r.id===s.id),s);assert.deepEqual(staged.workspace.views[0].authoredDisplay.relationDisplays.find(d=>d.id===bad.id),bad);
for(const layer of ['letters','people']){const b=staged.workspace.views[0].authoredDisplay.relationDisplays.find(d=>d.id===`display:letter:${layer}`).branches.find(x=>x.id==='recipient');assert.equal(b.participantId,'person:c');assert.equal(b.nodeDisplayId,`node:c:${layer}`)}
save('after.json',staged.workspace);console.log('PASS complete transaction updates R and leaves unrelated pre-existing invalid branch unchanged');
const api=cmd.createWorkspaceHistoryApi();let session=await api.startWorkspaceSession('independent-kernel',before);async function act(id,action){let req={workspaceId:'independent-kernel',expectedRevision:session.revision,requestId:id,action};session=(await api.commitHistoryAction(session,await api.prepareHistoryAction(session,req))).session;}
await act('edit',{kind:'edit',operations:plan.operations});assert.deepEqual(session.workspace,staged.workspace);await act('undo',{kind:'undo'});assert.deepEqual(session.workspace,before);await act('redo',{kind:'redo'});assert.deepEqual(session.workspace,staged.workspace);console.log('PASS complete transaction single undo and redo');
const ext=structuredClone(before);ext.views[0].authoredDisplay.relationDisplays[0].branches.find(b=>b.id==='recipient').extra={keep:'原样'};const snapshot=structuredClone(ext);assert.throws(()=>cmd.planRelationParticipantEdit(ext,draft),/未知扩展/);assert.deepEqual(ext,snapshot);console.log('PASS unknown affected branch extension clearly rejected and input preserved');
