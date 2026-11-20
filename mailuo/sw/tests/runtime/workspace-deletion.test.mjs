import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const input=JSON.parse(await readFile(new URL('../fixtures/authored-view-two-layers.json',import.meta.url),'utf8'));
const graph={...structuredClone(input),views:[]};
const record={type:'record.delete',id:'person:a',expectedRevision:0};
const relation={type:'relation.delete',id:'relation:letter',expectedRevision:0};

assert.throws(()=>prepareWorkspaceBatch(graph,[record]),/record referenced by relation relation:letter/);
assert.throws(()=>prepareWorkspaceBatch(graph,[{...relation,expectedRevision:1}]),/stale relation revision/);
assert.throws(()=>prepareWorkspaceBatch(input,[relation]),/两层观察.*对应的显示/);
assert.throws(()=>prepareWorkspaceBatch({...graph,citations:[{id:'c1',target:{kind:'relation',id:relation.id}}]},[relation]),/引文 c1/);
const withNavigation={...graph,views:[{id:'navigation',positions:{},crossScaleAnchors:[{recordId:'person:a',macroRecordId:'person:b'}]}]};
assert.throws(()=>prepareWorkspaceBatch(withNavigation,[relation,record]),/navigation.*跨层导航/);
const changed=prepareWorkspaceBatch(graph,[relation,record]);
assert.deepEqual(changed.workspace.records,[input.records[1]]);
assert.deepEqual(changed.workspace.relations,[]);
assert.deepEqual(changed.workspace.sources,input.sources);
assert.deepEqual(changed.changes.map(({kind,id,after})=>[kind,id,after.present]),
  [['relation','relation:letter',false],['record','person:a',false]]);
assert.equal(graph.records.length,2);
assert.equal(graph.relations.length,1);
console.log('PASS shared deletion guards for graph, revision, authored view, navigation and citations');
