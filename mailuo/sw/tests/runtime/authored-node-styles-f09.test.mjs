import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importPack,exportPackArchive,importPackArchive} from '../../dist/package-io/src/index.js';
import {prepareWorkspaceBatch,workspaceCommandRegistry} from '../../dist/workspace-commands/src/index.js';
import {prepareAuthoredStyles} from '../../dist/presentation-engine/src/index.js';
import {ViewEditor} from '../../dist/view-engine/src/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const fixture=JSON.parse(await readFile(join(root,'tests/fixtures/authored-view-two-layers.json'),'utf8'));
const base=structuredClone(fixture),viewId='view:layers';
base.schema.recordTypes[0].fields.push({id:'year',dataType:'number'},{id:'recipient',dataType:'string'},
  {id:'shelf',dataType:'string'},{id:'flag',dataType:'boolean'},{id:'details',dataType:'object'},
  {id:'period',dataType:'date-range'},{id:'measure',dataType:'quantity'},{id:'recipients',dataType:'array'},{id:'emptyList',dataType:'array'});
base.records[0].fields={name:'同名材料',year:0,recipient:'',shelf:'馆藏甲',flag:false,details:{nested:true},
  period:{start:'1664-01',end:'1664-12'},measure:{value:0,unit:'s'},recipients:['乙','丙',0,false],emptyList:[]};
base.records[1].fields={name:'同名材料',year:1664,recipient:null,shelf:'馆藏乙',flag:true};
base.views[0].authoredStyles={format:'mailuo-authored-styles',version:1,
  node:{defaults:{shape:'circle',fill:'#112233',stroke:'#445566',labels:{
    overview:{fields:[{fieldId:'name'}],fallback:'未命名'},
    detail:{fields:[{fieldId:'name'},{fieldId:'year'},{fieldId:'recipient',fallback:'收信人未记'},
      {fieldId:'flag'},{fieldId:'missing'},{fieldId:'details',fallback:'详情不可显示'}],separator:' / ',fallback:'空材料'},
    selected:{fields:[{fieldId:'name'},{fieldId:'shelf',fallback:'无馆藏号'}],separator:' · '},
  }},layers:[{layerId:'layer:letters',style:{stroke:'#aabbcc'}}]},futureRoot:{keep:true}};
const original=structuredClone(base);
const rule=(id,match,priority=1)=>({type:'view.style.rule.set',viewId,kind:'node',ruleId:id,priority,match});
const set=(target,property,value)=>({type:'view.style.set',viewId,kind:'node',target,property,value});
const clear=(target,property)=>({type:'view.style.clear',viewId,kind:'node',target,property});
const remove=id=>({type:'view.style.rule.remove',viewId,kind:'node',ruleId:id});
const prepared=(workspace=base)=>prepareAuthoredStyles(workspace.views[0],importPack(workspace).editor.snapshot);
const node=(workspace,id,stage='overview')=>{
  const resolver=prepared(workspace);assert.equal(resolver.status,'ready');return resolver.resolveNode({nodeDisplayId:id,stage});
};

