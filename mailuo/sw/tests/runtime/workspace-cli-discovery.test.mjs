import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareWorkspaceBatch} from '../../dist/workspace-commands/src/index.js';

const cli=fileURLToPath(new URL('../../tools/workspace-edit.mjs',import.meta.url));
const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',input,timeout:10000});
function output(result){
  assert.equal(result.status,0,result.stderr||result.error?.message);
  return JSON.parse(result.stdout);
}

const list=output(run(['operations','list','--json']));
assert.equal(list.version,1);
assert.equal(new Set(list.operations.map(command=>command.type)).size,list.operations.length);
for(const command of list.operations){
  assert.deepEqual(output(run(['operations','describe',command.type,'--json'])),{version:list.version,operation:command});
  assert.equal(command.input.properties.type.const,command.type);
  assert.ok(command.input.required.includes('type'));
  assert.equal(command.input.additionalProperties,false);
}
for(const type of ['relation.semantic.upsert','relation.semantic.remove']){
  const semanticCommand=list.operations.find(command=>command.type===type);
  assert.ok(semanticCommand,`${type} must be discoverable through the workspace CLI`);
  assert.ok(semanticCommand.input.required.includes('relationId'));
}
const semanticUpsert=list.operations.find(command=>command.type==='relation.semantic.upsert');
assert.deepEqual(semanticUpsert.input.required,['type','relationId','value']);
assert.deepEqual(semanticUpsert.input.properties.value.required,['id','relationTypeId','schemaVersion','roles','fields']);
const view=list.operations.find(command=>command.type==='view.edit');
const viewOperations=view.input.properties.operations.items.oneOf;
assert.deepEqual(viewOperations.map(item=>item.properties.type.const),
  ['position.set','position.remove','node-display.add','relation-display.add','relation-display.semantics.set','layer-transition.add',
    'node-displays.position','node-display.move','node-displays.move','layer.visibility.set','layer.move','layer.depth.set','layer.remove','view.setting']);
const byType=new Map(viewOperations.map(item=>[item.properties.type.const,item]));
assert.deepEqual(byType.get('node-display.add').required,['type','id','layerId','recordId']);
assert.deepEqual(byType.get('relation-display.add').properties.branches.items.required,['id','role','nodeDisplayId']);
assert.deepEqual(byType.get('relation-display.semantics.set').required,['type','id','relationId','semanticIds']);
assert.deepEqual(byType.get('relation-display.semantics.set').properties.semanticIds.oneOf,
  [byType.get('relation-display.add').properties.semanticIds,{type:'null'}]);
assert.deepEqual(byType.get('layer-transition.add').required,['type','id','upperNodeDisplayId','lowerNodeDisplayId']);
assert.deepEqual(byType.get('layer.visibility.set').required,['type','id','visible']);
assert.equal(byType.get('layer.visibility.set').properties.visible.type,'boolean');
assert.deepEqual(byType.get('layer.depth.set').required,['type','id','depth']);
const batchPositions=byType.get('node-displays.position');
assert.deepEqual(batchPositions.required,['type','layerId','items']);
assert.deepEqual(batchPositions.properties.items.items.required,['id','position']);
assert.equal(batchPositions.properties.items.items.additionalProperties,false);
assert.deepEqual(batchPositions.properties.items.items.properties.position.oneOf.map(item=>item.type),['null','object']);
const moveDisplay=byType.get('node-display.move');
assert.deepEqual(moveDisplay.required,['type','id','targetLayerId','x','y']);
assert.equal(moveDisplay.properties.duplicate.const,'keep-both');
assert.equal(moveDisplay.properties.removeTransitions.uniqueItems,true);
assert.equal(moveDisplay.additionalProperties,false);
const deletion=list.operations.find(command=>command.type==='record.delete-linked');
assert.ok(deletion,'the coordinated deletion command must be discoverable');
assert.deepEqual(deletion.input.required,['type','id']);
assert.equal(view.input.properties.operations.minItems,1);
assert.equal(run(['operations','describe','unregistered.command','--json']).status,1);
assert.equal(run(['operations','describe','__proto__','--json']).status,1);
assert.equal(run(['operations','list','--json','extra']).status,2);

const workspace={format:'mailuo-workspace',formatVersion:'0.5.1',id:'discovery',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string',required:true}]}],relationTypes:[]},
  records:[],relations:[],sources:[],
};
const operations=[
  {type:'record.upsert',value:{id:'a',typeId:'person',schemaVersion:1,fields:{name:'钟表匠'}}},
  {type:'view.edit',viewId:'default',operations:[{type:'position.set',id:'a',x:12,y:8}]},
];
const directory=await mkdtemp(join(tmpdir(),'mailuo-discovery-'));
const base=join(directory,'base.json'),edits=join(directory,'edits.json'),destination=join(directory,'output.json');
try {
  await writeFile(base,JSON.stringify(workspace));
  await writeFile(edits,JSON.stringify(operations));
  const expected=prepareWorkspaceBatch(workspace,operations);
  const preview=output(run(['preview','--workspace',base,'--operations',edits]));
  assert.deepEqual(preview.changes,expected.changes);
  assert.deepEqual(output(run(['preview','--workspace',base,'--operations','-'],JSON.stringify(operations))),preview);
  assert.deepEqual(output(run(['preview','--workspace','-','--operations',edits],JSON.stringify(workspace))),preview);
  assert.deepEqual((await readdir(directory)).sort(),['base.json','edits.json']);

  const invalid=run(['apply','--workspace',base,'--operations','-','--output',destination],'[{');
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/invalid JSON in stdin/);
  assert.deepEqual((await readdir(directory)).sort(),['base.json','edits.json']);
  const both=run(['preview','--workspace','-','--operations','-'],'[]');
  assert.equal(both.status,2);
  assert.match(both.stderr,/only one input/);

  const result=output(run(['apply','--workspace',base,'--operations','-','--output',destination],JSON.stringify(operations)));
  assert.deepEqual(result.changes,preview.changes);
  assert.deepEqual(JSON.parse(await readFile(destination,'utf8')),expected.workspace);
  const repeated=run(['apply','--workspace','-','--operations',edits,'--output',destination],JSON.stringify(workspace));
  assert.equal(repeated.status,1);
  assert.deepEqual(JSON.parse(await readFile(base,'utf8')),workspace);
  assert.deepEqual(JSON.parse(await readFile(destination,'utf8')),expected.workspace);
} finally {
  for(const path of [destination,edits,base]){
    await unlink(path).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
  await rmdir(directory);
}
console.log('Workspace command discovery and stdin parity passed');
