import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseExactJson,rebuildPortablePackRelations} from '../dist/package-io/src/index.js';
import {assertGenericWritePreservesSnapshot} from './snapshot-write-guard.mjs';
import {publishNewFile} from './publish-new-file.mjs';

const usage='用法：node tools/rebuild-relations.mjs 输入工作区.json 新工作区.json --seed 42';
const args=process.argv.slice(2);
try{
  const [input,output,flag,value]=args;
  if(args.length!==4||flag!=='--seed'||!/^\d+$/.test(value)||Number(value)>0xffffffff)
    throw Error(usage+'（种子为 0 到 4294967295 的整数）');
  if(![input,output].every(name=>/\.json$/i.test(name)))
    throw Error('仅支持工作区 JSON 文件。请先从项目导出工作区。');
  if(resolve(input)===resolve(output))throw Error('请选择新的输出路径，不能覆盖输入文件。');
  const original=parseExactJson(await readFile(input,'utf8'),'workspace');
  assertGenericWritePreservesSnapshot(original);
  const rebuilt=await rebuildPortablePackRelations(original,Number(value));
  const warning=await publishNewFile(output,JSON.stringify(rebuilt,null,2)+'\n');
  if(warning)console.warn(warning);
  const {seed,displayConflicts,branchConflicts}=rebuilt.mailuoRelationFusion;
  const displays=pack=>pack.views.reduce((n,v)=>n+(v.authoredDisplay?.relationDisplays?.length??0),0);
  console.log(JSON.stringify({output,seed,relationsBefore:original.relations.length,relationsAfter:rebuilt.relations.length,
    assertions:rebuilt.relations.reduce((n,r)=>n+r.mailuoSemantics.items.length,0),
    displaysBefore:displays(original),displaysAfter:displays(rebuilt),
    displayConflicts:displayConflicts.length,branchConflicts:branchConflicts.length}));
  if(displayConflicts.length||branchConflicts.length)
    console.warn('请在新工作区的 mailuoRelationFusion 中检查显示和分支冲突记录。');
}catch(error){
  console.error(error.code==='EEXIST'?'输出文件已存在，请选择新路径。':error.message);
  process.exitCode=1;
}
