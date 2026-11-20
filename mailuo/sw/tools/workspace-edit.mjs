#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {workspaceCommandContractVersion,workspaceCommandRegistry} from '../dist/workspace-commands/src/index.js';
import {citationOperationRegistry} from '../dist/citation-engine/src/index.js';
import {decodeWorkspaceV2,parseExactJson} from '../dist/package-io/src/index.js';
import {prepareAnyWorkspaceBatch} from './workspace-batch.mjs';
import {publishNewFile} from './publish-new-file.mjs';
import {commitWorkspaceStore,createWorkspaceCheckpoint,createWorkspaceStore,previewWorkspaceRestore,previewWorkspaceStore,readWorkspaceStore,restoreWorkspaceCheckpoint,StaleWorkspaceError} from './workspace-store.mjs';

const usage=`Usage:
  node tools/workspace-edit.mjs operations list --json
  node tools/workspace-edit.mjs operations describe TYPE --json
  node tools/workspace-edit.mjs operations list --json --version 2
  node tools/workspace-edit.mjs operations describe TYPE --json --version 2
  node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
  node tools/workspace-edit.mjs apply --workspace BASE.json --operations EDITS.json --output NEW.json
  node tools/workspace-edit.mjs store init --store NEW_DIRECTORY --workspace BASE.json
  node tools/workspace-edit.mjs store show --store DIRECTORY
  node tools/workspace-edit.mjs store preview --store DIRECTORY --expect-revision N --operations EDITS.json
  node tools/workspace-edit.mjs store apply --store DIRECTORY --expect-revision N --request-id ID --operations EDITS.json
  node tools/workspace-edit.mjs store checkpoint --store DIRECTORY --expect-revision N --request-id ID --name NAME
  node tools/workspace-edit.mjs store preview-restore --store DIRECTORY --expect-revision N --name NAME
  node tools/workspace-edit.mjs store restore --store DIRECTORY --expect-revision N --request-id ID --name NAME

Build first with npm run build:core. The input is a mailuo-workspace JSON file;
the operations input is a nonempty array. Use "-" in place of one input file to read stdin.
Inspect a command with operations describe before preparing an edit.
Preview writes no files. Apply creates a new output file and never replaces an existing file.
In a store, editors must specify the observed revision. Reuse the same request ID and
operation input to retry a submission against that revision.
`;

function namedOptions(args,keys){
  const allowed=new Set(keys.map(key=>'--'+key));
  const options={};
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1];
    if(!allowed.has(key)||!value||value.startsWith('--')||Object.hasOwn(options,key))throw Error(`invalid option ${key}`);
    options[key]=value;
  }
  for(const key of allowed)if(!options[key])throw Error(`missing ${key}`);
  return options;
}

function argsOf(args){
  if(args.length===1&&(args[0]==='--help'||args[0]==='-h'))return {help:true};
  const [mode,...options]=args;
  if(mode==='operations'){
    const v2=options.at(-2)==='--version'&&options.at(-1)==='2';
    const plain=v2?options.slice(0,-2):options;
    const [action,type,flag]=plain;
    if(action==='list'&&type==='--json'&&plain.length===2)return {mode,action,v2};
    if(action==='describe'&&type&&!type.startsWith('--')&&flag==='--json'&&plain.length===3)return {mode,action,type,v2};
    throw Error('choose operations list --json or operations describe TYPE --json, optionally with --version 2');
  }
  if(mode==='store'){
    const [action,...parameters]=options;
    switch(action){
      case 'init':return {mode,action,values:namedOptions(parameters,['store','workspace'])};
      case 'show':return {mode,action,values:namedOptions(parameters,['store'])};
      case 'preview':return {mode,action,values:namedOptions(parameters,['store','expect-revision','operations'])};
      case 'apply':return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id','operations'])};
      case 'preview-restore':return {mode,action,values:namedOptions(parameters,['store','expect-revision','name'])};
      case 'checkpoint':
      case 'restore':return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id','name'])};
      default:throw Error('choose store init, show, preview, apply, checkpoint, preview-restore or restore');
    }
  }
  if(mode!=='preview'&&mode!=='apply')throw Error('choose operations, preview, apply or store');
  const values=namedOptions(options,['workspace','operations',...(mode==='apply'?['output']:[])]);
  if(values['--workspace']==='-'&&values['--operations']==='-')throw Error('only one input can use stdin');
  return {mode,workspace:values['--workspace'],operations:values['--operations'],output:values['--output']};
}

