#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {decodeWorkspaceV2,decodeWorkspaceV3,importWorkspaceJson,parseExactJson} from '../dist/package-io/src/index.js';
import {planInstanceImport,verifyInstanceImportPlan} from '../dist/workspace-commands/src/instance-import.js';
import {prepareAnyWorkspaceBatch} from './workspace-batch.mjs';
import {publishNewFile} from './publish-new-file.mjs';

const usage=`Usage:
  node tools/instance-import.mjs plan --workspace BASE.json --input INSTANCES.json --plan PLAN.json
  node tools/instance-import.mjs apply --workspace BASE.json --input INSTANCES.json --plan PLAN.json --output NEW.json

Plan records the generated IDs and source/target checksums. Apply checks both files,
reuses that mapping and creates a new output file. The original files are never replaced.
`;
function parse(args){
  if(args.length===1&&['-h','--help'].includes(args[0]))return {help:true};
  const [mode,...items]=args;
  if(!['plan','apply'].includes(mode))throw Error('choose plan or apply');
  const needed=['workspace','input','plan',...(mode==='apply'?['output']:[])];
  const values={};
  for(let i=0;i<items.length;i+=2){
    const key=items[i],value=items[i+1];
    if(!key?.startsWith('--')||!needed.includes(key.slice(2))||!value||value.startsWith('--')||Object.hasOwn(values,key))
      throw Error(`invalid option ${key}`);
    values[key]=value;
  }
  for(const key of needed)if(!values[`--${key}`])throw Error(`missing --${key}`);
  return {mode,values};
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function json(bytes,label){
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  return parseExactJson(text,label);
}
async function loadEditor(workspace){
  if(workspace?.formatVersion==='0.5.2')return (await decodeWorkspaceV2(JSON.stringify(workspace))).editor;
  if(workspace?.formatVersion==='0.5.3')return (await decodeWorkspaceV3(JSON.stringify(workspace))).editor;
  return importWorkspaceJson(JSON.stringify(workspace),'local.workspace').editor;
}

async function main(){
  let args;
  try{args=parse(process.argv.slice(2));}
  catch(error){console.error(JSON.stringify({ok:false,error:error.message}));console.error(usage);process.exitCode=2;return;}
  if(args.help){process.stdout.write(usage);return;}
  try{
    const v=args.values;
    const [workspaceBytes,inputBytes]=await Promise.all([readFile(v['--workspace']),readFile(v['--input'])]);
    const workspace=json(workspaceBytes,'workspace'),input=json(inputBytes,'instance input');
    const editor=await loadEditor(workspace);
    if(args.mode==='plan'){
      const plan=planInstanceImport(editor,input);
      const file={format:'mailuo-instance-import-file-plan',version:1,workspaceSha256:digest(workspaceBytes),sourceSha256:digest(inputBytes),plan};
      const warning=await publishNewFile(v['--plan'],JSON.stringify(file,null,2)+'\n');
      process.stdout.write(JSON.stringify({ok:true,plan:resolve(v['--plan']),counts:plan.counts,mapping:plan.mapping,...(warning?{warning}:{})})+'\n');
      return;
    }
    const file=json(await readFile(v['--plan']),'import plan');
    if(file?.format!=='mailuo-instance-import-file-plan'||file.version!==1||
      file.workspaceSha256!==digest(workspaceBytes)||file.sourceSha256!==digest(inputBytes))
      throw Error('源文件或目标工作区已变化，请重新预览导入');
    const operations=verifyInstanceImportPlan(editor,file.plan,input);
    const prepared=await prepareAnyWorkspaceBatch(workspace,operations);
    const [workspaceNow,inputNow]=await Promise.all([readFile(v['--workspace']),readFile(v['--input'])]);
    if(digest(workspaceNow)!==file.workspaceSha256||digest(inputNow)!==file.sourceSha256)
      throw Error('源文件或目标工作区已变化，请重新预览导入');
    const warning=await publishNewFile(v['--output'],JSON.stringify(prepared.workspace,null,2)+'\n');
    process.stdout.write(JSON.stringify({ok:true,output:resolve(v['--output']),counts:file.plan.counts,mapping:file.plan.mapping,
      changes:prepared.changes,...(warning?{warning}:{})})+'\n');
  }catch(error){
    console.error(JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error)}));
    process.exitCode=1;
  }
}
await main();
