import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const entry=fileURLToPath(new URL('../../apps/web-react/src/source-comparison-model.ts',import.meta.url));
const bundle=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {makeReaderText,readerSelection,readerMatches,readerMatch,readerReveal}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('reader selections preserve original Unicode and newline spelling',()=>{
  const original='起🌙甲\r\n乙\r尾\n甲\n乙';
  const reader=makeReaderText(original);
  assert.equal(reader.text,'起🌙甲\n乙\n尾\n甲\n乙');
  assert.deepEqual(readerSelection(reader,1,3),{excerpt:'🌙',range:{start:1,end:2},start:1,end:3});
  assert.equal(readerSelection(reader,1,2),undefined);
  assert.deepEqual(readerSelection(reader,3,6),{excerpt:'甲\r\n乙',range:{start:2,end:6},start:3,end:6});
  assert.equal(readerSelection(reader,4,5),undefined,'whitespace-only selections are ignored');
});

test('search navigates each exact visible occurrence and preserves its source range',()=>{
  const original='🌙甲\r\n乙、甲\n乙、aaaa';
  const reader=makeReaderText(original);
  const version={sourceId:'s',versionId:'v',pages:[{pageId:'p',text:original}]};
  assert.deepEqual(Array.from({length:readerMatches(reader,'甲\n乙').length},(_,index)=>readerMatch(reader,readerMatches(reader,'甲\n乙'),index)).map(({excerpt,range})=>({excerpt,range})),[
    {excerpt:'甲\r\n乙',range:{start:1,end:5}},
    {excerpt:'甲\n乙',range:{start:6,end:9}},
  ]);
  assert.deepEqual(Array.from({length:readerMatches(reader,'aa').length},(_,index)=>readerMatch(reader,readerMatches(reader,'aa'),index).range),[
    {start:10,end:12},{start:11,end:13},{start:12,end:14},
  ]);
  assert.equal(readerMatches(reader,'不存在').length,0);
});

test('reveal checks the exact stored range even when the excerpt appears twice',()=>{
  const original='相同🌙文。\n相同🌙文。';
  const reader=makeReaderText(original);
  const version={sourceId:'s',versionId:'v',pages:[{pageId:'p',text:original}]};
  const locator={sourceId:'s',versionId:'v',pageId:'p',excerpt:'相同🌙文',range:{start:6,end:10}};
  assert.deepEqual(readerReveal(reader,locator,version),{excerpt:'相同🌙文',range:{start:6,end:10},start:7,end:12});
  assert.equal(readerReveal(reader,{...locator,range:{start:5,end:9}},version),undefined);
  assert.equal(readerReveal(reader,{...locator,versionId:'other'},version),undefined);
});


test('frequent matches on a million-character page use compact offsets',()=>{
  const reader=makeReaderText('甲'.repeat(1_000_000));
  const matches=readerMatches(reader,'甲');
  assert.equal(matches.length,1_000_000);
  assert.deepEqual(readerMatch(reader,matches,matches.length-1).range,{start:999_999,end:1_000_000});
  assert.ok(matches.starts.byteLength<=8_000_000);
});
