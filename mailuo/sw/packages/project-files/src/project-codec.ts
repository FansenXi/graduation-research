import {decodeWorkspaceZipBytes,decodeZipBytes,encodeZipBytes} from '../../archive-engine/src/index.js';
import {decodePackArchiveV2,decodePackArchiveV3,decodeWorkspaceVersioned,importPackArchive,migrateWorkspaceV2ToV3,parseExactJson,safeExchangePath,type PortablePackV2,type PortablePackV3} from '../../package-io/src/index.js';

export interface ProjectResourceDescriptor {
  kind:string;path:string;size:number;sha256:string;required?:boolean;[key:string]:unknown;
}
export interface ProjectManifest {
  format:'mailuo-project';formatVersion:1;projectId:string;name:string;
  summary?:string;tags?:string[];defaultViewId?:string;requiredCapabilities?:string[];
  resources:ProjectResourceDescriptor[];[key:string]:unknown;
}
export interface ProjectDocument {manifest:ProjectManifest;resources:Map<string,Uint8Array>;}
export interface OpenProject extends ProjectDocument {workspace:PortablePackV2|PortablePackV3;originalBytes:Uint8Array;unverifiedResources:string[];}
export interface ProjectCodecOptions {
  /** Must validate a complete browser snapshot session, without rewriting it. */
  verifySnapshot?:(bytes:Uint8Array,descriptor:ProjectResourceDescriptor)=>Promise<void>;
}
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const own=(value:object,key:string)=>Object.hasOwn(value,key);
const copy=(bytes:Uint8Array)=>Uint8Array.from(bytes);
async function hash(bytes:Uint8Array):Promise<string>{return [...new Uint8Array(await crypto.subtle.digest('SHA-256',copy(bytes)))].map(b=>b.toString(16).padStart(2,'0')).join('');}
function text(bytes:Uint8Array,label:string):string{try{return decoder.decode(bytes);}catch{throw Error(`invalid UTF-8 in ${label}`);}}
function ensureJson(value:unknown,path:string,seen=new Set<object>()):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'&&Number.isFinite(value)&&!Object.is(value,-0))return;
  if(!value||typeof value!=='object'||seen.has(value))throw Error(`${path} is not a preservable JSON value`);
  if(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)throw Error(`${path} is not a JSON object`);
  if(Object.getOwnPropertySymbols(value).length)throw Error(`${path} contains a symbol`);
  seen.add(value);
  if(Array.isArray(value)){
    for(const key of Object.keys(value))if(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length)throw Error(`${path} has an unsupported array property`);
    for(let i=0;i<value.length;i++){if(!own(value,String(i)))throw Error(`${path}[${i}] is missing`);ensureJson(value[i],`${path}[${i}]`,seen);}
  }else for(const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))){
    if(!descriptor.enumerable||!('value' in descriptor))throw Error(`${path}.${key} is not a JSON data property`);
    ensureJson(descriptor.value,`${path}.${key}`,seen);
  }
  seen.delete(value);
}
function parseManifest(value:unknown):ProjectManifest{
  if(!object(value)||value.format!=='mailuo-project')throw Error('unsupported project manifest');
  if(value.formatVersion!==1)throw Error('unsupported project format version');
  if(typeof value.projectId!=='string'||!value.projectId.trim()||typeof value.name!=='string'||!value.name.trim())throw Error('invalid project identity or name');
  if(value.summary!==undefined&&typeof value.summary!=='string')throw Error('invalid project summary');
  if(value.tags!==undefined&&(!Array.isArray(value.tags)||value.tags.some(item=>typeof item!=='string')))throw Error('invalid project tags');
  if(value.defaultViewId!==undefined&&(typeof value.defaultViewId!=='string'||!value.defaultViewId))throw Error('invalid defaultViewId');
  if(value.requiredCapabilities!==undefined){
    if(!Array.isArray(value.requiredCapabilities)||value.requiredCapabilities.some(item=>typeof item!=='string'||!item))throw Error('invalid required capabilities');
    if(value.requiredCapabilities.length)throw Error(`unsupported required capability: ${String(value.requiredCapabilities[0])}`);
  }
  if(!Array.isArray(value.resources))throw Error('project resources must be an array');
  const paths=new Map<string,string>();let workspaces=0;
  for(const [index,entry] of value.resources.entries()){
    if(!object(entry)||typeof entry.kind!=='string'||!entry.kind||!Number.isSafeInteger(entry.size)||Number(entry.size)<0||
      typeof entry.sha256!=='string'||!/^[0-9a-f]{64}$/.test(entry.sha256)||entry.required!==undefined&&typeof entry.required!=='boolean')throw Error(`invalid project resource at ${index}`);
    const path=safeExchangePath(entry.path),folded=path.normalize('NFC').toLowerCase();
    if(folded==='manifest.json'||paths.has(folded))throw Error(`duplicate or colliding project resource: ${path}`);
    paths.set(folded,path);
    if(entry.kind==='workspace'){workspaces++;if(path!=='workspace.json')throw Error('workspace resource must be workspace.json');}
    else if(!['attachment','original','snapshot'].includes(entry.kind)&&entry.required===true)throw Error(`unsupported required resource: ${entry.kind}`);
  }
  if(workspaces!==1)throw Error('project must contain exactly one workspace');
  ensureJson(value,'manifest');return value as unknown as ProjectManifest;
}
async function checkProject(manifest:ProjectManifest,resources:Map<string,Uint8Array>,options:ProjectCodecOptions):Promise<{workspace:PortablePackV2|PortablePackV3;unverifiedResources:string[]}>{
  parseManifest(manifest);
  if(!(resources instanceof Map))throw Error('project resources must be a Map');
  const declared=new Set(manifest.resources.map(item=>item.path)),unverifiedResources:string[]=[];
  for(const path of resources.keys())if(!declared.has(path))throw Error(`undeclared project resource: ${path}`);
  let workspace:PortablePackV2|PortablePackV3|undefined;
  for(const item of manifest.resources){
    const bytes=resources.get(item.path);
    if(!(bytes instanceof Uint8Array))throw Error(`missing project resource: ${item.path}`);
    if(bytes.length!==item.size)throw Error(`project resource size mismatch: ${item.path}`);
    if(await hash(bytes)!==item.sha256)throw Error(`project resource checksum mismatch: ${item.path}`);
    if(item.kind==='workspace'){
      workspace=(await decodeWorkspaceVersioned(text(bytes,item.path))).raw;
      const marker=workspace.mailuoLocalSnapshot;
      if(object(marker)&&marker.format==='mailuo-local-snapshot-session')throw Error('named snapshot cannot be used as the current project workspace');
      if(workspace.id!==manifest.projectId)throw Error('projectId does not match workspace.id');
      if(manifest.defaultViewId!==undefined&&!workspace.views.some(view=>view.id===manifest.defaultViewId))throw Error('defaultViewId does not reference a workspace view');
    }else if(item.kind==='snapshot'){
      if(options.verifySnapshot)await options.verifySnapshot(copy(bytes),structuredClone(item));
      else if(item.required)throw Error('unsupported required resource: snapshot validator unavailable');
      else unverifiedResources.push(item.path);
    }
  }
  if(!workspace)throw Error('missing project workspace');
  return {workspace,unverifiedResources};
}
export async function previewProject(bytes:Uint8Array):Promise<{manifest:ProjectManifest;resourcesVerified:false}>{
  const entries=decodeZipBytes(bytes),file=entries.get('manifest.json');
  if(!file)throw Error('missing project manifest');
  return {manifest:parseManifest(parseExactJson(text(file,'manifest.json'),'project manifest')),resourcesVerified:false};
}
export async function decodeProject(bytes:Uint8Array,options:ProjectCodecOptions={}):Promise<OpenProject>{
  const originalBytes=copy(bytes),entries=decodeZipBytes(originalBytes),manifestBytes=entries.get('manifest.json');
  if(!manifestBytes)throw Error('missing project manifest');
  const manifest=parseManifest(parseExactJson(text(manifestBytes,'manifest.json'),'project manifest'));
  entries.delete('manifest.json');const checked=await checkProject(manifest,entries,options);
  return {manifest,resources:entries,workspace:checked.workspace,unverifiedResources:checked.unverifiedResources,originalBytes};
}
/** Validate every resource required for a new project write. */
export async function validateProjectForWrite(bytes:Uint8Array,options:ProjectCodecOptions={}):Promise<OpenProject>{
  const project=await decodeProject(bytes,options);
  if(project.unverifiedResources.length)throw Error(`snapshot validator required before project write: ${project.unverifiedResources[0]}`);
  return project;
}
export async function encodeProject(document:ProjectDocument,options:ProjectCodecOptions={}):Promise<Uint8Array>{
  if(!document||!object(document.manifest))throw Error('invalid project document');
  const manifest=structuredClone(document.manifest),resources=new Map<string,Uint8Array>();
  for(const [path,bytes] of document.resources)resources.set(path,copy(bytes));
  const checked=await checkProject(manifest,resources,options);
  if(checked.unverifiedResources.length)throw Error(`snapshot validator required before project write: ${checked.unverifiedResources[0]}`);
  const entries=new Map(resources);entries.set('manifest.json',encoder.encode(JSON.stringify(manifest)));
  const bytes=encodeZipBytes(entries);await decodeProject(bytes,options);return bytes;
}
/**
 * Resolve the original opening view against this particular history revision.
 * Explicitly deleting the opening view promotes the first remaining view. The
 * immutable input manifest still governs undo and exports of older snapshots.
 * The low-level byte replacement API continues to reject dangling defaults.
 */
