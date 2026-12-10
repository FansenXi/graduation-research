import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {mkdtemp,readFile,readdir,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareRelationDraft} from '../../dist/workspace-commands/src/index.js';

const cli=fileURLToPath(new URL('../../tools/workspace-edit.mjs',import.meta.url));
const execute=promisify(execFile);
const relation={id:'r',typeId:'letter',schemaVersion:1,roles:{author:['a'],recipient:['b']},fields:{note:'原说明'},revision:1};
const manifest=Buffer.from('{"format":"mailuo-pack"}\n'),manifestSha256=createHash('sha256').update(manifest).digest('hex');
const baseline={format:'mailuo-workspace',formatVersion:'0.5.3',id:'shared',
  schema:{
    recordTypes:[{id:'person',version:1,fields:[]}],
    relationTypes:[{id:'letter',version:1,roles:{author:{min:1,max:1},recipient:{min:1,max:1}},fields:[{id:'note',dataType:'text'}]}],
  },
  records:['a','b','c'].map(id=>({id,typeId:'person',schemaVersion:1,fields:{},revision:1})),
  relations:[relation],sources:[],views:[],
  exchange:{format:'mailuo-exchange',version:1,origin:{kind:'directory',directories:[],files:[{path:'manifest.json',size:manifest.length,sha256:manifestSha256,base64:manifest.toString('base64')}],manifestSha256}},
};
const root=await mkdtemp(join(tmpdir(),'mailuo-store-'));
const directory=join(root,'shared'),base=join(root,'base.json');
const ops=join(root,'ops.json'),otherOps=join(root,'other-ops.json');
const authorOps=join(root,'author.json'),invalidOps=join(root,'invalid.json');
const record=(id)=>({type:'record.upsert',value:{id,typeId:'person',schemaVersion:1,fields:{}}});
const cliStore=(action,...options)=>execute(process.execPath,[cli,'store',action,'--store',directory,...options],{timeout:10000})
  .then(result=>JSON.parse(result.stdout));
const show=()=>cliStore('show');
const preview=(n,file)=>cliStore('preview','--expect-revision',String(n),'--operations',file);
const commit=(n,id,file)=>cliStore('apply','--expect-revision',String(n),'--request-id',id,'--operations',file);
const expectFailure=(fn,pattern)=>assert.rejects(fn,error=>pattern.test(error.stderr??error.message));
async function cleanupFiles(parent){
  const names=await readdir(parent,{withFileTypes:true}).catch(error=>{
    if(error.code!=='ENOENT')throw error;
    return undefined;
  });
  if(!names)return;
  for(const entry of names){
    if(entry.isFile())await unlink(join(parent,entry.name));
  }
  await rmdir(parent);
}

