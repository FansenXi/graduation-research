#!/usr/bin/env node
import {lstat,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {basename,resolve} from 'node:path';
import {parseExactJson} from '../dist/package-io/src/index.js';
import {createEmptyProject,convertWorkspaceToCurrentProject,decodeProject,encodeProject,migrateProjectToCurrent,replaceProjectWorkspace,validateProjectForWrite,openProjectSession,ProjectSourceChangedError,ProjectWriteError} from '../dist/project-files/src/index.js';
import {prepareAnyWorkspaceBatch} from './workspace-batch.mjs';
import {publishNewFile} from './publish-new-file.mjs';
import {projectFileTarget} from './project-file-io.mjs';

const usage=`Usage:
  node tools/project-file.mjs create --name NAME --output NEW.mlproj
  node tools/project-file.mjs import --input OLD_JSON_OR_ZIP --name NAME --output NEW.mlproj
  node tools/project-file.mjs migrate-project --input OLD.mlproj --output NEW.mlproj
  node tools/project-file.mjs inspect --input FILE.mlproj
  node tools/project-file.mjs preview --input FILE.mlproj --operations EDITS.json
  node tools/project-file.mjs apply --input FILE.mlproj --operations EDITS.json --output NEW.mlproj
  node tools/project-file.mjs save --input FILE.mlproj --operations EDITS.json --expect-sha256 OPENED_SHA256
  node tools/project-file.mjs restore-original --input FILE.mlproj --resource PATH --output NEW_FILE

Build core first. Create and import produce current V3 workspaces. Migrate older projects to a new copy before editing.
Output paths must be new. Directory and V0.4 imports are not supported.
Save retains an original backup and uses optimistic checks, not an atomic compare-and-swap.
Named snapshot resources require the browser's full session validator before a project can be written.
`;
function argsOf(args){
  if(args.length===1&&['--help','-h'].includes(args[0]))return {help:true};
  const [mode,...tokens]=args;
  const keys=mode==='create'?['name','output']:mode==='import'?['input','name','output']:mode==='migrate-project'?['input','output']:mode==='inspect'?['input']:
    mode==='preview'?['input','operations']:mode==='apply'?['input','operations','output']:
    mode==='save'?['input','operations','expect-sha256']:
    mode==='restore-original'?['input','resource','output']:null;
  if(!keys)throw Error('choose create, import, migrate-project, inspect, preview, apply, save or restore-original');
  const values={};
  for(let i=0;i<tokens.length;i+=2){
    const key=tokens[i],value=tokens[i+1];
    if(!key?.startsWith('--')||!keys.includes(key.slice(2))||!value||value.startsWith('--')||Object.hasOwn(values,key))throw Error(`invalid option ${key}`);
    values[key]=value;
  }
  for(const key of keys)if(!values['--'+key])throw Error(`missing --${key}`);
  return {mode,values};
}
async function readRegular(path){
  const stat=await lstat(path);
  if(stat.isDirectory())throw Error('directory input is not supported for project conversion');
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('input must be a regular file');
  return new Uint8Array(await readFile(path));
}
async function readOperations(path){
  const bytes=await readRegular(path);let text;
  try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error('invalid UTF-8 in operations');}
  return parseExactJson(text,'operations');
}
async function publish(path,bytes){
  const warning=await publishNewFile(path,bytes);
  return {output:resolve(path),...(warning?{warning}:{})};
}
async function main(){
  const args=argsOf(process.argv.slice(2));if(args.help){process.stdout.write(usage);return;}
  const {mode,values}=args,input=values['--input'];
  if(mode==='create')return {ok:true,...await publish(values['--output'],await createEmptyProject(values['--name']))};
  if(mode==='import'){
    const bytes=await readRegular(input);
    const project=await convertWorkspaceToCurrentProject(bytes,{name:values['--name'],sourceName:basename(input)});
    return {ok:true,...await publish(values['--output'],project)};
  }
  if(mode==='migrate-project'){
    const bytes=await readRegular(input);
    const project=await migrateProjectToCurrent(bytes,{sourceName:basename(input)});
    return {ok:true,...await publish(values['--output'],project)};
  }
  const inputBytes=await readRegular(input),sourceSha256=createHash('sha256').update(inputBytes).digest('hex');
  const project=await decodeProject(inputBytes);
  if(mode==='inspect')return {ok:true,project:project.manifest,sourceSha256,unverifiedResources:project.unverifiedResources};
  if(mode==='restore-original'){
    const resource=project.manifest.resources.find(item=>item.path===values['--resource']&&item.kind==='original');
    if(!resource)throw Error('original resource not found');
    return {ok:true,...await publish(values['--output'],project.resources.get(resource.path))};
  }
  if((mode==='apply'||mode==='save')&&project.workspace.formatVersion!=='0.5.3')
    throw Error('old project workspace must be copied to the current version with migrate-project before editing');
  if(mode==='save'){
    const expected=values['--expect-sha256'];
    if(!/^[0-9a-f]{64}$/.test(expected))throw Error('invalid expected SHA-256');
    if(expected!==sourceSha256)throw new ProjectSourceChangedError(expected,sourceSha256);
  }
  const operations=await readOperations(values['--operations']);
  const prepared=await prepareAnyWorkspaceBatch(project.workspace,operations,{preview:mode==='preview'});
  if(mode==='preview')return {ok:true,sourceSha256,unverifiedResources:project.unverifiedResources,changes:prepared.changes,...(prepared.blocked?{blocked:true}:{}),...(prepared.movePreviews?{movePreviews:prepared.movePreviews}:{}),...(prepared.deletionPreviews?{deletionPreviews:prepared.deletionPreviews}:{}),...(prepared.relationDeletionPreviews?{relationDeletionPreviews:prepared.relationDeletionPreviews}:{}),...(prepared.reconnectPreviews?{reconnectPreviews:prepared.reconnectPreviews}:{})};
  if(prepared.blocked)throw Error('project edit is blocked by unresolved conflicts');
  const workspaceBytes=new TextEncoder().encode(JSON.stringify(prepared.workspace));
  const updated=await replaceProjectWorkspace(project,workspaceBytes),bytes=await encodeProject(updated);
  if(mode==='save'){
    const session=await openProjectSession(inputBytes,{validate:async value=>{await validateProjectForWrite(value);},source:projectFileTarget(input)});
    await session.setDraft(bytes,0);const saved=await session.save();
    return {ok:true,source:resolve(input),sourceSha256:saved.sourceVersion,capability:saved.capability,backup:saved.backup,
      ...(saved.warning?{warning:saved.warning}:{}),changes:prepared.changes,
      ...(['mailuo-relation-layer-deletion-history','mailuo-relation-reconnect-history'].includes(prepared.history?.format)?{history:prepared.history}:{})};
  }
  return {ok:true,...await publish(values['--output'],bytes),changes:prepared.changes,
    ...(['mailuo-relation-layer-deletion-history','mailuo-relation-reconnect-history'].includes(prepared.history?.format)?{history:prepared.history}:{})};
}
try{const result=await main();if(result)process.stdout.write(JSON.stringify(result)+'\n');}
catch(error){process.stderr.write(JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error),
  ...(error instanceof ProjectSourceChangedError?{expected:error.expected,actual:error.actual,...(error.backup?{backup:error.backup}:{})}:{}),
  ...(error instanceof ProjectWriteError?{outcome:error.outcome,...(error.backup?{backup:error.backup}:{})}:{})})+'\n');process.exitCode=1;}