export function projectOpeningView(document:OpenProject,workspace:PortablePackV2|PortablePackV3):string|undefined{
  const preferred=document.manifest.defaultViewId;
  return preferred&&workspace.views.some(view=>view.id===preferred)?preferred:workspace.views[0]?.id;
}
export function replaceEditedProjectWorkspace(document:OpenProject,workspace:PortablePackV2|PortablePackV3):Promise<ProjectDocument>{
  const manifest={...document.manifest};
  if(manifest.defaultViewId!==undefined){
    const id=projectOpeningView(document,workspace);
    if(!id)throw Error('项目至少需要保留一个视图。');
    manifest.defaultViewId=id;
  }
  return replaceProjectWorkspace({manifest,resources:document.resources},encoder.encode(JSON.stringify(workspace)));
}

/** Replace only current workspace bytes; all other descriptors and bytes survive. */
export async function replaceProjectWorkspace(document:ProjectDocument,bytes:Uint8Array):Promise<ProjectDocument>{
  const manifest=structuredClone(document.manifest),resources=new Map<string,Uint8Array>();
  for(const [path,content] of document.resources)resources.set(path,copy(content));
  parseManifest(manifest);
  const descriptor=manifest.resources.find(item=>item.kind==='workspace')!;
  const next=copy(bytes);descriptor.size=next.length;descriptor.sha256=await hash(next);resources.set(descriptor.path,next);
  await checkProject(manifest,resources,{});return {manifest,resources};
}
function json(bytes:Uint8Array,label:string):unknown{return parseExactJson(text(bytes,label),label);}
/** New projects have independent identity and no persistent nodes, edges or views. */
export async function createEmptyProject(name:string):Promise<Uint8Array>{
  if(typeof name!=='string'||!name.trim())throw Error('invalid project name');
  const id=`project:${crypto.randomUUID()}`;
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.3',id,
    schema:{recordTypes:[],relationTypes:[]},records:[],relations:[],sources:[],views:[],
    exchange:{format:'mailuo-exchange',version:1}};
  const bytes=encoder.encode(JSON.stringify(workspace));
  const resource:ProjectResourceDescriptor={kind:'workspace',path:'workspace.json',size:bytes.length,sha256:await hash(bytes)};
  return encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:id,name,resources:[resource]},resources:new Map([['workspace.json',bytes]])});
}
function legacyArchive(bytes:Uint8Array):Record<string,unknown>{
  importPackArchive(bytes);
  const files=decodeZipBytes(bytes),required=(path:string)=>{const item=files.get(path);if(!item)throw Error(`missing legacy archive resource: ${path}`);return json(item,path);};
  const manifest=required('manifest.json');if(!object(manifest)||typeof manifest.packId!=='string')throw Error('invalid legacy archive manifest');
  const pack:Record<string,unknown>={format:'mailuo-workspace',formatVersion:'0.5.1',id:manifest.packId,
    schema:required('schema.json'),records:required('records.json'),relations:required('relations.json'),sources:required('sources.json'),views:required('views.json')};
  for(const [file,key] of [['organization.json','organization'],['contexts.json','contexts'],['context-versions.json','contextVersions']] as const)
    if(files.has(file))pack[key]=required(file);
  return pack;
}
/** Explicit conversion to a new project; embeds the entire original input byte-for-byte. */
export async function convertWorkspaceToProject(input:Uint8Array,options:{name:string;sourceName:string}):Promise<Uint8Array>{
  const original=copy(input);
  if(typeof options?.name!=='string'||!options.name.trim()||typeof options.sourceName!=='string'||!options.sourceName||/[\\/\x00-\x1f]/.test(options.sourceName))throw Error('invalid project name or source name');
  let raw:Record<string,unknown>,workspaceBytes:Uint8Array;
  if(original[0]===0x50&&original[1]===0x4b){
    const entries=decodeWorkspaceZipBytes(original),manifestBytes=entries.get('manifest.json');
    if(!manifestBytes)throw Error('missing source archive manifest');
    const archiveManifest=json(manifestBytes,'archive manifest');
    if(object(archiveManifest)&&archiveManifest.format==='mailuo-archive'&&(archiveManifest.version===2||archiveManifest.version===3)){
      raw=archiveManifest.version===3?(await decodePackArchiveV3(original)).raw:(await decodePackArchiveV2(original)).raw;
      workspaceBytes=copy(entries.get('workspace.json')!);
    }else{raw=legacyArchive(original);workspaceBytes=new Uint8Array();}
  }else{
    const parsed=json(original,'source workspace');if(!object(parsed))throw Error('unsupported source workspace');
    raw=parsed;workspaceBytes=copy(original);
  }
  if(raw.format!=='mailuo-workspace')throw Error('unsupported source workspace');
  if(raw.formatVersion==='0.5.1'){
    const oldExchange=own(raw,'exchange')?{exchange:raw.exchange}:undefined;
    const upgraded={...raw,formatVersion:'0.5.2',views:raw.views??[],exchange:{format:'mailuo-exchange',version:1,...(oldExchange?{displacedRoot:oldExchange}:{})}};
    ensureJson(upgraded,'workspace');workspaceBytes=encoder.encode(JSON.stringify(upgraded));raw=upgraded;
  }else if(raw.formatVersion!=='0.5.2'&&raw.formatVersion!=='0.5.3')throw Error('unsupported source workspace version; use an explicit migration first');
  const checked=(await decodeWorkspaceVersioned(text(workspaceBytes,'source workspace'))).raw;
  const marker=checked.mailuoLocalSnapshot;
  if(object(marker)&&marker.format==='mailuo-local-snapshot-session')throw Error('import named snapshots through the browser snapshot recovery');
  const workspaceDescriptor:ProjectResourceDescriptor={kind:'workspace',path:'workspace.json',size:workspaceBytes.length,sha256:await hash(workspaceBytes)};
  const originalDescriptor:ProjectResourceDescriptor={kind:'original',path:'original/input',sourceName:options.sourceName,size:original.length,sha256:await hash(original)};
  const manifest:ProjectManifest={format:'mailuo-project',formatVersion:1,projectId:checked.id,name:options.name,resources:[workspaceDescriptor,originalDescriptor]};
  return encodeProject({manifest,resources:new Map([['workspace.json',workspaceBytes],['original/input',original]])});
}