async function readJson(path,{workspace=false,exact=false}={}){
  let bytes;
  if(path==='-'){
    const chunks=[];
    for await(const chunk of process.stdin)chunks.push(chunk);
    bytes=Buffer.concat(chunks);
  }else{
    bytes=await readFile(path);
  }
  const data=bytes.toString('utf8');
  let value;try{value=JSON.parse(data);}catch(error){throw Error(`invalid JSON in ${path==='-'?'stdin':path}: ${error.message}`);}
  if(exact||(workspace&&(value?.formatVersion==='0.5.2'||value?.exchange?.format==='mailuo-exchange'))){
    let exact;try{exact=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error(`invalid UTF-8 in ${path==='-'?'stdin':path}`);}
    if(workspace&&value?.formatVersion==='0.5.2')return (await decodeWorkspaceV2(exact)).raw;
    return parseExactJson(exact,path==='-'?'stdin':path);
  }
  return value;
}

function describeOperations(args){
  const registry=args.v2?{...workspaceCommandRegistry,...citationOperationRegistry}:workspaceCommandRegistry;
  if(args.action==='list')return {version:workspaceCommandContractVersion,operations:Object.values(registry)};
  if(!Object.hasOwn(registry,args.type))throw Error(`unknown operation ${args.type}`);
  return {version:workspaceCommandContractVersion,operation:registry[args.type]};
}

async function updateStore({action,values}){
  const directory=values['--store'];
  if(action==='init')return createWorkspaceStore(directory,await readJson(values['--workspace'],{workspace:true}));
  if(action==='show')return readWorkspaceStore(directory);
  const revision=values['--expect-revision'];
  if(!/^(0|[1-9][0-9]*)$/.test(revision))throw Error('invalid expected revision');
  const target={expectedRevision:Number(revision),requestId:values['--request-id']};
  const name=values['--name'];
  if(action==='checkpoint')return createWorkspaceCheckpoint(directory,{...target,name});
  if(action==='preview-restore')return previewWorkspaceRestore(directory,{...target,name});
  if(action==='restore')return restoreWorkspaceCheckpoint(directory,{...target,name});
  const {workspace}=await readWorkspaceStore(directory);
  const request={...target,operations:await readJson(values['--operations'],{exact:workspace.formatVersion==='0.5.2'})};
  if(action==='preview')return previewWorkspaceStore(directory,request);
  return commitWorkspaceStore(directory,request);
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
    if(args.mode==='store'){
      process.stdout.write(JSON.stringify({ok:true,...await updateStore(args)})+'\n');
      return;
    }
    if(args.mode==='apply'&&args.workspace!=='-'){
      const normalize=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path);
      if(normalize(args.workspace)===normalize(args.output))throw Error('output must differ from workspace input');
    }
    const base=await readJson(args.workspace,{workspace:true});
    const operations=await readJson(args.operations,{exact:base?.formatVersion==='0.5.2'});
    const prepared=await prepareAnyWorkspaceBatch(base,operations);
    const warning=args.mode==='apply'?await publishNewFile(args.output,JSON.stringify(prepared.workspace,null,2)+'\n'):undefined;
    process.stdout.write(JSON.stringify({ok:true,...(args.mode==='apply'?{output:resolve(args.output)}:{}),...(warning?{warning}:{}),changes:prepared.changes})+'\n');
  }catch(error){
    const stale=error instanceof StaleWorkspaceError;
    console.error(JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error),
      ...(stale?{expectedRevision:error.expected,actualRevision:error.actual}:{})}));
    process.exitCode=1;
  }
}

await main();
