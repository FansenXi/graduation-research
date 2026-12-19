import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const src=new URL('../../apps/web-react/src/ReadingConnection.tsx',import.meta.url);
const require=createRequire(src);
const {createElement}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('.',src)),contents:
  "export {ReadingConnection} from './ReadingConnection.tsx'; export {RecordReading,recordHasReadableContent,recordBodyFields} from './RecordReading.tsx';"},
  bundle:true,platform:'node',jsx:'automatic',
  format:'cjs',packages:'external',write:false,loader:{'.css':'empty'},logLevel:'silent'});
const component={exports:{}};
new Function('module','exports','require',bundle.outputFiles[0].text)(component,component.exports,require);
const render=props=>renderToStaticMarkup(createElement(component.exports.ReadingConnection,props));

function sample(){
  const roles={author:['a'],participant:['b','c']};
  const relation={id:'r',typeId:'letter',schemaVersion:1,roles,
    fields:{description:'告知印刷决定',source_ids:['s']}};
  const sources=new Map([['s',{id:'s',url:'https://example.org/letter'}],['t',{id:'t'}]]);
  return {
    route:{node:{id:'display2',entityId:'b'},layer:{name:'人物'},direction:'enter',
      mappingIds:['route'],evidence:[{relationId:'r'}]},
    originId:'a',origin:'甲',destination:'乙',
    snapshot:{relations:new Map([['r',relation]]),sources},
    types:[{id:'letter',label:'书信往来',roles:{author:{label:'写信人'},participant:{label:'收信人'}},
      fields:[{id:'source_ids',dataType:'source-reference-list'}]}],
    contexts:[],presentation:{evidencePolicy:{relationStatusField:'status',statusLabels:{}}},
    roleName:(_,role)=>role==='author'?'写信人':'收信人',recordName:id=>({a:'甲',b:'乙',c:'丙'})[id],
    sourceName:id=>id==='s'?'书信原件':'学会纪要',
  };
}

test('a route shows the actual roles, third participant and source once without editing actions',()=>{
  const props=sample();
  props.route.evidence.push({relationId:'r'});
  const html=render(props);
  assert.match(html,/aria-label="返回记录"/);
  assert.match(html,/aria-label="前往 人物 · 乙"/);
  assert.match(html,/书信往来.*写信人.*甲.*收信人.*乙.*丙.*告知印刷决定/);
  assert.match(html,/href="https:\/\/example.org\/letter".*书信原件/);
  assert.equal(html.match(/告知印刷决定/g).length,1);
  assert.doesNotMatch(html,/编辑|添加语义|再加一种关系/);
});

test('navigation survives absent or stale evidence without inferring history from a shared endpoint',()=>{
  const props=sample();
  delete props.route.evidence;
  assert.doesNotMatch(render(props),/书信往来/);
  props.route.evidence=[{relationId:'missing'},{relationId:'r'}];
  props.snapshot.relations.get('r').roles.participant=['c'];
  const html=render(props);
  assert.match(html,/前往 人物 · 乙/);
  assert.match(html,/未收录两者的共同关系/);
  assert.doesNotMatch(html,/书信往来/);
  props.route.node.entityId='a';
  props.destination=props.origin;
  assert.match(render(props),/同一记录的另一处显示/);
  assert.doesNotMatch(render(props),/书信往来/);
});

test('opposite semantic roles retain their own sources and show context evidence separately',()=>{
  const props=sample(),relation=props.snapshot.relations.get('r');
  relation.roles={author:['a'],participant:['b']};
  const item={relationTypeId:'letter',schemaVersion:1};
  relation.mailuoSemantics={items:[
    {...item,id:'first',roles:relation.roles,fields:{alias:'来信'},sourceIds:['s']},
    {...item,id:'second',roles:{author:['b'],participant:['a']},fields:{alias:'回函'},sourceIds:['t']},
  ]};
  props.contexts=[{claims:[{evidence:{relationIds:['r'],sourceIds:[],note:'两封信的共同出处'}}]}];
  const html=render(props);
  const details=html.match(/<details.*?<\/details>/gs);
  assert.equal(details.length,2);
  assert.match(details[0],/来信.*写信人 甲.*收信人 乙.*书信原件/);
  assert.doesNotMatch(details[0],/学会纪要|共同出处/);
  assert.match(details[1],/回函.*写信人 乙.*收信人 甲.*学会纪要/);
  assert.doesNotMatch(details[1],/书信原件|共同出处/);
  assert.match(html,/关系共用证据.*两封信的共同出处/);
});