/** Explicitly migrate an imported workspace copy to the current version, retaining its exact source. */
export async function convertWorkspaceToCurrentProject(input:Uint8Array,options:{name:string;sourceName:string}):Promise<Uint8Array>{
  if(input[0]===0x50&&input[1]===0x4b){
    const files=decodeWorkspaceZipBytes(input),manifestBytes=files.get('manifest.json');
    if(manifestBytes){
      const manifest=json(manifestBytes,'archive manifest');
      if(object(manifest)&&manifest.format==='mailuo-archive'&&manifest.version===1){
        const unknown=Object.keys(manifest).find(key=>!['format','version','packId'].includes(key));
        if(unknown)throw Error(`legacy archive manifest field cannot be safely migrated: ${unknown}`);
      }
    }
  }
  const converted=await convertWorkspaceToProject(input,options),project=await decodeProject(converted);
  if(project.workspace.formatVersion==='0.5.3')return converted;
  const migrated=await migrateWorkspaceV2ToV3(project.workspace);
  return encodeProject(await replaceProjectWorkspace(project,encoder.encode(JSON.stringify(migrated))));
}

/** Make an independent V3 project copy; the complete old project remains an immutable resource. */
export async function migrateProjectToCurrent(input:Uint8Array,options:{sourceName:string}):Promise<Uint8Array>{
  if(typeof options?.sourceName!=='string'||!options.sourceName||/[\\/\x00-\x1f]/.test(options.sourceName))throw Error('invalid project source name');
  const original=copy(input),project=await decodeProject(original);
  if(project.workspace.formatVersion==='0.5.3')return original;
  if(project.unverifiedResources.length)throw Error('snapshot validator required before project migration');
  const migrated=await migrateWorkspaceV2ToV3(project.workspace),updated=await replaceProjectWorkspace(project,encoder.encode(JSON.stringify(migrated)));
  const digest=await hash(original),base=`original/project-${digest}`,taken=new Set(updated.manifest.resources.map(item=>item.path.normalize('NFC').toLowerCase()));
  let path=`${base}.mlproj`,suffix=0;
  while(taken.has(path.normalize('NFC').toLowerCase()))path=`${base}-${++suffix}.mlproj`;
  updated.manifest.resources.push({kind:'original',path,sourceName:options.sourceName,size:original.length,sha256:digest});
  updated.resources.set(path,original);
  return encodeProject(updated);
}
