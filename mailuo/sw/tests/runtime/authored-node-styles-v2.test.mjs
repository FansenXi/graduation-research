import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as packageIO from '../../dist/package-io/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';

if(typeof packageIO.decodeWorkspaceV2!=='function'){
  if(process.env.MAILUO_REQUIRE_V2==='1')throw Error('V2 exchange integration is required for this test');
  console.log('SKIP V2 node-style exchange: this base predates the V2 exchange integration');
  process.exit(0);
}
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const edit=join(root,'tools/workspace-edit.mjs'),pack=join(root,'tools/workspace-pack.mjs');
const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-node-v2-')),safe=await realpath(temp);
assert.equal(dirname(safe),tempBase);assert.ok(basename(safe).startsWith('mailuo-node-v2-'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function run(command,...args){
  const result=spawnSync(process.execPath,[command,...args],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024});
  let body;try{body=JSON.parse(result.status===0?result.stdout:result.stderr);}catch{throw Error(`CLI ${result.status}: ${result.stdout} ${result.stderr}`);}
  return {exitCode:result.status,...body};
}
function ok(command,...args){const result=run(command,...args);assert.equal(result.exitCode,0,JSON.stringify(result));return result;}
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const exists=async path=>{try{await stat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
async function tree(path){
  const entries={};
  async function visit(base=''){for(const item of await readdir(join(path,base),{withFileTypes:true})){
    const rel=base?`${base}/${item.name}`:item.name;
    if(item.isDirectory()){entries[rel+'/']='directory';await visit(rel);}else entries[rel]=digest(await readFile(join(path,...rel.split('/'))));
  }}
  await visit();return entries;
}
try{
  const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
  fixture.schema.recordTypes[0].fields.push({id:'year',dataType:'number'},{id:'recipient',dataType:'string'},
    {id:'period',dataType:'date-range'},{id:'measure',dataType:'quantity'},{id:'recipients',dataType:'array'});
  fixture.records[0].fields={name:'同名材料',year:0,recipient:'乙',period:{start:1664,end:1665},measure:{value:0,unit:'s'},recipients:['乙','丙']};
  fixture.records[1].fields={name:'同名材料',year:1664,recipient:null};
  fixture.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,node:{
    defaults:{shape:'circle',fill:'#112233',labels:{detail:{fields:[{fieldId:'name',future:{keep:true}},{fieldId:'year'}],futureLabel:{keep:true}}}},
    layers:[{layerId:'layer:letters',style:{stroke:'#abcdef'},futureLayer:{keep:true}}]},
    futureStyle:{keep:true}};
  const originalBytes=Buffer.from(JSON.stringify(fixture)),base={...fixture,formatVersion:'0.5.2',
    sourceVersions:[{sourceId:'source:letter',versionId:'v1',pages:[{pageId:'p1',text:'合成'}]}],
    citations:[{id:'opaque-citation',unrecognized:{keep:true}}],unknownRoot:{keep:[null,2]},
    exchange:{format:'mailuo-exchange',version:1,origin:{kind:'workspace',name:'source.json',size:originalBytes.length,sha256:digest(originalBytes),base64:originalBytes.toString('base64')}}};
  const input=join(temp,'input.json'),ops=join(temp,'ops.json'),output=join(temp,'edited.json'),zip=join(temp,'edited.zip'),dir=join(temp,'pack'),round=join(temp,'round.json'),restored=join(temp,'source.json');
  const operations=[
    {type:'view.style.rule.set',viewId:'view:layers',kind:'node',ruleId:'type:person',priority:1,match:{typeId:'fixture.person'}},
    {type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'rule',ruleId:'type:person'},property:'shape',value:'diamond'},
    {type:'view.style.rule.set',viewId:'view:layers',kind:'node',ruleId:'zero:letters',priority:2,match:{layerId:'layer:letters',field:{fieldId:'year',equals:0}}},
    {type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'rule',ruleId:'zero:letters'},property:'fill',value:'#aabbcc'},
    {type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'view'},property:'labels.detail',
      value:{fields:[{fieldId:'year'},{fieldId:'name'},{fieldId:'recipient',fallback:'收信人未记'}],separator:' / '}},
    {type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'view'},property:'labels.selected',
      value:{fields:[{fieldId:'period'},{fieldId:'measure'},{fieldId:'recipients'}],separator:' / '}},
  ];
  const sourceBytes=Buffer.from(JSON.stringify(base));await writeFile(input,sourceBytes);await writeFile(ops,JSON.stringify(operations));
  const preview=ok(edit,'preview','--workspace',input,'--operations',ops);assert.equal(preview.changes.length,1);assert.equal(await exists(output),false);
  ok(edit,'apply','--workspace',input,'--operations',ops,'--output',output);assert.deepEqual(await readFile(input),sourceBytes);
  const saved=await json(output);assert.equal(saved.formatVersion,'0.5.2');assert.deepEqual(saved.records,base.records);
  assert.deepEqual(saved.relations,base.relations);assert.deepEqual(saved.sources,base.sources);assert.deepEqual(saved.views[1],base.views[1]);
  for(const key of ['sourceVersions','citations','unknownRoot','exchange'])assert.deepEqual(saved[key],base[key],key);
  const labels=saved.views[0].authoredStyles.node.defaults.labels.detail;
  assert.deepEqual(labels.futureLabel,{keep:true});assert.deepEqual(labels.fields[1].future,{keep:true});
  assert.deepEqual(saved.views[0].authoredStyles.node.layers[0].futureLayer,{keep:true});
  const explanation=ok(edit,'style','explain','--workspace',output,'--view','view:layers','--node','node:a:letters','--stage','detail','--json').resolution;
  assert.equal(explanation.style.shape,'diamond');assert.equal(explanation.style.fill,'#aabbcc');
  assert.equal(explanation.label.text,'0 / 同名材料 / 乙');assert.equal(explanation.sources.fill.id,'zero:letters');
  const typed=ok(edit,'style','explain','--workspace',output,'--view','view:layers','--node','node:a:letters','--stage','selected','--json').resolution;
  assert.equal(typed.label.text,'1664–1665 / 0 s / 乙、丙');
  const other=ok(edit,'style','explain','--workspace',output,'--view','view:layers','--node','node:a:people','--stage','detail','--json').resolution;
  assert.equal(other.style.fill,'#112233');
  ok(pack,'convert','--input',output,'--to','archive','--output',zip);
  const archive=await readFile(zip);assert.throws(()=>packageIO.importPackArchive(archive),/invalid archive|unsupported/);
  assert.deepEqual((await packageIO.decodePackArchiveV2(archive)).raw.views,saved.views);
  ok(pack,'convert','--input',zip,'--to','pack','--output',dir);
  ok(pack,'convert','--input',dir,'--to','workspace','--output',round);
  const reopened=await json(round);
  for(const key of ['schema','records','relations','sources','views','sourceVersions','citations','unknownRoot'])assert.deepEqual(reopened[key],saved[key],key);
  const decoded=await packageIO.decodeWorkspaceV2(JSON.stringify(reopened));
  const resolver=prepareAuthoredStyles(decoded.raw.views[0],decoded.editor.snapshot,{schema:decoded.editor.schema.toJSON()});assert.equal(resolver.status,'ready');
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'detail'}).label.text,'0 / 同名材料 / 乙');
  assert.equal(resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'}).label.text,'1664–1665 / 0 s / 乙、丙');
  ok(pack,'restore-original','--input',round,'--output',restored);assert.deepEqual(await readFile(restored),originalBytes);

  const badOps=join(temp,'bad.json'),badOut=join(temp,'bad-out.json');
  await writeFile(badOps,JSON.stringify([{type:'view.style.set',viewId:'view:layers',kind:'node',target:{scope:'view'},property:'labels.detail',value:{fields:[{fieldId:'year'}]}}]));
  assert.match(run(edit,'apply','--workspace',output,'--operations',badOps,'--output',badOut).error,/cannot preserve unknown label field data/);
  assert.equal(await exists(badOut),false);
  for(const name of ['history-of-science','history-seed']){
    const source=join(root,'domain-packs',name),before=await tree(source),a=join(temp,`${name}.json`),b=join(temp,`${name}-ops.json`),c=join(temp,`${name}-edited.json`),d=join(temp,`${name}-dir`),e=join(temp,`${name}-original`);
    ok(pack,'convert','--input',source,'--to','workspace','--output',a);
    const original=await json(a);assert.equal(original.views[0].authoredStyles,undefined);
    await writeFile(b,JSON.stringify([{type:'view.style.set',viewId:original.views[0].id,kind:'node',target:{scope:'view'},property:'labels.overview',value:{fields:[{fieldId:'name'}]}}]));
    ok(edit,'apply','--workspace',a,'--operations',b,'--output',c);
    const changed=await json(c);
    for(const key of ['records','relations','sources','schema','contexts','contextVersions','exchange'])assert.deepEqual(changed[key],original[key],`${name}: ${key}`);
    ok(pack,'convert','--input',c,'--to','pack','--output',d);
    ok(pack,'restore-original','--input',d,'--output',e);
    assert.deepEqual(await tree(e),before,`${name}: restore source`);assert.deepEqual(await tree(source),before,`${name}: source unchanged`);
    console.log(`PASS ${name}: node view setting with V2 source recovery`);
  }
  console.log('PASS V2 node rules, stage label explain, unknown extension preservation and JSON/ZIP/directory reopen');
}finally{await rm(safe,{recursive:true,force:true});}
