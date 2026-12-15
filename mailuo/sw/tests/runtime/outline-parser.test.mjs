import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundle=await build({entryPoints:[new URL('../../apps/web-react/src/outline-parser.ts',import.meta.url).pathname.replace(/^\/(\w:)/,'$1')],
  bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {parseOutline}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('pasted lists preserve order, duplicate names, spaces, blank lines and line endings',()=>{
  assert.deepEqual(parseOutline('- 旅行\r\n  * 出发前\r\n    1. 装备\r\n\r\n  2) 票务\r\n3、旅行'),{items:[
    {name:'旅行',depth:0},{name:'出发前',depth:1},{name:'装备',depth:2},{name:'票务',depth:1},{name:'旅行',depth:0},
  ]});
  assert.deepEqual(parseOutline('  根\n      子\n          孙\n  根二').items,[
    {name:'根',depth:0},{name:'子',depth:1},{name:'孙',depth:2},{name:'根二',depth:0},
  ]);
  assert.deepEqual(parseOutline('root\n\tchild\n\t\tgrandchild\nroot 2').items.map(item=>item.depth),[0,1,2,0]);
});

test('a name that merely begins with a number or hyphen stays intact',()=>{
  assert.deepEqual(parseOutline('-10°C\n1.2 版本\n(1) 清单\n1、事项\n2.下一项\n3)最后一项').items.map(item=>item.name),
    ['-10°C','1.2 版本','清单','事项','下一项','最后一项']);
  assert.deepEqual(parseOutline('\n  \n\t'),{items:[]});
});

test('ambiguous or skipped indentation and empty markers report the original line',()=>{
  for(const [text,error] of [
    ['根\n  子\n\n      越级','第 4 行：缩进不能跳级。'],
    ['根\n\t\t越级','第 2 行：缩进不能跳级。'],
    ['根\n  子\n   含混','第 3 行：空格缩进应为 2 的倍数。'],
    ['根\n  子\n\t混用','第 3 行：缩进不能混用 Tab 和空格。'],
    ['根\n \t混用','第 2 行：缩进不能混用 Tab 和空格。'],
    ['  根\n另一个根','第 2 行：缩进不能少于首行。'],
    ['根\n\u00a0子','第 2 行：请只用 Tab 或普通空格缩进。'],
    ['根\n  -   ','第 2 行：请填写主题名称。'],
  ])assert.deepEqual(parseOutline(text),{items:[],error});
});
