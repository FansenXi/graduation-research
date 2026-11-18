import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildContextIndex,parseContextProjectionConfig,parseResearchContextDocuments,projectContextAtScale,resolveMacroRegion} from '../../dist/context-engine/src/index.js';

const pack=new URL('../../domain-packs/history-seed/',import.meta.url);
const read=file=>readFileSync(new URL(file,pack),'utf8');
const json=file=>JSON.parse(read(file));
const manifest=json('manifest.json');
const rows=kind=>manifest.files.filter(file=>file.kind===kind).flatMap(file=>read(file.path).trim().split('\n').map(line=>JSON.parse(line)));
const refs={recordIds:new Set(rows('record').map(row=>row.id)),relations:new Map(rows('relation').map(row=>[row.id,row])),sourceIds:new Set(rows('source').map(row=>row.id))};
const documents=parseResearchContextDocuments(manifest.contexts.map(json),refs);
assert.equal(documents.length,3);
const index=buildContextIndex(documents);
assert.ok(index.byRecordId.get('m:huygens').includes('context:telescope'));
assert.ok(index.byRecordId.get('m:huygens').includes('context:timekeeping'));
const policy=parseContextProjectionConfig(json(manifest.views[0]).contextProjection);
for(const doc of documents){
  const [macro,topic,activity,evidence]=[.52,1.25,1.8,2.3].map(scale=>projectContextAtScale(doc,policy,scale));
  assert.equal(macro.sections.length,0);
  assert.equal(topic.sections.length,3);
  assert.equal(topic.visibleMembershipIds.length,0);
  assert.ok(activity.visibleMembershipIds.length>0);
  assert.ok(evidence.visibleMembershipIds.length>activity.visibleMembershipIds.length);
}
const clock=index.byContextId.get('context:timekeeping');
assert.equal(resolveMacroRegion(clock,{kind:'activity',id:'sea-trial'}).primaryMacroId,'navigation');
assert.equal(resolveMacroRegion(clock,{kind:'record',id:'isochronism'}).primaryMacroId,'pendulum');
const tycho=index.byContextId.get('context:tycho-kepler');
assert.equal(resolveMacroRegion(tycho,{kind:'record',id:'log-computation'}).primaryMacroId,'log');
const invalid=structuredClone(clock);
invalid.memberships[0].subject.id='missing';
assert.throws(()=>parseResearchContextDocuments([invalid],refs),/missing record/);
console.log('PASS three real context resources, shared identity, four-scale projection, remapping, dangling reference rejection');
