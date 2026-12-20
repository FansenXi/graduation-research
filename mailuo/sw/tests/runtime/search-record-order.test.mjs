import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles}=await build({
  stdin:{resolveDir:fileURLToPath(new URL('../../apps/web-react/src/',import.meta.url)),
    contents:"export * from './search-fields.ts';export * from './search-displays.ts';export {nodeDisplayRenderId} from './preview-reading.ts';"},
  platform:'node',format:'esm',bundle:true,write:false,logLevel:'silent',
});
const {searchRecords,indexSearchDisplays,allSearchTitles,groupSearchResults,nodeDisplayRenderId}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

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

test('active-view headings rank as names and stay attached to their own displays',()=>{
  const records=['mention','other','story'].map(id=>({id,typeId:'record',fields:{}}));
  records[0].mailuoNote='open';
  const names=new Map([['story','Diary'],['mention','Notes'],['other','Opening']]);
  const aliases=new Map([['story',[{id:'a',titles:['Diary · Open','Open']},{id:'b',titles:['open']},{id:'c',titles:['Closed']}]]]);
  const result=searchRecords(records,[],' Open ',names,new Map(),aliases);
  assert.deepEqual(result.searchMatches.map(r=>r.id),['story','other','mention']);
  assert.deepEqual([...result.searchDisplayHits.get('story')],[['a','Open'],['b','open']]);
  assert.equal(result.searchFieldHits.size,0);
  assert.equal(searchRecords(records,[],'Diary',names,new Map(),aliases).searchDisplayHits.size,0);
  assert.deepEqual(searchRecords(records,[],'Closed',names,new Map()).searchMatches,[]);
});

test('display keys are view-local and a remote title cannot select a namesake local display',()=>{
  const name='潮汐预报',record={id:'r',typeId:'record',fields:{}},names=new Map([[record.id,name]]);
  const local=indexSearchDisplays({layers:[{id:'l',visible:false}],
    nodeDisplays:[{id:'same',layerId:'l',entityId:'r'}]},'here',true,undefined,()=>name);
  const remote=viewId=>({viewId,recordId:'r',displayId:'same',id:nodeDisplayRenderId(viewId,'same'),titles:['海港实测']});
  const others=new Map([['r',[remote('there'),remote('third')]]]);
  function lookup(query,index=local,elsewhere=others){
    const {searchMatches,searchDisplayHits}=searchRecords([record],[],query,names,new Map(),allSearchTitles(index,elsewhere));
    assert.deepEqual(searchMatches,[record]);
    return groupSearchResults(searchMatches,index,elsewhere,searchDisplayHits);
  }
  const original=lookup(name);
  assert.deepEqual(original.displayMatches,[record]);
  assert.equal(original.otherMatches.size,0);
  const aliases=lookup('海港实测');
  assert.deepEqual(aliases.displayMatches,[]);
  assert.deepEqual(aliases.otherMatches.get('r').map(choice=>choice.viewId),['there','third']);
  assert.deepEqual(aliases.undisplayedMatches,[]);
  const empty=indexSearchDisplays({layers:[],nodeDisplays:[]},'empty',true,undefined,()=>name);
  assert.deepEqual(lookup(name,empty).otherMatches.get('r'),others.get('r'));
  assert.deepEqual(lookup(name,empty,new Map()).undisplayedMatches,[record]);
});

test('a title available here keeps its own destinations, even with an identical title elsewhere',()=>{
  const record={id:'r',typeId:'record',fields:{}};
  const style={stages:{overview:{},detail:{},selected:{label:{text:'灯塔',fields:[]}}}};
  const local=indexSearchDisplays({layers:[{id:'l'}],
    nodeDisplays:['a','b'].map(id=>({id,entityId:'r',layerId:'l'}))},'home',true,
    new Map([[nodeDisplayRenderId('home','b'),style]]),()=>'港口');
  const remote=new Map([['r',[{viewId:'other',id:nodeDisplayRenderId('other','a'),titles:['灯塔']}]]]);
  const result=searchRecords([record],[],'灯塔',new Map([['r','港口']]),new Map(),allSearchTitles(local,remote));
  const {displayMatches,otherMatches}=groupSearchResults(result.searchMatches,local,remote,result.searchDisplayHits);
  assert.deepEqual(displayMatches,[record]);assert.equal(otherMatches.size,0);
  const here=result.searchDisplayHits.get('r');
  assert.equal(here.has(nodeDisplayRenderId('home','a')),false);
  assert.equal(here.get(nodeDisplayRenderId('home','b')),'灯塔');
});