try{
  const baseJson=JSON.stringify(baseline);
  await writeFile(base,baseJson);
  await writeFile(ops,JSON.stringify([record('b1')]));
  await writeFile(otherOps,JSON.stringify([record('b2')]));
  await writeFile(authorOps,JSON.stringify([{
    type:'relation.upsert',expectedRevision:1,value:{...relation,roles:{...relation.roles,recipient:['c']}},
  }]));
  await writeFile(invalidOps,JSON.stringify([record('temporary'),{
    type:'relation.upsert',expectedRevision:1,value:{...relation,roles:{author:['missing'],recipient:['b']}},
  }]));
  assert.equal((await cliStore('init','--workspace',base)).revision,0);
  assert.deepEqual((await show()).workspace,baseline);
  await expectFailure(()=>cliStore('init','--workspace',base),/EEXIST/);
  assert.equal((await preview(0,ops)).changes[0].id,'b1');
  assert.equal((await readdir(directory)).length,1);
  const candidates=[
    {id:'worker-one',file:ops,record:'b1'},
    {id:'worker-two',file:otherOps,record:'b2'},
  ];
  const outcomes=await Promise.allSettled(candidates.map(item=>commit(0,item.id,item.file)));
  const winner=outcomes.findIndex(result=>result.status==='fulfilled');
  assert.ok(winner>=0);
  assert.equal(outcomes[winner].value.revision,1);
  const loser=outcomes[1-winner];
  assert.equal(loser.status,'rejected');
  assert.match(JSON.parse(loser.reason.stderr).error,/revision or baseline changed|expected revision 0, actual/);
  assert.ok((await show()).workspace.records.some(item=>item.id===candidates[winner].record));
  assert.ok(!(await show()).workspace.records.some(item=>item.id===candidates[1-winner].record));

  await expectFailure(()=>commit(1,'invalid',invalidOps),/missing|dangling/);
  assert.equal((await show()).revision,1);
  assert.equal((await readdir(directory)).length,2);
  const external=await commit(1,'external-author',authorOps);
  assert.equal(external.revision,2);
  const retry=await commit(0,candidates[winner].id,candidates[winner].file);
  assert.equal(retry.replayed,true);
  assert.equal(retry.committedRevision,1);
  assert.equal(retry.revision,2);
  assert.deepEqual(retry.changes,[]);
  await expectFailure(()=>commit(0,candidates[winner].id,candidates[1-winner].file),/different operations|reused with different content/);
  await expectFailure(()=>preview(1,ops),/workspace changed|history preview is stale/);

  const latest=(await show()).workspace.relations[0];
  const draft={...relation,fields:{note:'研究者草稿'}};
  const merged=prepareRelationDraft(relation,latest,draft);
  assert.equal(merged.status,'ready');
  await writeFile(ops,JSON.stringify([merged.operation]));
  assert.equal((await commit(2,'researcher',ops)).revision,3);
  const saved=await show();
  assert.equal(saved.revision,3);
  assert.deepEqual(saved.workspace.relations[0].roles.recipient,['c']);
  assert.equal(saved.workspace.relations[0].fields.note,'研究者草稿');
  assert.equal(await readFile(base,'utf8'),baseJson);
  assert.equal((await readdir(directory)).length,4);

  const name='校订前的摆钟关系';
  const labelled=(action,n,id)=>cliStore(action,'--expect-revision',String(n),'--name',name,...(id?['--request-id',id]:[]));
  assert.equal((await labelled('checkpoint',3,'first-checkpoint')).revision,3);
  assert.equal((await labelled('checkpoint',3,'first-checkpoint')).replayed,true);
  assert.deepEqual((await show()).checkpoints.map(({name,revision})=>({name,revision})),[{name,revision:3}]);
  await writeFile(ops,JSON.stringify([
    record('additional'),
    {type:'view.edit',viewId:'default',operations:[{type:'position.set',id:'additional',x:4,y:5}]},
  ]));
  assert.equal((await commit(3,'new-record-and-layout',ops)).revision,4);
  const checkpoint=(await show()).checkpoints[0],proposed=await labelled('preview-restore',4);
  assert.equal(proposed.changes[0].kind,'restore-checkpoint');
  assert.equal(proposed.changes[0].checkpointId,checkpoint.id);
  assert.deepEqual(proposed.changes[0].resourceDiagnostics,[]);
  assert.equal((await show()).revision,4);
  await expectFailure(()=>labelled('restore',3,'stale-restore'),/workspace changed|history preview is stale/);
  assert.equal((await labelled('restore',4,'restore-checkpoint')).revision,5);
  assert.equal((await labelled('restore',4,'restore-checkpoint')).replayed,true);
  assert.deepEqual((await show()).workspace,saved.workspace);
  assert.equal((await show()).revision,5);
  assert.deepEqual((await show()).checkpoints.map(({name,revision})=>({name,revision})),[{name,revision:3}]);
  assert.equal((await readdir(directory)).length,7,'later work remains in its original generation');
}finally{
  await cleanupFiles(directory);
  await cleanupFiles(root);
}
console.log('PASS cross-process workspace compare-and-swap, rollback, idempotent retry and draft reapply');