test('only citations targeting this relation are shown, with the verified passage highlighted',()=>{
  const props=sample();
  const locator={sourceId:'t',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'同意'};
  const version={sourceId:'t',versionId:'v1',pages:[{pageId:'p1',text:'同意印刷'}]};
  const citation={id:'quoted',target:{kind:'relation',id:'r'},locator,originalLocator:locator,status:'verified'};
  props.citations={sources:props.snapshot.sources,sourceVersions:new Map([['v1',version]]),
    citations:new Map([['quoted',citation],['other',{...citation,id:'other',target:{kind:'relation',id:'other'}}]])};
  const html=render(props);
  assert.match(html,/学会纪要/);
  assert.match(html,/<mark data-citation-highlight="quoted">同意<\/mark>印刷/);
  assert.doesNotMatch(html,/data-citation-id="other"|确认当前定位|设置引文/);
});

test('following an authored route never upgrades review status and respects the project vocabulary',()=>{
  const props=sample(),record=props.snapshot.relations.get('r');
  record.fields.status='candidate';
  assert.match(render(props),/待核验/);
  props.presentation.evidencePolicy.statusLabels.candidate='仅为假说';
  assert.match(render(props),/仅为假说/);
  assert.doesNotMatch(render(props),/已核验/);
  delete record.fields.status;
  assert.doesNotMatch(render(props),/已核验|仅为假说/);
});

const renderRecord=props=>renderToStaticMarkup(createElement(component.exports.RecordReading,props));
function recordSample(){
  const {snapshot,sourceName}=sample();
  const locator={sourceId:'s',versionId:'v1',pageId:'p1',range:{start:0,end:2},excerpt:'同意'};
  const version={sourceId:'s',versionId:'v1',pages:[{pageId:'p1',text:'同意印刷'}]};
  const quote={id:'quote',target:{kind:'record',id:'a'},locator,originalLocator:locator,status:'verified'};
  return {record:{id:'a',fields:{name:'甲'}},snapshot,sourceName,
    labelField:'name',dateField:'date',title:'甲',type:{fields:[{id:'name',dataType:'string',label:'姓名'}]},
    citations:{sources:snapshot.sources,sourceVersions:new Map([['v1',version]]),citations:new Map([['quote',quote]])}};
}

test('record citations expose source and version, independently of field references and without edit actions',()=>{
  const props=recordSample();
  const html=renderRecord(props);
  assert.match(html,/href="https:\/\/example.org\/letter".*记录引文 · 1/);
  assert.match(html,/<mark data-citation-highlight="quote">同意<\/mark>印刷/);
  assert.doesNotMatch(html,/依据字段|记录来源|确认当前定位|采用这个位置|设置引文/);
  props.record.mailuoFieldSources={format:'mailuo-field-sources',version:1,fields:[{fieldId:'name',sourceIds:['s']}]};
  const combined=renderRecord(props);
  assert.equal(combined.match(/href=/g).length,1);
  assert.match(combined,/依据字段：姓名.*记录引文 · 1/);
  assert.doesNotMatch(combined,/记录来源/);
});

test('a different record or a relation with the same ID leaves neither source nor citation placeholder',()=>{
  const props=recordSample(),index=props.citations.citations,quote=index.get('quote');
  index.clear();
  index.set('other',{...quote,id:'other',target:{kind:'record',id:'b'}});
  index.set('relation',{...quote,id:'relation',target:{kind:'relation',id:'a'}});
  assert.equal(renderRecord(props),renderRecord({...props,citations:undefined}));
  assert.doesNotMatch(renderRecord(props),/记录引文|来源|书信原件|同意印刷/);
});