test('type, field, layer and display precedence share records without changing them',()=>{
  const ops=[
    rule('type:person',{typeId:'fixture.person'},5),
    set({scope:'rule',ruleId:'type:person'},'shape','diamond'),
    rule('field:zero',{layerId:'layer:letters',typeId:'fixture.person',field:{fieldId:'year',equals:0}},10),
    set({scope:'rule',ruleId:'field:zero'},'fill','#aa0000'),
    set({scope:'node-display',nodeDisplayId:'node:a:letters'},'fill','#00aa00'),
  ];
  const result=prepareWorkspaceBatch(base,ops).workspace;
  assert.deepEqual(base,original);assert.deepEqual(result.records,base.records);assert.deepEqual(result.relations,base.relations);
  assert.deepEqual(result.sources,base.sources);assert.deepEqual(result.views[1],base.views[1]);
  const a=node(result,'node:a:letters'),b=node(result,'node:b:letters'),otherLayer=node(result,'node:a:people');
  assert.equal(a.style.shape,'diamond');assert.equal(a.sources.shape.id,'type:person');
  assert.equal(a.style.fill,'#00aa00');assert.equal(a.sources.fill.level,'display');
  assert.equal(a.style.stroke,'#aabbcc');assert.equal(a.sources.stroke.level,'layer');
  assert.equal(b.style.fill,'#112233');assert.equal(otherLayer.style.fill,'#112233');
  const unwrapped=prepareWorkspaceBatch(result,[clear({scope:'node-display',nodeDisplayId:'node:a:letters'},'fill')]).workspace;
  assert.equal(node(unwrapped,'node:a:letters').style.fill,'#aa0000');
  assert.equal(node(unwrapped,'node:a:letters').sources.fill.id,'field:zero');
  assert.equal(node(unwrapped,'node:a:people').style.fill,'#112233');
  const removed=prepareWorkspaceBatch(unwrapped,[remove('field:zero')]).workspace;
  assert.equal(node(removed,'node:a:letters').style.fill,'#112233');
  assert.deepEqual(result.records,base.records);
  const nullRule=prepareWorkspaceBatch(base,[rule('field:null',{field:{fieldId:'recipient',equals:null}},4),
    set({scope:'rule',ruleId:'field:null'},'stroke','#ff0000')]).workspace;
  assert.equal(node(nullRule,'node:b:letters').style.stroke,'#ff0000');
  const absent=structuredClone(nullRule);delete absent.records[1].fields.recipient;
  assert.equal(node(absent,'node:b:letters').style.stroke,'#aabbcc','missing does not match explicit null');
  const legacy=structuredClone(base);delete legacy.views[0].authoredStyles;
  assert.equal(prepared(legacy).status,'absent','older views retain the renderer fallback');
  const unlayered=structuredClone(legacy);delete unlayered.views[0].authoredDisplay;
  const configured=prepareWorkspaceBatch(unlayered,[rule('type:person',{typeId:'fixture.person'},0),
    set({scope:'rule',ruleId:'type:person'},'shape','square')]).workspace;
  assert.equal(configured.views[0].authoredStyles.node.rules[0].style.shape,'square');
  assert.deepEqual(configured.records,unlayered.records);
});

test('ordered label preview reports values, fallback and omission for every stage',()=>{
  const a=node(base,'node:a:letters','detail').label,b=node(base,'node:b:letters','detail').label;
  assert.equal(a.text,'同名材料 / 0 / 收信人未记 / false / 详情不可显示');
  assert.deepEqual(a.attempts.map(({fieldId,status,reason})=>({fieldId,status,...(reason?{reason}:{})})),[
    {fieldId:'name',status:'value'},{fieldId:'year',status:'value'},
    {fieldId:'recipient',status:'fallback',reason:'empty'},{fieldId:'flag',status:'value'},
    {fieldId:'missing',status:'omitted',reason:'missing'},{fieldId:'details',status:'fallback',reason:'unsupported'},
  ]);
  assert.equal(b.text,'同名材料 / 1664 / 收信人未记 / true / 详情不可显示');
  assert.equal(b.attempts[2].reason,'missing');
  assert.equal(node(base,'node:a:letters','overview').label.text,'同名材料');
  assert.equal(node(base,'node:a:letters','selected').label.text,'同名材料 · 馆藏甲');
  const missingSelected=structuredClone(base);delete missingSelected.views[0].authoredStyles.node.defaults.labels.selected;
  const fallback=node(missingSelected,'node:a:letters','selected').label;
  assert.equal(fallback.stage,'selected');assert.equal(fallback.sourceStage,'detail');
  const onlyMissing=structuredClone(base);
  onlyMissing.views[0].authoredStyles.node.defaults.labels.selected={fields:[{fieldId:'absent'}],fallback:'未登记'};
  const empty=node(onlyMissing,'node:a:letters','selected').label;
  assert.equal(empty.text,'未登记');assert.equal(empty.fallbackUsed,true);
  assert.deepEqual(empty.attempts,[{fieldId:'absent',status:'omitted',reason:'missing'}]);
});

