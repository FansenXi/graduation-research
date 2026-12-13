#!/usr/bin/env node
import {readFile,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createWorkspaceHistoryApi,diagnoseCheckpointCitationResources,planWorkspaceSelectionCopy,workspaceCommandContractVersion,workspaceCommandRegistry,workspaceV2CommandRegistry,workspaceV3CommandRegistry} from '../dist/workspace-commands/src/index.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {citationOperationRegistry} from '../dist/citation-engine/src/index.js';
import {decodeWorkspaceV2,decodeWorkspaceV3,importWorkspaceJson,parseExactJson} from '../dist/package-io/src/index.js';
import {prepareAnyWorkspaceBatch} from './workspace-batch.mjs';
import {prepareAuthoredStyles} from '../dist/presentation-engine/src/index.js';
import {publishNewFile} from './publish-new-file.mjs';
import {StaleWorkspaceError} from './workspace-store.mjs';
import {createNodeWorkspaceHistoryStore,resolveHistoryExportDestination} from './workspace-history-node-store.mjs';

const usage=`Usage:
  node tools/workspace-edit.mjs operations list --json
  node tools/workspace-edit.mjs operations describe TYPE --json
  node tools/workspace-edit.mjs operations list --json --version 2
  node tools/workspace-edit.mjs operations describe TYPE --json --version 2
  node tools/workspace-edit.mjs operations list --json --version 3
  node tools/workspace-edit.mjs style explain --workspace BASE.json --view VIEW_ID --display DISPLAY_ID [--branch BRANCH_ID] --json
  node tools/workspace-edit.mjs style explain --workspace BASE.json --view VIEW_ID --node NODE_DISPLAY_ID [--stage overview|detail|selected] --json
  node tools/workspace-edit.mjs preview --workspace BASE.json --operations EDITS.json
  node tools/workspace-edit.mjs apply --workspace BASE.json --operations EDITS.json --output NEW.json
  node tools/workspace-edit.mjs store init --store NEW_DIRECTORY --workspace BASE.json
  node tools/workspace-edit.mjs store show --store DIRECTORY
  node tools/workspace-edit.mjs store preview --store DIRECTORY --expect-revision N --operations EDITS.json
  node tools/workspace-edit.mjs store apply --store DIRECTORY --expect-revision N --request-id ID --operations EDITS.json
  node tools/workspace-edit.mjs store undo|redo --store DIRECTORY --expect-revision N --request-id ID
  node tools/workspace-edit.mjs store copy-preview --store DIRECTORY --expect-revision N --spec COPY.json
  node tools/workspace-edit.mjs store copy --store DIRECTORY --expect-revision N --request-id ID --plan PLAN.json
  node tools/workspace-edit.mjs store export --store DIRECTORY --output NEW.json
  node tools/workspace-edit.mjs store checkpoint --store DIRECTORY --expect-revision N --request-id ID --name NAME
  node tools/workspace-edit.mjs store preview-restore --store DIRECTORY --expect-revision N (--name NAME | --checkpoint-id ID)
  node tools/workspace-edit.mjs store restore --store DIRECTORY --expect-revision N --request-id ID (--name NAME | --checkpoint-id ID)

Build first with npm run build:core. The input is a mailuo-workspace JSON file;
the operations input is a nonempty array. Use "-" in place of one input file to read stdin.
Inspect a command with operations describe before preparing an edit. Authored styles are edited
through view.style.set and view.style.clear (scope view|layer|rule|display|branch|node-display),
and style explain reports the effective value and inheritance source for one display, branch or node.
Preview writes no files. Apply creates a new output file and never replaces an existing file.
Reconnect apply returns a serializable history; submit relation.branch.restore to undo or redo it.
In a store, editors must specify the observed revision. Reuse the same request ID and
complete request to retry. A copy confirmation must reuse its original preview plan.
Standalone apply exports workspace JSON without persistent history or project attachments;
use a store for continued undo/redo. Older workspace-store generation directories are not imported.
`;

