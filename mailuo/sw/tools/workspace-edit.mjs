#!/usr/bin/env node
import {open,link,readFile,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {prepareWorkspaceBatch,workspaceCommandContractVersion,workspaceCommandRegistry} from '../dist/workspace-commands/src/index.js';

const usage=`Usage:
  node tools/workspace-edit.mjs operations list --json
  node tools/workspace-edit.mjs operations describe TYPE --json
  node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
  node tools/workspace-edit.mjs apply --workspace BASE.json --operations EDITS.json --output NEW.json

Build first with npm run build:core. The input is a mailuo-workspace JSON file;
the operations input is a nonempty array. Use "-" in place of one input file to read stdin.
Inspect a command with operations describe before preparing an edit.
Preview writes no files. Apply creates a new output file and never replaces an existing file.
`;

function argsOf(args){
  if(args.length===1&&(args[0]==='--help'||args[0]==='-h'))return {help:true};
  const [mode,...options]=args;
  if(mode==='operations'){
    const [action,type,flag]=options;
    if(action==='list'&&type==='--json'&&options.length===2)return {mode,action};
    if(action==='describe'&&type&&!type.startsWith('--')&&flag==='--json'&&options.length===3)return {mode,action,type};
    throw Error('choose operations list --json or operations describe TYPE --json');
  }
  if(mode!=='preview'&&mode!=='apply')throw Error('choose operations, preview or apply');
  const allowed=new Set(['--workspace','--operations',...(mode==='apply'?['--output']:[])]);
  const values={};
  for(let i=0;i<options.length;i+=2){
    const key=options[i],value=options[i+1];
    if(!allowed.has(key)||!value||value.startsWith('--')||Object.hasOwn(values,key))throw Error(`invalid option ${key??''}`);
    values[key]=value;
  }
  for(const key of allowed)if(!values[key])throw Error(`missing ${key}`);
  if(values['--workspace']==='-'&&values['--operations']==='-')throw Error('only one input can use stdin');
  return {mode,workspace:values['--workspace'],operations:values['--operations'],output:values['--output']};
}

async function readJson(path){
  let data;
  if(path==='-'){
    const chunks=[];
    for await(const chunk of process.stdin)chunks.push(chunk);
    data=Buffer.concat(chunks).toString('utf8');
  }else{
    data=await readFile(path,'utf8');
  }
  try{return JSON.parse(data);}catch(error){throw Error(`invalid JSON in ${path==='-'?'stdin':path}: ${error.message}`);}
}

function describeOperations(args){
  if(args.action==='list')return {version:workspaceCommandContractVersion,operations:Object.values(workspaceCommandRegistry)};
  if(!Object.hasOwn(workspaceCommandRegistry,args.type))throw Error(`unknown operation ${args.type}`);
  return {version:workspaceCommandContractVersion,operation:workspaceCommandRegistry[args.type]};
}

/** Publish a complete file with an exclusive link. The temporary file is on the same filesystem. */
async function publishNewFile(path,contents){
  const destination=resolve(path);
  const temporary=join(dirname(destination),`.${basename(destination)}.${randomUUID()}.tmp`);
  let created=false;
  let failure;
  try{
    const handle=await open(temporary,'wx',0o600);
    created=true;
    try{await handle.writeFile(contents,'utf8');await handle.sync();}finally{await handle.close();}
    await link(temporary,destination);
  }catch(error){failure=error;}
  if(created){
    try{await unlink(temporary);}
    catch(error){
      const detail=error instanceof Error?error.message:String(error);
      if(failure)throw Error(`${String(failure)}; cannot remove temporary file ${temporary}: ${detail}`);
      return `Output was created, but its temporary file ${temporary} could not be removed: ${detail}`;
    }
  }
  if(failure)throw failure;
}

async function main(){
  let args;
  try{args=argsOf(process.argv.slice(2));}
  catch(error){console.error(JSON.stringify({ok:false,error:error.message}));console.error(usage);process.exitCode=2;return;}
  if(args.help){process.stdout.write(usage);return;}
  try{
    if(args.mode==='operations'){
      process.stdout.write(JSON.stringify(describeOperations(args))+'\n');
      return;
    }
    if(args.mode==='apply'&&args.workspace!=='-'){
      const normalize=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);
      if(normalize(args.workspace)===normalize(args.output))throw Error('output must differ from workspace input');
    }
    const [base,operations]=await Promise.all([readJson(args.workspace),readJson(args.operations)]);
    const prepared=prepareWorkspaceBatch(base,operations);
    const warning=args.mode==='apply'?await publishNewFile(args.output,JSON.stringify(prepared.workspace,null,2)+'\n'):undefined;
    process.stdout.write(JSON.stringify({ok:true,...(args.mode==='apply'?{output:resolve(args.output)}:{}),...(warning?{warning}:{}),changes:prepared.changes})+'\n');
  }catch(error){
    console.error(JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error)}));
    process.exitCode=1;
  }
}

await main();