test('declared date ranges, quantities and scalar lists format without changing values',()=>{
  const workspace=prepareWorkspaceBatch(base,[set({scope:'view'},'labels.selected',{
    fields:[{fieldId:'period',fallback:'日期未知'},{fieldId:'measure'},{fieldId:'recipients'},
      {fieldId:'emptyList',fallback:'名单为空'},{fieldId:'details',fallback:'详情不可显示'}],separator:' / ',
  })]).workspace;
  const editor=importPack(workspace).editor,schema=editor.schema.toJSON(),before=structuredClone(workspace);
  const resolver=prepareAuthoredStyles(workspace.views[0],editor.snapshot,{schema});assert.equal(resolver.status,'ready');
  schema.recordTypes[0].fields.find(field=>field.id==='period').dataType='object';
  const result=resolver.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'});
  assert.equal(result.label.text,'1664-01–1664-12 / 0 s / 乙、丙、0、false / 名单为空 / 详情不可显示');
  assert.equal(result.label.attempts[3].reason,'empty');assert.equal(result.label.attempts[4].reason,'unsupported');
  assert.deepEqual(workspace,before,'formatting and later schema changes do not mutate the snapshot');
  const withoutSchema=node(workspace,'node:a:letters','selected').label;
  assert.equal(withoutSchema.text,'日期未知 / 名单为空 / 详情不可显示','callers without schema keep the pre-existing behavior');
  const invalidList=structuredClone(editor.snapshot);
  invalidList.records.get('person:a').fields.recipients=['乙',{id:'c'}];
  invalidList.records.get('person:a').fields.period='not a range';
  const invalid=prepareAuthoredStyles(workspace.views[0],invalidList,{schema:editor.schema.toJSON()});
  assert.equal(invalid.status,'ready');
  const invalidLabel=invalid.resolveNode({nodeDisplayId:'node:a:letters',stage:'selected'}).label;
  assert.equal(invalidLabel.attempts[0].reason,'unsupported');assert.equal(invalidLabel.attempts[2].reason,'unsupported');
});

test('rule edits keep ordering and refuse to discard unknown rule or selector data',()=>{
  const seeded=prepareWorkspaceBatch(base,[rule('r1',{typeId:'fixture.person'},1),rule('r2',{typeId:'fixture.person'},2)]).workspace;
  const rules=seeded.views[0].authoredStyles.node.rules;
  rules[0].future={keep:true};rules[0].match.futureMatch={keep:'match'};
  rules[0].match.field={fieldId:'year',equals:0,futureField:{keep:true}};
  rules[0].style={fill:'#ffffff',futureStyle:{keep:true}};
  const before=structuredClone(seeded);
  const updated=prepareWorkspaceBatch(seeded,[rule('r1',{typeId:'fixture.person',field:{fieldId:'year',equals:1664}},7)]).workspace;
  const next=updated.views[0].authoredStyles.node.rules[0];
  assert.equal(next.priority,7);assert.equal(next.match.field.equals,1664);
  assert.deepEqual(next.future,{keep:true});assert.deepEqual(next.match.futureMatch,{keep:'match'});
  assert.deepEqual(next.match.field.futureField,{keep:true});assert.deepEqual(next.style,before.views[0].authoredStyles.node.rules[0].style);
  assert.deepEqual(updated.views[0].authoredStyles.node.rules.map(item=>item.id),['r1','r2']);
  assert.throws(()=>prepareWorkspaceBatch(seeded,[rule('r1',{field:{fieldId:'recipient',equals:'乙'}},7)]),/cannot preserve unknown node rule match\.field/);
  assert.throws(()=>prepareWorkspaceBatch(seeded,[remove('r1')]),/cannot remove node rule r1 with unknown data/);
  assert.deepEqual(seeded,before);
  assert.throws(()=>prepareWorkspaceBatch(base,[rule('bad',{layerId:'missing'},0)]),/layer-missing/);
  assert.throws(()=>prepareWorkspaceBatch(base,[rule('bad',{field:{fieldId:'year'}},0)]),/equals is required/);
  assert.throws(()=>prepareWorkspaceBatch(base,[{...rule('bad',{},0),priority:0.1}]),/safe integer/);
  assert.throws(()=>prepareWorkspaceBatch(base,[{...rule('bad',{},0),kind:'edge'}]),/kind must be node/);
  assert.throws(()=>prepareWorkspaceBatch(base,[set({scope:'branch',displayId:'display:letter:letters',branchId:'sender'},'shape','square')]),/branch style target requires edge kind/);
  assert.throws(()=>prepareWorkspaceBatch(base,[{...set({scope:'node-display',nodeDisplayId:'node:a:letters'},'fill','#abcdef'),kind:'edge'}]),/node-display style target requires node kind/);
  assert.throws(()=>prepareWorkspaceBatch(base,[set({scope:'node-display',nodeDisplayId:'node:a:letters',layerId:'layer:people'},'fill','#abcdef')]),/target\.layerId is not valid/);
});

