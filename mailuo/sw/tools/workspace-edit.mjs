#!/usr/bin/env node
import {open,link,readFile,unlink} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {prepareWorkspaceBatch} from '../dist/workspace-commands/src/index.js';

const usage=`Usage:
  node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
  node tools/workspace-edit.mjs apply --workspace BASE.json --operations EDITS.json --output NEW.json

Build first with npm run build:core. The input is a mailuo-workspace JSON file;
the operations file is an array of record.upsert, relation.upsert, source.upsert,
schema.publish, schema.relation.publish, schema.migrate or view.edit operations.
view.edit specifies viewId and an array of position.set, position.remove or view.setting operations.
Example: {"type":"view.edit","viewId":"default","operations":[{"type":"position.set","id":"record:1","x":12,"y":8}]}.
Only an existing view ID or the implicit default of a viewless workspace can be edited.
Preview writes no files. Apply creates a new output file and never replaces an existing file.
`;

function argsOf(args){
  if(args.length===1&&(args[0]==='--help'||args[0]==='-h'))return {help:true};
  const [mode,...options]=args;
  if(mode!=='preview'&&mode!=='apply')throw Error('choose preview or apply');
  const allowed=new Set(['--workspace','--operations',...(mode==='apply'?['--output']:[])]);
  const values={};
  for(let i=0;i<options.length;i+=2){
    const key=options[i],value=options[i+1];
    if(!allowed.has(key)||!value||value.startsWith('--')||Object.hasOwn(values,key))throw Error(`invalid option ${key??''}`);
    values[key]=value;
  }
  for(const key of allowed)if(!values[key])throw Error(`missing ${key}`);
  return {mode,workspace:values['--workspace'],operations:values['--operations'],output:values['--output']};
}

async function readJson(path){
  const data=await readFile(path,'utf8');
  try{return JSON.parse(data);}catch(error){throw Error(`invalid JSON in ${path}: ${error.message}`);}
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
    if(args.mode==='apply'){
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