function namedOptions(args,keys){
  const allowed=new Set(keys.map(key=>'--'+key));
  const options={};
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1];
    if(!allowed.has(key)||value===undefined||Object.hasOwn(options,key))throw Error(`invalid option ${key}`);
    options[key]=value;
  }
  for(const key of allowed)if(!options[key])throw Error(`missing ${key}`);
  return options;
}

function checkpointOptions(args,withRequest){
  const required=withRequest?['store','expect-revision','request-id']:['store','expect-revision'];
  const allowed=new Set([...required,'name','checkpoint-id'].map(key=>'--'+key)),values={};
  for(let i=0;i<args.length;i+=2){
    const key=args[i],value=args[i+1];
    if(!allowed.has(key)||value===undefined||Object.hasOwn(values,key))throw Error(`invalid option ${key}`);
    values[key]=value;
  }
  for(const key of required)if(!Object.hasOwn(values,'--'+key))throw Error(`missing --${key}`);
  if(Object.hasOwn(values,'--name')===Object.hasOwn(values,'--checkpoint-id'))throw Error('choose exactly one checkpoint name or ID');
  return values;
}

function argsOf(args){
  if(args.length===1&&(args[0]==='--help'||args[0]==='-h'))return {help:true};
  const [mode,...options]=args;
  if(mode==='style'){
    const [action,...rest]=options;
    if(action!=='explain')throw Error('choose style explain');
    const parameters=rest.filter(token=>token!=='--json');
    const values={};
    for(let i=0;i<parameters.length;i+=2){
      const key=parameters[i],value=parameters[i+1];
      if(!['--workspace','--view','--display','--branch','--node','--stage'].includes(key))throw Error(`invalid option ${key}`);
      if(!value||value.startsWith('--')||Object.hasOwn(values,key))throw Error(`invalid option ${key}`);
      values[key]=value;
    }
    if(!values['--workspace']||!values['--view'])throw Error('style explain requires --workspace and --view');
    const edge=values['--display']!==undefined,node=values['--node']!==undefined;
    if(edge===node)throw Error('style explain requires exactly one of --display or --node');
    if(edge&&values['--stage']!==undefined)throw Error('--stage applies to --node only');
    if(node&&values['--branch']!==undefined)throw Error('--branch applies to --display only');
    return {mode,action,values};
  }
  if(mode==='operations'){
    const version=options.at(-2)==='--version'?options.at(-1):undefined;
    if(version!==undefined&&!['2','3'].includes(version))throw Error('unsupported command version');
    const plain=version?options.slice(0,-2):options;
    const [action,type,flag]=plain;
    if(action==='list'&&type==='--json'&&plain.length===2)return {mode,action,version};
    if(action==='describe'&&type&&!type.startsWith('--')&&flag==='--json'&&plain.length===3)return {mode,action,type,version};
    throw Error('choose operations list --json or operations describe TYPE --json, optionally with --version 2 or 3');
  }
  if(mode==='store'){
    const [action,...parameters]=options;
    switch(action){
      case 'init':return {mode,action,values:namedOptions(parameters,['store','workspace'])};
      case 'show':return {mode,action,values:namedOptions(parameters,['store'])};
      case 'export':return {mode,action,values:namedOptions(parameters,['store','output'])};
      case 'preview':return {mode,action,values:namedOptions(parameters,['store','expect-revision','operations'])};
      case 'apply':return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id','operations'])};
      case 'undo':
      case 'redo':return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id'])};
      case 'copy-preview':return {mode,action,values:namedOptions(parameters,['store','expect-revision','spec'])};
      case 'copy':return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id','plan'])};
      case 'preview-restore':return {mode,action,values:checkpointOptions(parameters,false)};
      case 'checkpoint':
        return {mode,action,values:namedOptions(parameters,['store','expect-revision','request-id','name'])};
      case 'restore':return {mode,action,values:checkpointOptions(parameters,true)};
      default:throw Error('choose store init, show, preview, apply, undo, redo, copy-preview, copy, export, checkpoint, preview-restore or restore');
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
  if(exact||(workspace&&(['0.5.2','0.5.3'].includes(value?.formatVersion)||value?.exchange?.format==='mailuo-exchange'))){
    let exact;try{exact=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw Error(`invalid UTF-8 in ${path==='-'?'stdin':path}`);}
    if(workspace&&value?.formatVersion==='0.5.2')return (await decodeWorkspaceV2(exact)).raw;
    if(workspace&&value?.formatVersion==='0.5.3')return (await decodeWorkspaceV3(exact)).raw;
    return parseExactJson(exact,path==='-'?'stdin':path);
  }
  return value;
}

function describeOperations(args){
  const registry=args.version==='3'?{...workspaceV3CommandRegistry,...citationOperationRegistry}:
    args.version==='2'?{...workspaceV2CommandRegistry,...citationOperationRegistry}:workspaceCommandRegistry;
  if(args.action==='list')return {version:workspaceCommandContractVersion,operations:Object.values(registry)};
  if(!Object.hasOwn(registry,args.type))throw Error(`unknown operation ${args.type}`);
  return {version:workspaceCommandContractVersion,operation:registry[args.type]};
}

async function explainStyle(values){
  const base=await readJson(values['--workspace'],{workspace:true});
  const {editor,views}=base?.formatVersion==='0.5.3'?await decodeWorkspaceV3(JSON.stringify(base)):
    base?.formatVersion==='0.5.2'?await decodeWorkspaceV2(JSON.stringify(base)):
    importWorkspaceJson(JSON.stringify(base),'local.workspace');
  const view=views.find(item=>item.id===values['--view']);
  if(!view)throw Error(`view ${values['--view']} not found`);
  const prepared=prepareAuthoredStyles(view,editor.snapshot,{schema:editor.schema.toJSON()});
  if(prepared.status!=='ready')return {status:prepared.status,...(prepared.status==='occupied'?{value:prepared.value}:{})};
  if(values['--node']!==undefined){
    const stage=values['--stage']??'overview';
    const resolution=prepared.resolveNode({nodeDisplayId:values['--node'],stage});
    return {status:resolution.status,edge:false,viewId:view.id,nodeDisplayId:values['--node'],stage,resolution,
      issues:prepared.issues,invalidatedTargets:prepared.invalidatedTargets};
  }
  const resolution=prepared.resolveEdge({displayId:values['--display'],...(values['--branch']!==undefined?{branchId:values['--branch']}:{})});
  return {status:resolution.status,edge:true,viewId:view.id,displayId:values['--display'],
    ...(values['--branch']!==undefined?{branchId:values['--branch']}:{}),resolution,
    issues:prepared.issues,invalidatedTargets:prepared.invalidatedTargets};
}

async function updateStore({action,values}){
  const directory=action==='init'?values['--store']:await realpath(values['--store']);
  const store=createNodeWorkspaceHistoryStore(directory),api=createWorkspaceHistoryApi(store);
  if(action==='init'){
    const workspace=await readJson(values['--workspace'],{workspace:true});
    if(workspace?.formatVersion!=='0.5.3')throw Error('history store requires a current 0.5.3 workspace');
    const session=await api.startWorkspaceSession(workspace.id,workspace);
    return {workspaceId:session.workspaceId,revision:session.revision};
  }
  let {record,inspection}=await store.inspect();
  if(action==='show'){
    const saved=JSON.parse(record.serialized).state;
    return {revision:inspection.revision,workspaceId:record.workspaceId,workspace:inspection.workspace,past:saved.past,future:saved.future,
      receipts:saved.receipts,checkpoints:record.checkpoints.map(({id,name,revision,digest})=>({id,name,revision,digest}))};
  }
  if(action==='export'){
    const destination=await resolveHistoryExportDestination(directory,values['--output']);
    const warning=await publishNewFile(destination,JSON.stringify(inspection.workspace,null,2)+'\n');
    return {revision:inspection.revision,output:destination,historyPersistedInOutput:false,
      projectAttachmentsIncluded:false,...(warning?{warning}:{})};
  }
  let session;
  for(;;){
    session=await api.loadWorkspaceSession(record.workspaceId);
    const current=await store.inspect();
    if(current.record.sequence===record.sequence)break;
    ({record,inspection}=current);
  }
  const revision=values['--expect-revision'];
  if(!/^(0|[1-9][0-9]*)$/.test(revision))throw Error('invalid expected revision');
  const expectedRevision=Number(revision);
  if(!Number.isSafeInteger(expectedRevision))throw Error('invalid expected revision');
  const target={expectedRevision,requestId:values['--request-id']};
  const name=values['--name'];
  if(action==='checkpoint')return store.checkpoint({...target,name});
  if(target.requestId&&record.metadataReceipts.some(item=>item.requestId===target.requestId))
    throw Error('history request ID was reused with different content');
  if(action==='copy-preview'){
    if(session.revision!==expectedRevision)throw Error(`history preview is stale: expected revision ${expectedRevision}, actual ${session.revision}`);
    const spec=await readJson(values['--spec'],{exact:true});
    const plan=await planWorkspaceSelectionCopy(session.workspace,spec,kind=>`${kind}:${randomUUID()}`);
    if(plan.canCommit)await api.prepareHistoryAction(session,{workspaceId:session.workspaceId,expectedRevision,requestId:randomUUID(),action:{kind:'copy-selection',plan}});
    return {revision:session.revision,plan};
  }
  let historyAction,typeRemovalPreview;
  if(action==='preview-restore'||action==='restore'){
    const selected=Object.hasOwn(values,'--checkpoint-id')?record.checkpoints.filter(item=>item.id===values['--checkpoint-id']):
      record.checkpoints.filter(item=>item.name===name);
    if(selected.length!==1)throw Error(selected.length?'checkpoint name is ambiguous; use --checkpoint-id':'checkpoint not found');
    if(action==='preview-restore'){
      if(session.revision!==expectedRevision)throw Error(`history preview is stale: expected revision ${expectedRevision}, actual ${session.revision}`);
      if(isDeepStrictEqual(session.workspace,selected[0].workspace))return {revision:session.revision,changes:[],noChange:true,resourceDiagnostics:diagnoseCheckpointCitationResources(selected[0].workspace)};
    }
    historyAction={kind:'restore-checkpoint',checkpointId:selected[0].id,checkpointDigest:selected[0].digest};
  }else if(action==='undo'||action==='redo')historyAction={kind:action};
  else if(action==='copy'){
    const supplied=await readJson(values['--plan'],{exact:true});historyAction={kind:'copy-selection',plan:supplied?.plan??supplied};
  }else{
    const operations=await readJson(values['--operations'],{exact:true});historyAction={kind:'edit',operations};
    if(action==='preview'){
      if(session.revision!==expectedRevision)throw Error(`history preview is stale: expected revision ${expectedRevision}, actual ${session.revision}`);
      const prepared=await prepareAnyWorkspaceBatch(session.workspace,operations,{preview:true});
      typeRemovalPreview=prepared.typeRemovalPreview;
      if(prepared.blocked)return {revision:session.revision,changes:prepared.changes,blocked:true,
        ...(prepared.movePreviews?{movePreviews:prepared.movePreviews}:{}),...(prepared.typeRemovalPreview?{typeRemovalPreview:prepared.typeRemovalPreview}:{}),...(prepared.deletionPreviews?{deletionPreviews:prepared.deletionPreviews}:{}),
        ...(prepared.relationDeletionPreviews?{relationDeletionPreviews:prepared.relationDeletionPreviews}:{}),...(prepared.reconnectPreviews?{reconnectPreviews:prepared.reconnectPreviews}:{})};
      if(isDeepStrictEqual(prepared.workspace,session.workspace))return {revision:session.revision,changes:prepared.changes,noChange:true};
    }
  }
  const request={workspaceId:session.workspaceId,expectedRevision,requestId:target.requestId??randomUUID(),action:historyAction};
  if(expectedRevision!==session.revision&&!inspection.receipts.some(item=>item.requestId===request.requestId))
    throw Error(`history preview is stale: expected revision ${expectedRevision}, actual ${session.revision}`);
  let prepared;
  try{prepared=await api.prepareHistoryAction(session,request)}catch(error){
    if(!['apply','restore'].includes(action)||!(error instanceof Error)||error.message!=='history action made no change')throw error;
    const current=await store.inspect();
    if(current.record.sequence!==record.sequence)return updateStore({action,values});
    return {revision:session.revision,noChange:true,changes:[],...(action==='restore'?{resourceDiagnostics:diagnoseCheckpointCitationResources(session.workspace)}:{})};
  }
  if(action==='preview'||action==='preview-restore')return {revision:session.revision,changes:prepared.changes,...(typeRemovalPreview?{typeRemovalPreview}:{})};
  const result=await api.commitHistoryAction(session,prepared);
  return {revision:result.session.revision,committedRevision:result.receipt.committedRevision,replayed:result.receipt.replayed,changes:prepared.changes};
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
    if(args.mode==='style'){
      process.stdout.write(JSON.stringify({ok:true,...await explainStyle(args.values)})+'\n');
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
    const operations=await readJson(args.operations,{exact:['0.5.2','0.5.3'].includes(base?.formatVersion)});
    const prepared=await prepareAnyWorkspaceBatch(base,operations,{preview:args.mode==='preview'});
    let outputWorkspace=prepared.workspace;
    if(base?.formatVersion==='0.5.3'&&!prepared.blocked){
      const api=createWorkspaceHistoryApi(),session=await api.startWorkspaceSession(base.id,base);
      const request={workspaceId:session.workspaceId,expectedRevision:session.revision,requestId:randomUUID(),action:{kind:'edit',operations}};
      try{
        const plan=await api.prepareHistoryAction(session,request);
        if(args.mode==='apply'){
          const result=await api.commitHistoryAction(session,plan);
          if(!isDeepStrictEqual(result.session.workspace,prepared.workspace))throw Error('history result differs from prepared workspace');
          outputWorkspace=result.session.workspace;
        }
      }catch(error){
        if(!(error instanceof Error)||error.message!=='history action made no change'||!isDeepStrictEqual(base,prepared.workspace))throw error;
      }
    }
    const warning=args.mode==='apply'?await publishNewFile(args.output,JSON.stringify(outputWorkspace,null,2)+'\n'):undefined;
    process.stdout.write(JSON.stringify({ok:true,...(args.mode==='apply'?{output:resolve(args.output)}:{}),...(warning?{warning}:{}),
      ...(args.mode==='apply'&&base?.formatVersion==='0.5.3'?{historyPersistedInOutput:false,projectAttachmentsIncluded:false}:{}),
      changes:prepared.changes,...(prepared.movePreviews?{movePreviews:prepared.movePreviews}:{}),
      ...(prepared.structuralPreviews?{structuralPreviews:prepared.structuralPreviews}:{}),
      ...(prepared.typeRemovalPreview?{typeRemovalPreview:prepared.typeRemovalPreview}:{}),...(prepared.deletionPreviews?{deletionPreviews:prepared.deletionPreviews}:{}),
      ...(prepared.relationDeletionPreviews?{relationDeletionPreviews:prepared.relationDeletionPreviews}:{}),
      ...(prepared.reconnectPreviews?{reconnectPreviews:prepared.reconnectPreviews}:{}),
      ...(args.mode==='apply'&&['mailuo-relation-layer-deletion-history','mailuo-relation-reconnect-history'].includes(prepared.history?.format)?{history:prepared.history}:{}),
      ...(prepared.blocked?{blocked:true}:{})})+'\n');
  }catch(error){
    const stale=error instanceof StaleWorkspaceError;
    console.error(JSON.stringify({ok:false,error:error instanceof Error?error.message:String(error),
      ...(stale?{expectedRevision:error.expected,actualRevision:error.actual}:{})}));
    process.exitCode=1;
  }
}

await main();