test('label updates preserve opaque metadata or fail with an exact path',()=>{
  const workspace=structuredClone(base),styles=workspace.views[0].authoredStyles;
  const detail=styles.node.defaults.labels.detail;
  detail.extraSpec={keep:true};detail.fields[0].extraField={keep:true};
  styles.node.defaults.labels.futureStage={not:'ours'};
  styles.node.layers[0].futureLayer={keep:true};
  styles.node.displays=[{nodeDisplayId:'node:a:letters',style:{fill:'#abcdef'},futureDisplay:{keep:true}}];
  const before=structuredClone(workspace);
  const result=prepareWorkspaceBatch(workspace,[
    set({scope:'view'},'labels.detail',{fields:[{fieldId:'year'},{fieldId:'name'},{fieldId:'recipient',fallback:'未知'}],separator:'; '}),
    clear({scope:'layer',layerId:'layer:letters'},'stroke'),
    clear({scope:'node-display',nodeDisplayId:'node:a:letters'},'fill'),
  ]).workspace;
  const saved=result.views[0].authoredStyles.node;
  assert.deepEqual(saved.defaults.labels.detail.extraSpec,{keep:true});
  assert.deepEqual(saved.defaults.labels.detail.fields[1].extraField,{keep:true});
  assert.deepEqual(saved.defaults.labels.futureStage,{not:'ours'});
  assert.deepEqual(saved.layers[0].futureLayer,{keep:true});assert.deepEqual(saved.layers[0].style,{});
  assert.deepEqual(saved.displays[0].futureDisplay,{keep:true});assert.deepEqual(saved.displays[0].style,{});
  assert.equal(node(result,'node:a:letters','detail').label.text,'0; 同名材料; 未知');
  assert.deepEqual(workspace,before);
  assert.throws(()=>prepareWorkspaceBatch(workspace,[clear({scope:'view'},'labels.detail')]),/labels\.detail\.extraSpec/);
  assert.throws(()=>prepareWorkspaceBatch(workspace,[set({scope:'view'},'labels.detail',{fields:[{fieldId:'year'}]})]),/cannot preserve unknown label field data/);
  assert.throws(()=>prepareWorkspaceBatch(workspace,[clear({scope:'view'},'labels')]),/labels\.futureStage/);
  const allLabels=prepareWorkspaceBatch(workspace,[set({scope:'view'},'labels',{
    detail:{fields:[{fieldId:'name'},{fieldId:'year'}]},overview:{fields:[{fieldId:'name'}]}})]).workspace;
  assert.deepEqual(allLabels.views[0].authoredStyles.node.defaults.labels.futureStage,{not:'ours'});
  assert.deepEqual(allLabels.views[0].authoredStyles.node.defaults.labels.detail.extraSpec,{keep:true});
  assert.deepEqual(allLabels.views[0].authoredStyles.node.defaults.labels.detail.fields[0].extraField,{keep:true});
  const prototype=structuredClone(base);
  prototype.views[0].authoredStyles.node.defaults.labels.detail=JSON.parse('{"fields":[{"fieldId":"name","__proto__":{"kept":true}}],"__proto__":{"tag":"kept"}}');
  const protectedPrototype=prepareWorkspaceBatch(prototype,[set({scope:'view'},'labels.detail',{fields:[{fieldId:'name'}],separator:' / '})]).workspace;
  const safeLabel=protectedPrototype.views[0].authoredStyles.node.defaults.labels.detail;
  assert.equal(Object.hasOwn(safeLabel,'__proto__'),true);assert.deepEqual(safeLabel.__proto__,{tag:'kept'});
  assert.equal(Object.hasOwn(safeLabel.fields[0],'__proto__'),true);assert.deepEqual(safeLabel.fields[0].__proto__,{kept:true});
  const duplicate=structuredClone(workspace);
  duplicate.views[0].authoredStyles.node.defaults.labels.detail.fields.push({fieldId:'name',extraField:'second'});
  assert.throws(()=>prepareWorkspaceBatch(duplicate,[set({scope:'view'},'labels.detail',{fields:[{fieldId:'name'},{fieldId:'name'}]})]),/cannot preserve unknown label field data/);
  const blocked=structuredClone(base);blocked.views[0].authoredStyles={format:'foreign',version:9,data:[1,2]};
  assert.throws(()=>prepareWorkspaceBatch(blocked,[rule('new',{},1)]),/occupied by an unrecognized value/);
});

