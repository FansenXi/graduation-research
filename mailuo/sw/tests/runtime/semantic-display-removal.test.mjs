import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {decodeProject} from '../../dist/project-files/src/index.js';
import {planStructuralViewChange} from '../../dist/workspace-commands/src/structural-view-plan.js';
import {classifyWorkspaceOccurrence} from '../../dist/workspace-commands/src/workspace-identity-classification.js';

const {workspace}=await decodeProject(await readFile(new URL('../../../evidence/semantic-editor/semantic-demo.mlproj',import.meta.url)));
const itemPath=['relations','0','mailuoSemantics','items','0'];
function removeDisplay(change=()=>{}){
  const input=structuredClone(workspace);
  change(input.relations[0].mailuoSemantics);
  const next=structuredClone(input),view=next.views[0],config=view.authoredDisplay;
  config.nodeDisplays=config.nodeDisplays.filter(n=>n.id!=='node:a:letters');
  const here=config.relationDisplays[0];
  here.branches=here.branches.filter(b=>b.nodeDisplayId!=='node:a:letters');
  return planStructuralViewChange(input,next,view.id);
}
test('removing a display with branch sender preserves semantic roles and other layers',()=>{
  const {blockers,candidate}=removeDisplay();
  assert.deepEqual(blockers,[]);
  assert.deepEqual(candidate.relations,workspace.relations);
  assert.deepEqual(candidate.views[0].authoredDisplay.relationDisplays[1],workspace.views[0].authoredDisplay.relationDisplays[1]);
});
test('semantic roles have declared keys but still carry live participant references',()=>{
  const classify=(tail,key=false)=>classifyWorkspaceOccurrence(workspace,[...itemPath,...tail],key);
  assert.deepEqual(classify(['roles','sender'],true),{kind:'value'});
  assert.deepEqual(classify(['roles','sender','0']),{kind:'reference',domain:'record'});
  assert.deepEqual(classify(['fields','source_id']),{kind:'reference',domain:'source'});
  assert.deepEqual(classify(['fields','alias']),{kind:'value'});
});
test('unrecognized semantic references continue to block removal',()=>{
  for(const change of [
    s=>s.version=2, s=>s.format='unknown', s=>s.items[0].roles.sender='malformed',
    s=>s.items[0].roles.custom=['sender'],s=>s.items[0].fields.custom='sender',
    s=>s.items[0].annotation={sender:true},s=>s.items[0].legacy={ref:'sender'},
  ])assert.ok(removeDisplay(change).blockers.some(x=>x.includes('mailuoSemantics')),String(change));
});
