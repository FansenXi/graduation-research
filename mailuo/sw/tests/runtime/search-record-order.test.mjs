import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles}=await build({
  entryPoints:[fileURLToPath(new URL('../../apps/web-react/src/search-fields.ts',import.meta.url))],
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {searchRecords}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

test('exact, initial and internal title hits precede body, note and reference matches in stable order',()=>{
  const titles=new Map([['a','访谈'],['b','回访 Oak'],['c','Tree'],['d','Oak Tree'],['e','Oak'],['f','oak'],['g','图版'],['h','页码']]);
  const records=[...titles.keys()].map(id=>({id,typeId:'record',fields:{}}));
  records[0].fields.body='Oak Tree';
  records[2].mailuoNote='See Oak';
  records[4].fields.body='OAK';
  records[6].fields.source='source';
  records[7].fields.person='e';
  const types=[{id:'record',fields:[{id:'body',dataType:'text'},{id:'source',dataType:'source-reference'},{id:'person',dataType:'record-reference'}]}];
  const {searchMatches,searchFieldHits}=searchRecords(records,types,'  OAk ',titles,new Map([['source','Oak study']]));
  assert.deepEqual(searchMatches.map(item=>item.id),['e','f','d','b','a','c','g','h']);
  assert.deepEqual(searchFieldHits.get('e').map(hit=>hit.field.id),['body']);
  assert.equal(searchFieldHits.get('g')[0].displayValue,'Oak study');
  assert.equal(searchFieldHits.get('h')[0].displayValue,'Oak');
  assert.equal(searchRecords(records,types,' ',titles,new Map()).searchMatches.length,0);
});