test('commands are discoverable and CLI preview/apply/explain preserve authored view isolation',async()=>{
  assert.ok(workspaceCommandRegistry['view.style.rule.set']);assert.ok(workspaceCommandRegistry['view.style.rule.remove']);
  const tempBase=await realpath(tmpdir()),temp=await mkdtemp(join(tempBase,'mailuo-node-f09-')),safe=await realpath(temp);
  assert.equal(dirname(safe),tempBase);assert.ok(basename(safe).startsWith('mailuo-node-f09-'));
  const input=join(temp,'input.json'),ops=join(temp,'ops.json'),output=join(temp,'output.json'),cli=join(root,'tools/workspace-edit.mjs');
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'});
  try{
    const operations=[rule('type:person',{typeId:'fixture.person'},1),set({scope:'rule',ruleId:'type:person'},'shape','square'),
      set({scope:'node-display',nodeDisplayId:'node:a:letters'},'fill','#123456'),
      set({scope:'view'},'labels.selected',{fields:[{fieldId:'period'},{fieldId:'measure'},{fieldId:'recipients'}],separator:' / '})];
    const inputBytes=Buffer.from(JSON.stringify(base));await writeFile(input,inputBytes);await writeFile(ops,JSON.stringify(operations));
    const preview=run('preview','--workspace',input,'--operations',ops);assert.equal(preview.status,0,preview.stderr);
    assert.equal(JSON.parse(preview.stdout).changes.length,1);assert.equal((await readdir(temp)).includes('output.json'),false);
    const apply=run('apply','--workspace',input,'--operations',ops,'--output',output);assert.equal(apply.status,0,apply.stderr);
    const result=JSON.parse(await readFile(output,'utf8'));assert.deepEqual(await readFile(input),inputBytes);
    const explain=run('style','explain','--workspace',output,'--view',viewId,'--node','node:a:letters','--stage','detail','--json');
    assert.equal(explain.status,0,explain.stderr);
    const resolution=JSON.parse(explain.stdout).resolution;
    assert.equal(resolution.style.shape,'square');assert.equal(resolution.style.fill,'#123456');
    assert.equal(resolution.label.attempts[2].status,'fallback');assert.equal(resolution.label.attempts[4].status,'omitted');
    const typed=run('style','explain','--workspace',output,'--view',viewId,'--node','node:a:letters','--stage','selected','--json');
    assert.equal(typed.status,0,typed.stderr);assert.equal(JSON.parse(typed.stdout).resolution.label.text,'1664-01–1664-12 / 0 s / 乙、丙、0、false');
    assert.deepEqual(result.records,base.records);assert.deepEqual(result.views[1],base.views[1]);
    const zip=exportPackArchive(result),roundtrip=importPackArchive(zip);
    assert.deepEqual(roundtrip.views[0].authoredStyles,result.views[0].authoredStyles);
    const absent=join(temp,'absent.json');
    await writeFile(ops,JSON.stringify([rule('broken',{layerId:'missing'},1)]));
    assert.notEqual(run('apply','--workspace',input,'--operations',ops,'--output',absent).status,0);
    await assert.rejects(()=>stat(absent),error=>error.code==='ENOENT');
  }finally{await rm(safe,{recursive:true,force:true});}
});