test('the reader keeps the category, layer and precise dates without repeating a year in the heading',()=>{
  const props=recordSample();
  props.layer='开卷导览';
  props.type.label='著作';
  props.type.fields.push({id:'date',dataType:'string',label:'出版日期'});
  props.title=props.record.fields.name='《彗星概要》1705';
  props.record.fields.date='1705';
  const html=renderRecord(props);
  assert.equal(html.match(/1705/g).length,1);
  assert.match(html,/著作 · 开卷导览/);
  props.record.fields.date='1705-12-24';
  assert.match(renderRecord(props),/class="record-date"[^>]*>1705-12-24</);
  props.record.fields.date='1705';
  props.title='第 1705 章';
  assert.match(renderRecord(props),/class="record-date"[^>]*>1705</);
});

test('an expanded record description identifies the explanation separately from original evidence',()=>{
  const props=recordSample();
  props.type.fields.push({id:'description',dataType:'text',label:'说明'});
  props.record.fields.description='对勘误信的说明';
  const html=renderRecord({...props,expanded:true});
  assert.match(html,/<div id="([^"]+)"><p>对勘误信的说明<\/p><\/div><button type="button" aria-controls="\1" aria-expanded="true">收起说明<\/button>/);
  assert.doesNotMatch(html,/全文|<h3[^>]*>说明<\/h3>/);
  assert.match(html,/书信原件/);
});

test('a custom excerpt keeps its field heading as the accessible description of its short action',()=>{
  const props=recordSample();
  const heading='原始记录与修订版之间的差异';
  props.type.fields.push({id:'comparison',dataType:'text',label:heading});
  props.record.fields.comparison='本条记录中的校改';
  const html=renderRecord({...props,expanded:true});
  assert.equal(html.split(heading).length,2);
  assert.match(html,/<h3 id="([^"]+)">原始记录与修订版之间的差异<\/h3>.*aria-describedby="\1">收起内容<\/button>/);
  assert.doesNotMatch(html,/收起说明|全文/);
});

test('the reader opens only linked texts, and only an author can quote or start checking a record',()=>{
  const props=recordSample(),preview=renderRecord(props);
  assert.match(preview,/查看原文/);
  assert.doesNotMatch(preview,/摘引原文|核对定位|确认当前定位|确认新位置/);
  const actions={onSetCitation(){},onReverify(){}};
  props.citations.citations.get('quote').status='unverified';
  const edit=renderRecord({...props,citationActions:actions});
  assert.match(edit,/摘引原文/);
  assert.match(edit,/核对定位/);
  assert.doesNotMatch(edit,/确认当前定位|确认新位置/);
  props.citations.citations.clear();
  assert.doesNotMatch(renderRecord(props),/查看原文|摘引原文|书信原件/);
  assert.match(renderRecord({...props,citationActions:actions}),/摘引原文/);
  props.citations.sourceVersions.clear();
  assert.doesNotMatch(renderRecord({...props,citationActions:actions}),/查看原文|摘引原文/);
});


test('reading action reflects text, notes and citations belonging to this record',()=>{
  const {recordHasReadableContent:has,recordBodyFields:fields}=component.exports;
  const type={fields:[{id:'name',dataType:'string'},{id:'date',dataType:'string'},
    {id:'description',dataType:'text'},{id:'analysis',label:'分析',dataType:'text'},
    {id:'review',dataType:'text'},{id:'source_ids',dataType:'source-reference-list'}]};
  const record={id:'a',fields:{name:'标题',date:'1705',description:'  ',source_ids:['s']}};
  const cite=(id,target)=>({id,target,locator:{sourceId:'s'}});
  const citations={citations:new Map([['other',cite('other',{kind:'record',id:'b'})],
    ['relation',cite('relation',{kind:'relation',id:'a'})]])};
  assert.equal(has(record,type,'name','date',citations),false);
  record.fields.review='已确认';
  assert.equal(has(record,type,'name','date',citations,{field:'review',label:'已确认'}),false);
  delete record.fields.review;
  record.fields.analysis='有正文';assert.equal(has(record,type,'name','date',citations),true);
  assert.deepEqual(fields(record,type,'name','date').map(f=>f.id),['analysis']);
  delete record.fields.analysis;record.mailuoNote='笔记';assert.equal(has(record,type,'name','date',citations),true);
  delete record.mailuoNote;citations.citations.set('mine',cite('mine',{kind:'record',id:'a'}));
  assert.equal(has(record,type,'name','date',citations),true);
});
