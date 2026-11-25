import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {prepareWorkspaceBatchV3,planStructuralViewChange} from '../../dist/workspace-commands/src/index.js';
const fresh=()=>({format:'mailuo-workspace',formatVersion:'0.5.3',id:`workspace:${randomUUID()}`,schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[],exchange:{format:'mailuo-exchange',version:1}});
const edit=(viewId,operations)=>[{type:'view.edit',viewId,operations}];
test('implicit default view materializes only after a change and preserves input',async()=>{
 const base=fresh(),before=structuredClone(base),value=`视图-${randomUUID()}`;
 const result=await prepareWorkspaceBatchV3(base,edit('default',[{type:'view.setting',key:'label',value}]));
 assert.deepEqual(base,before);assert.deepEqual(result.workspace.views,[{id:'default',positions:{},label:value}]);
 assert.deepEqual(result.changes.find(x=>x.kind==='view').before,{present:false});
 const noChange=await prepareWorkspaceBatchV3(base,edit('default',[{type:'position.remove',id:`unused:${randomUUID()}`} ]));
 assert.deepEqual(noChange.workspace,base);assert.deepEqual(noChange.changes,[]);
 const preview=planStructuralViewChange(base,base,'default');assert.deepEqual(preview.removed,[]);assert.deepEqual(preview.blockers,[]);
});
test('unknown or stale view remains rejected, including explicit-view workspaces',async()=>{
 const base=fresh(),missing=`missing:${randomUUID()}`;
 await assert.rejects(prepareWorkspaceBatchV3(base,edit(missing,[{type:'view.setting',key:'label',value:'x'}])),/not found/);
 assert.throws(()=>planStructuralViewChange(base,base,missing),/view no longer exists/);
 const explicit={...fresh(),views:[{id:`view:${randomUUID()}`,positions:{}}]};
 await assert.rejects(prepareWorkspaceBatchV3(explicit,edit('default',[{type:'view.setting',key:'label',value:'x'}])),/not found/);
 const changed=await prepareWorkspaceBatchV3(explicit,edit(explicit.views[0].id,[{type:'view.setting',key:'label',value:'现有视图'}]));
 assert.equal(changed.workspace.views[0].label,'现有视图');
 assert.throws(()=>planStructuralViewChange(explicit,{...explicit,views:[]},explicit.views[0].id),/view no longer exists/);
});