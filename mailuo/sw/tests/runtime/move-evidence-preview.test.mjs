import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/move-evidence-preview.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {moveRelationEvidence}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const relation={id:'relation:review',typeId:'letter',schemaVersion:1,roles:{recipient:['person:b']},
  fields:{source_id:'source:review',source_ids:['source:review','source:archive']}};
const type={id:'letter',version:1,roles:{recipient:{min:1}},fields:[{id:'source_id',dataType:'source-reference'},
  {id:'source_ids',dataType:'source-reference-list'}]};
const labels={'source:review':'复核来源','source:archive':'档案来源','source:quotation':'引文来源'};
const citation={id:'citation:review',target:{kind:'relation',id:'relation:review'},status:'unverified',
  locator:{sourceId:'source:quotation',versionId:'version:1',pageId:'page:1'},
  originalLocator:{sourceId:'source:quotation',versionId:'version:1',pageId:'page:1'}};

test('move evidence lists the relation sources once and separately identifies each citation and its status',()=>{
  const before=structuredClone({relation,type,citation});
  const result=moveRelationEvidence({relation,type,contexts:[],citations:[citation],sourceName:id=>labels[id]});
  assert.deepEqual(result.sources,[{id:'source:review',name:'复核来源'},{id:'source:archive',name:'档案来源'}]);
  assert.deepEqual(result.citations,[{id:'citation:review',sourceName:'引文来源',versionId:'version:1',pageId:'page:1',status:'unverified'}]);
  assert.equal(result.citationState,'available');
  assert.deepEqual({relation,type,citation},before);
});

test('an unavailable or unreadable citation index is not presented as a checked empty index',()=>{
  const base={relation,type,contexts:[],sourceName:id=>labels[id]};
  assert.equal(moveRelationEvidence(base).citationState,'unavailable');
  assert.equal(moveRelationEvidence({...base,citationError:'invalid citations'}).citationState,'error');
  assert.equal(moveRelationEvidence({...base,citations:[]}).citationState,'available');
});
