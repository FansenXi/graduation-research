import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {access,mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {migrateWorkspaceV2ToV3} from '../../dist/package-io/src/index.js';

const base={format:'mailuo-workspace',formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1},id:'cli-instance-test',
  schema:{recordTypes:[{id:'person',version:1,fields:[{id:'name',dataType:'string'},{id:'friend',dataType:'record-reference'},
    {id:'evidence',dataType:'source-reference'},{id:'note',dataType:'string'}]}],
  relationTypes:[{id:'history.rel.test',version:1,roles:{source:{min:1,max:1},target:{min:1,max:1}},
    fields:[{id:'description',dataType:'text'},{id:'source_ids',dataType:'source-reference-list'},{id:'source_id',dataType:'source-reference'}]}]},
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'旧甲'}},{id:'b',typeId:'person',schemaVersion:1,fields:{name:'旧乙'}}],
  relations:[{id:'r',typeId:'history.rel.test',schemaVersion:1,roles:{source:['a'],target:['b']},fields:{description:'旧关系',source_ids:['s'],source_id:'s'}}],
  sources:[{id:'s',title:'旧来源',uri:'https://example.test/old'}],views:[]};
const input={sources:[{id:'s',title:'新来源',uri:'https://example.test/source'}],
  records:[{id:'a',typeId:'person',schemaVersion:1,fields:{name:'新甲',friend:'b',evidence:'s',note:'b'}},
    {id:'b',typeId:'person',schemaVersion:1,fields:{name:'新乙'}}],
  relations:[{id:'r',typeId:'history.rel.test',schemaVersion:1,roles:{source:['a'],target:['b']},fields:{description:'a 与 s',source_ids:['s'],source_id:'s'}}]};
const cli=fileURLToPath(new URL('../../tools/instance-import.mjs',import.meta.url));

test('CLI plan/apply share the mapping and reject stale or existing files',async()=>{
  const parent=process.env.MAILUO_CLI_EVIDENCE||tmpdir();await mkdir(parent,{recursive:true});
  const dir=await mkdtemp(join(parent,'instance-cli-'));
  const p=Object.fromEntries(['base','input','plan','output','changed-base','changed-input','occupied','invalid','invalid-plan','invalid-list','invalid-list-plan'].map(name=>[name,join(dir,`${name}.json`)]));
  const target=await migrateWorkspaceV2ToV3(base),baseBytes=Buffer.from(JSON.stringify(target)),inputBytes=Buffer.from(JSON.stringify(input));
  await writeFile(p.base,baseBytes);await writeFile(p.input,inputBytes);await writeFile(p.occupied,'do not replace');
  const run=async(name,args)=>{const result=spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:20000});
    await writeFile(join(dir,`${name}.log`),`exit=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}\n`);return result;};
  const plan=await run('plan',['plan','--workspace',p.base,'--input',p.input,'--plan',p.plan]);assert.equal(plan.status,0,plan.stderr);
  const planned=JSON.parse(plan.stdout),saved=JSON.parse(await readFile(p.plan,'utf8'));assert.deepEqual(saved.plan.mapping,planned.mapping);
  const planBytes=await readFile(p.plan),planExists=await run('existing-plan',['plan','--workspace',p.base,'--input',p.input,'--plan',p.plan]);
  assert.equal(planExists.status,1);assert.deepEqual(await readFile(p.plan),planBytes);
  const apply=await run('apply',['apply','--workspace',p.base,'--input',p.input,'--plan',p.plan,'--output',p.output]);assert.equal(apply.status,0,apply.stderr);
  assert.deepEqual(JSON.parse(apply.stdout).mapping,planned.mapping);
  const out=JSON.parse(await readFile(p.output,'utf8'));
  const maps=Object.fromEntries(['records','relations','sources'].map(kind=>[kind,Object.fromEntries(planned.mapping[kind].map(row=>[row.sourceId,row.targetId]))]));
  assert.notEqual(maps.records.a,'a');assert.notEqual(maps.records.b,'b');assert.notEqual(maps.relations.r,'r');assert.notEqual(maps.sources.s,'s');
  assert.deepEqual(out.records.find(r=>r.id===maps.records.a).fields,{name:'新甲',friend:maps.records.b,evidence:maps.sources.s,note:'b'});
  assert.deepEqual(out.relations.find(r=>r.id===maps.relations.r).roles,{source:[maps.records.a],target:[maps.records.b]});
  assert.deepEqual(out.relations.find(r=>r.id===maps.relations.r).fields.source_ids,[maps.sources.s]);
  assert.deepEqual(out.records.filter(r=>['a','b'].includes(r.id)),target.records);assert.deepEqual(out.relations.find(r=>r.id==='r'),target.relations[0]);
  assert.deepEqual(out.sources.find(s=>s.id==='s'),target.sources[0]);assert.deepEqual(out.views,target.views);
  await writeFile(p['changed-base'],JSON.stringify({...target,id:'changed'}));await writeFile(p['changed-input'],JSON.stringify({...input,sources:[]}));
  for(const [name,workspace,source] of [['stale-target',p['changed-base'],p.input],['stale-source',p.base,p['changed-input']]]){
    const failed=await run(name,['apply','--workspace',workspace,'--input',source,'--plan',p.plan,'--output',join(dir,name+'.json')]);
    assert.equal(failed.status,1);assert.match(failed.stderr,/变化/);
    await assert.rejects(access(join(dir,name+'.json')),{code:'ENOENT'});
  }
  const occupied=await run('occupied',['apply','--workspace',p.base,'--input',p.input,'--plan',p.plan,'--output',p.occupied]);
  assert.equal(occupied.status,1);assert.equal(await readFile(p.occupied,'utf8'),'do not replace');
  const sourceOutput=await run('input-as-output',['apply','--workspace',p.base,'--input',p.input,'--plan',p.plan,'--output',p.input]);assert.equal(sourceOutput.status,1);
  const invalid=structuredClone(input);invalid.records.splice(1,1);invalid.records[0].fields.friend='a';await writeFile(p.invalid,JSON.stringify(invalid));
  const invalidPlan=await run('outside-batch',['plan','--workspace',p.base,'--input',p.invalid,'--plan',p['invalid-plan']]);
  assert.equal(invalidPlan.status,1);assert.match(invalidPlan.stderr,/不在导入批次/);
  await assert.rejects(access(p['invalid-plan']),{code:'ENOENT'});
  const invalidList=structuredClone(input);invalidList.relations[0].fields.source_ids=[{sourceId:'s'}];await writeFile(p['invalid-list'],JSON.stringify(invalidList));
  const badList=await run('invalid-source-list',['plan','--workspace',p.base,'--input',p['invalid-list'],'--plan',p['invalid-list-plan']]);
  assert.equal(badList.status,1);assert.match(badList.stderr,/source_ids/);await assert.rejects(access(p['invalid-list-plan']),{code:'ENOENT'});
  assert.deepEqual(await readFile(p.base),baseBytes);assert.deepEqual(await readFile(p.input),inputBytes);
  console.log('CLI evidence directory: '+dir);
});
