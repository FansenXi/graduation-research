#!/usr/bin/env node
// Conversion is deliberately explicit: the established formats do not all carry the same data.
import {constants as fsConstants} from 'node:fs';
import {lstat,mkdir,open,readFile,readdir,realpath,writeFile,link,unlink,rmdir} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ShardedPackReader} from '../dist/data-engine/src/index.js';
import {validateGraphFieldReferences} from '../dist/command-engine/src/index.js';
import {importPack,importPackArchive,exportPackArchive,decodeWorkspaceV2,decodeWorkspaceV3,encodePackArchiveV2,decodePackArchiveV2,
  encodePackArchiveV3,decodePackArchiveV3,migrateWorkspaceV2ToV3,safeExchangePath,decodeExchangeBytes} from '../dist/package-io/src/index.js';
import {decodeZip} from '../dist/archive-engine/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion} from '../dist/context-engine/src/index.js';
import {assertGenericWritePreservesSnapshot} from './snapshot-write-guard.mjs';
import {writeFileContents} from './write-file-contents.mjs';

const usage=`Usage:
  node tools/workspace-pack.mjs convert --input PATH --output NEW_PATH --to workspace|archive|pack [--version 1|2|3] [--id ID] [--allow-loss]
  node tools/workspace-pack.mjs restore-original --input PATH --output NEW_PATH
  node tools/workspace-pack.mjs validate-index --pack DIR
  node tools/workspace-pack.mjs rebuild-index --pack DIR --output NEW_DIR

Build first with npm run build:core. Input formats are detected from content.
Version 2 is the default and preserves original files for restore-original.
Version 1 requires --version 1; --allow-loss applies only to version 1.
Output paths must not already exist.
Index rebuilding copies the entire directory and changes only its record index.
`;
const own=(object,key)=>Object.hasOwn(object,key);
const json=(value)=>JSON.stringify(value,null,2)+'\n';
const fail=(message)=>{throw Error(message);};
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function decode(bytes,label){try{return decoder.decode(bytes);}catch{fail(`invalid UTF-8 in ${label}`);}}
// JSON.parse alone silently replaces duplicate keys and rounds some JSON numbers.
// Reject such values before they can be presented as a faithful conversion.
function parse(text,label){
  let parsed;try{parsed=JSON.parse(text);}catch(error){throw Error(`invalid JSON in ${label}: ${error.message}`);}
  let at=0;
  const whitespace=()=>{while(/\s/.test(text[at]??'')&&at<text.length)at++;};
  const string=()=>{const start=at++;while(at<text.length){if(text[at]==='\\'){at+=2;continue;}if(text[at++]==='"')break;}return JSON.parse(text.slice(start,at));};
  function numberValue(token){
    const match=/^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token);
    if(!match)return token;
    const fraction=match[3]??'',raw=(match[2]+fraction).replace(/^0+/,'');
    if(!raw)return match[1]?'negative-zero':'zero';
    const digits=raw.replace(/0+$/,''),exponent=BigInt(match[4]??'0')-BigInt(fraction.length)+BigInt(raw.length-digits.length);
    return `${match[1]}${digits}e${exponent}`;
  }
  function value(path){
    whitespace();const c=text[at];
    if(c==='{'){
      at++;whitespace();const keys=new Set();if(text[at]==='}'){at++;return;}
      while(true){whitespace();const key=string();if(keys.has(key))fail(`duplicate JSON key ${JSON.stringify(key)} in ${label} at ${path}`);keys.add(key);whitespace();at++;value(`${path}[${JSON.stringify(key)}]`);whitespace();if(text[at++]==='}')break;}
    }else if(c==='['){
      at++;whitespace();if(text[at]===']'){at++;return;}let index=0;
      while(true){value(`${path}[${index++}]`);whitespace();if(text[at++]===']')break;}
    }else if(c==='"')string();
    else{
      const start=at;while(at<text.length&&!/[\s,\]}]/.test(text[at]))at++;
      const token=text.slice(start,at);
      if(/^-?\d/.test(token)){
        const number=Number(token),roundtrip=JSON.stringify(number);
        if(!Number.isFinite(number)||numberValue(token)!==numberValue(roundtrip))fail(`JSON number cannot be preserved in ${label} at ${path}: ${token}`);
      }
    }
  }
  value('$');return parsed;
}

function parseArgs(args){
  if(args.length===1&&['--help','-h'].includes(args[0]))return {help:true};
  const [mode,...rest]=args;
  const required=mode==='convert'?['--input','--output','--to']:mode==='restore-original'?['--input','--output']:mode==='validate-index'?['--pack']:mode==='rebuild-index'?['--pack','--output']:null;
  if(!required)fail('choose convert, restore-original, validate-index or rebuild-index');
  const result={mode};
  for(let i=0;i<rest.length;i++){
    const key=rest[i];
    if(key==='--allow-loss'&&mode==='convert'&&!result.allowLoss){result.allowLoss=true;continue;}
    if(![...required,...(mode==='convert'?['--version','--id']:[])].includes(key)||own(result,key)||!rest[i+1]||rest[i+1].startsWith('--'))fail(`invalid option ${key}`);
    result[key]=rest[++i];
  }
  for(const key of required)if(!result[key])fail(`missing ${key}`);
  if(mode==='convert'&&!['workspace','archive','pack'].includes(result['--to']))fail('invalid --to; choose workspace, archive or pack');
  if(mode==='convert'&&!['1','2','3'].includes(result['--version']??'2'))fail('invalid --version; choose 1, 2 or 3');
  if(result.allowLoss&&result['--version']!=='1')fail('--allow-loss requires --version 1');
  if(result['--id']&&result['--version']==='1')fail('--id requires --version 2');
  return result;
}

// Pack paths are portable slash-separated relative paths. Reject Windows drive/ADS,
// traversal and aliases, including when the script is run on a different platform.
function safePath(path){
  if(typeof path!=='string'||!path||isAbsolute(path)||path.includes('\\')||path.includes(':')||path.includes('\0')||path.split('/').some(p=>!p||p==='.'||p==='..'))fail(`unsafe pack path: ${String(path)}`);
  return path;
}

async function snapshotDirectory(root){
  const dir=await realpath(resolve(root));
  if(!(await lstat(dir)).isDirectory())fail(`not a pack directory: ${root}`);
  const files=new Map(),dirs=[];
  async function visit(parent,prefix=''){
    for(const entry of (await readdir(parent,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      const path=safePath(prefix?`${prefix}/${entry.name}`:entry.name),full=join(parent,entry.name);
      const stat=await lstat(full);
      if(stat.isSymbolicLink())fail(`symbolic link is not allowed in pack: ${path}`);
      if(stat.isDirectory()){dirs.push(path);await visit(full,path);}
      else if(stat.isFile())files.set(path,await readFile(full));
      else fail(`unsupported pack entry: ${path}`);
    }
  }
  await visit(dir);
  return {dir,files,dirs};
}

function manifestInfo(snapshot,{missingIndex=false,allowV06=false}={}){
  const {files}=snapshot;
  const read=(path)=>{safePath(path);const content=files.get(path);if(!content)fail(`missing pack resource: ${path}`);return decode(content,path);};
  const manifest=parse(read('manifest.json'),'manifest.json');
  if(!manifest||manifest.format!=='mailuo-pack'||!(/^0\.5\./.test(String(manifest.formatVersion))||(allowV06&&manifest.formatVersion==='0.6.0'))||typeof manifest.id!=='string'||!manifest.id.trim()||typeof manifest.version!=='string'||!Array.isArray(manifest.files)||!manifest.indexes||typeof manifest.indexes!=='object'||Array.isArray(manifest.indexes)||!Array.isArray(manifest.schemas)||!Array.isArray(manifest.views))fail('unsupported or invalid pack manifest');
  for(const key of ['organization','contexts',...(allowV06?['contextVersions','sourceVersions','citations']:[])])if(own(manifest,key)&&!Array.isArray(manifest[key]))fail(`manifest.${key} must be an array`);
  const used=new Map([['manifest.json','manifest']]);
  function claim(path,kind,missing=false){
    safePath(path);
    if(used.has(path))fail(`pack path ${path} is shared by ${used.get(path)} and ${kind}`);
    used.set(path,kind);
    if(!missing&&!files.has(path))fail(`missing pack resource: ${path}`);
  }
  const indexPath=manifest.indexes.recordId;
  claim(indexPath,'record index',missingIndex);
  if(snapshot.dirs.includes(indexPath))fail(`record index path is a directory: ${indexPath}`);
  for(const descriptor of manifest.files){
    if(!descriptor||!['record','relation','source'].includes(descriptor.kind)||!Number.isSafeInteger(descriptor.count)||descriptor.count<0||typeof descriptor.sha256!=='string'||!/^[0-9a-f]{64}$/.test(descriptor.sha256))fail(`invalid shard descriptor: ${JSON.stringify(descriptor)}`);
    claim(descriptor.path,`${descriptor.kind} shard`);
  }
  for(const kind of ['schemas','views','organization','contexts',...(allowV06?['contextVersions','sourceVersions','citations']:[])])for(const path of manifest[kind]??[])claim(path,kind);
  if(manifest.formatVersion==='0.6.0'){if(typeof manifest.exchange!=='string')fail('manifest.exchange is required for 0.6.0');claim(manifest.exchange,'exchange');}
  return {manifest,read,indexPath,used};
}

async function verifyShards(info,{rebuild=false}={}){
  const loader={text:async path=>info.read(path)};
  const reader=new ShardedPackReader(info.manifest,loader,{allowV06:true});
  // buildRecordIndex uses the same row-count and SHA-256 validation as normal reads,
  // but does not trust the possibly missing or corrupt old index.
  const rebuilt=await reader.buildRecordIndex();
  if(!rebuild)parse(info.read(info.indexPath),info.indexPath);
  const records=rebuild?await new ShardedPackReader(info.manifest,{text:async path=>path===info.indexPath?JSON.stringify(rebuilt):info.read(path)},{allowV06:true}).getRecords():await reader.getRecords();
  const [relations,sources]=await Promise.all([reader.getRelations(),reader.getSources()]);
  for(const descriptor of info.manifest.files){
    const lines=info.read(descriptor.path).split(/\r?\n/);
    for(const [i,line] of lines.entries())if(line)parse(line,`${descriptor.path}:${i+1}`);
  }
  for(const [label,rows] of [['relation',relations],['source',sources]]){
    const ids=new Set();
    for(const item of rows){if(!item||typeof item.id!=='string'||!item.id.trim())fail(`invalid ${label} identity`);if(ids.has(item.id))fail(`duplicate ${label} ID ${item.id}`);ids.add(item.id);}
  }
  return {rebuilt,records,relations,sources};
}

function validatePortable(pack){
  if(!pack||typeof pack!=='object'||Array.isArray(pack))fail('workspace must be an object');
  for(const key of ['records','relations','sources','views']){
    if(!Array.isArray(pack[key]))fail(`workspace.${key} must be an array`);
    for(const [i,item] of pack[key].entries())if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.id!=='string'||!item.id.trim())fail(`workspace.${key}[${i}].id must be a non-empty string`);
  }
  for(const key of ['contexts','contextVersions'])if(own(pack,key)&&!Array.isArray(pack[key]))fail(`workspace.${key} must be an array`);
  const imported=importPack(pack);
  validateGraphFieldReferences(imported.editor.snapshot,imported.editor.schema);
  const refs={recordIds:new Set(pack.records.map(x=>x.id)),relationIds:new Set(pack.relations.map(x=>x.id)),sourceIds:new Set(pack.sources.map(x=>x.id))};
  if(pack.contexts!==undefined)parseResearchContextDocuments(pack.contexts,refs);
  if(pack.contextVersions!==undefined){
    const seen=new Set();
    for(const document of pack.contextVersions){const item=parseResearchContextVersion(document),key=JSON.stringify([item.context.id,item.context.version]);if(seen.has(key))fail(`duplicate context version: ${key}`);seen.add(key);}
  }
}
const loss=(resource,reason)=>({resource,reason});
function metadataLosses(info,snapshot){
  const result=[],m=info.manifest;
  result.push(loss('manifest.formatVersion',`source format version ${m.formatVersion} is replaced by the target format version`));
  for(const [i,descriptor] of m.files.entries()){
    result.push(loss(`manifest.files[${i}].path`,`shard path and grouping ${descriptor.path} are not represented in the target format`));
    result.push(loss(`manifest.files[${i}].sha256`,`source byte checksum for ${descriptor.path} is not represented in the target format`));
  }
  result.push(loss('manifest.indexes.recordId',`record index resource ${info.indexPath} is not represented in the target format`));
  for(const kind of ['schemas','views','organization','contexts'])for(const [i,path] of (m[kind]??[]).entries())result.push(loss(`manifest.${kind}[${i}]`,`resource path ${path} is not represented in the target format`));
  for(const key of Object.keys(m))if(!['format','formatVersion','id','files','indexes','schemas','views','organization','contexts'].includes(key))result.push(loss(`manifest.${key}`,'mailuo-workspace and mailuo-archive have no field for this manifest metadata'));
  for(const key of Object.keys(m.indexes))if(key!=='recordId')result.push(loss(`manifest.indexes.${key}`,'additional indexes are not represented in the target format'));
  for(const [i,descriptor] of m.files.entries())for(const key of Object.keys(descriptor))if(!['path','kind','count','sha256'].includes(key))result.push(loss(`manifest.files[${i}].${key}`,'shard descriptor metadata is not represented in the target format'));
  for(const path of snapshot.files.keys())if(!info.used.has(path))result.push(loss(path,'file is not declared by the manifest and has no representation in the target format'));
  for(const path of snapshot.dirs)if(![...snapshot.files.keys()].some(file=>file.startsWith(path+'/'))&&!snapshot.dirs.some(dir=>dir.startsWith(path+'/')))result.push(loss(path+'/','empty directory has no representation in the target format'));
  if(m.schemas.length>1)for(const path of m.schemas.slice(1))result.push(loss(path,'target has one schema; additional schema is not representable'));
  if((m.organization??[]).length>1)for(const path of m.organization.slice(1))result.push(loss(path,'target has one organization; additional organization is not representable'));
  if(own(m,'organization')&&m.organization.length===0)result.push(loss('manifest.organization','empty organization path list is not represented in the target format'));
  return result;
}

async function directoryPortable(snapshot){
  const info=manifestInfo(snapshot),data=await verifyShards(info),m=info.manifest;
  if(!m.schemas.length)fail('pack declares no schema');
  const pack={format:'mailuo-workspace',formatVersion:'0.5.1',id:m.id,
    schema:parse(info.read(m.schemas[0]),m.schemas[0]),records:data.records,relations:data.relations,sources:data.sources,
    views:m.views.map(path=>parse(info.read(path),path))};
  if(m.organization?.length)pack.organization=parse(info.read(m.organization[0]),m.organization[0]);
  if(own(m,'contexts'))pack.contexts=m.contexts.map(path=>parse(info.read(path),path));
  validatePortable(pack);
  return {pack,losses:metadataLosses(info,snapshot),info};
}

function portableFromArchive(bytes){
  // Reuse the public archive/core validation, then retain the raw resources instead
  // of reserializing the editor (which cannot represent every schema property).
  importPackArchive(bytes);
  const files=decodeZip(bytes),manifest=parse(files['manifest.json'],'archive manifest.json');
  // The archive codec uses a plain object for its result. An entry named
  // "__proto__" can otherwise disappear while assigning to that object.
  const count=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint16(bytes.byteLength-12,true);
  if(Object.keys(files).length!==count)fail('archive contains an entry that cannot be represented safely');
  const pack={format:'mailuo-workspace',formatVersion:'0.5.1',id:manifest.packId,
    schema:parse(files['schema.json'],'archive schema.json'),records:parse(files['records.json'],'archive records.json'),
    relations:parse(files['relations.json'],'archive relations.json'),sources:parse(files['sources.json'],'archive sources.json'),views:parse(files['views.json'],'archive views.json')};
  for(const [file,key] of [['organization.json','organization'],['contexts.json','contexts'],['context-versions.json','contextVersions'],['source-versions.json','sourceVersions'],['citations.json','citations']])if(own(files,file))pack[key]=parse(files[file],`archive ${file}`);
  validatePortable(pack);
  const losses=Object.keys(manifest).filter(key=>!['format','version','packId'].includes(key)).map(key=>loss(`archive manifest.${key}`,'workspace and pack do not represent archive manifest metadata'));
  return {pack,losses};
}

async function readInput(input){
  const full=await realpath(resolve(input)),stat=await lstat(full);
  if(stat.isDirectory()){
    const snapshot=await snapshotDirectory(full);
    return {...await directoryPortable(snapshot),kind:'pack',source:full,snapshot};
  }
  if(!stat.isFile())fail('input must be a regular file or a pack directory');
  const bytes=await readFile(full);
  if(bytes[0]===0x50&&bytes[1]===0x4b)return {...portableFromArchive(bytes),kind:'archive',source:full};
  const pack=parse(decode(bytes,input),input);validatePortable(pack);
  return {pack,losses:[],kind:'workspace',source:full};
}
const portableKeys=new Set(['format','formatVersion','id','schema','records','relations','sources','views','contexts','contextVersions','organization']);
function targetLosses(pack,target){
  if(target==='workspace')return [];
  const result=Object.keys(pack).filter(key=>!portableKeys.has(key)).map(key=>loss(`workspace.${key}`,`${target} has no field for this workspace resource`));
  if(target==='pack'&&own(pack,'contextVersions'))result.push(loss('workspace.contextVersions','mailuo-pack manifest has no resource for context versions'));
  return result;
}

function directoryFromPortable(pack,{allowEmptyViews=false}={}){
  if(!allowEmptyViews&&!pack.views.length)fail('mailuo-pack loader requires at least one authored view; a default would change workspace.views');
  const files=new Map(),dirs=new Set();
  function put(path,value){safePath(path);files.set(path,Buffer.from(value));let parent=path.substring(0,path.lastIndexOf('/'));while(parent){dirs.add(parent);parent=parent.substring(0,parent.lastIndexOf('/'));}}
  const shards=[];
  for(const [kind,key] of [['record','records'],['relation','relations'],['source','sources']]){
    const path=`data/${key}/all.jsonl`,contents=pack[key].map(row=>JSON.stringify(row)+'\n').join('');
    put(path,contents);shards.push({path,kind,count:pack[key].length,sha256:createHash('sha256').update(contents,'utf8').digest('hex')});
  }
  const index=Object.create(null);
  for(const record of pack.records)index[record.id]={file:'data/records/all.jsonl',typeId:record.typeId};
  put('meta/record-index.json',json(index));put('schemas/schema.json',json(pack.schema));
  const views=pack.views.map((view,i)=>{const path=`views/${String(i+1).padStart(4,'0')}.json`;put(path,json(view));return path;});
  const manifest={format:'mailuo-pack',formatVersion:'0.5.0',id:pack.id,version:'0.0.0',files:shards,indexes:{recordId:'meta/record-index.json'},schemas:['schemas/schema.json'],views};
  if(own(pack,'organization')){put('data/organization/organization.json',json(pack.organization));manifest.organization=['data/organization/organization.json'];}
  if(own(pack,'contexts'))manifest.contexts=pack.contexts.map((context,i)=>{const path=`data/contexts/${String(i+1).padStart(4,'0')}.json`;put(path,json(context));return path;});
  put('manifest.json',json(manifest));
  return {files,dirs:[...dirs]};
}

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fileDescriptor(path,bytes){return {path,size:bytes.length,sha256:hash(bytes),base64:bytes.toString('base64')};}
function directoryDescriptor(snapshot,exclude){
  const files=[...snapshot.files].filter(([path])=>path!==exclude).map(([path,bytes])=>fileDescriptor(path,bytes));
  const manifest=files.find(file=>file.path==='manifest.json');
  if(!manifest)fail('missing original manifest.json');
  return {kind:'directory',directories:[...snapshot.dirs],files,manifestSha256:manifest.sha256};
}
function snapshotFromDescriptor(descriptor){
  return {dirs:[...descriptor.directories],files:new Map(descriptor.files.map(entry=>[entry.path,Buffer.from(decodeExchangeBytes(entry.base64,entry.path))]))};
}
function sourceDescriptor(kind,name,bytes){return {kind,name,size:bytes.length,sha256:hash(bytes),base64:bytes.toString('base64')};}
// V2 also treats immutable source versions and citations as first-class workspace resources,
// so a directory exchange stores them as declared resources instead of opaque metadata.
const v2Core=new Set([...portableKeys,'exchange','sourceVersions','citations']);
function workspaceExtras(pack){return Object.fromEntries(Object.entries(pack).filter(([key])=>!v2Core.has(key)));}
async function validateV2(pack){return (await decodeWorkspaceV2(JSON.stringify(pack))).raw;}

async function readV2Directory(snapshot){
  const info=manifestInfo(snapshot,{allowV06:true}),m=info.manifest;
  if(m.formatVersion!=='0.6.0'){
    const {pack}=await directoryPortable(snapshot);
    if(m.schemas.length!==1)fail(`manifest.schemas: cannot project ${m.schemas.length} schemas; extra resources: ${m.schemas.slice(1).join(', ')}`);
    if((m.organization??[]).length>1)fail(`manifest.organization: multiple resources cannot be projected: ${m.organization.join(', ')}`);
    const raw={...pack,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,origin:directoryDescriptor(snapshot)}};
    return {pack:await validateV2(raw),info};
  }
  if(m.schemas.length!==1)fail(`manifest.schemas: expected one schema, found ${m.schemas.length}`);
  if((m.organization??[]).length>1)fail(`manifest.organization: multiple resources cannot be projected: ${m.organization.join(', ')}`);
  const meta=parse(info.read(m.exchange),m.exchange);
  if(!meta||meta.format!=='mailuo-directory-exchange'||meta.version!==1||!meta.workspaceExtras||typeof meta.workspaceExtras!=='object'||Array.isArray(meta.workspaceExtras))fail(`invalid directory exchange resource: ${m.exchange}`);
  for(const key of Object.keys(meta))if(!['format','version','workspaceExtras','exchange'].includes(key))fail(`unsupported ${m.exchange} field: ${key}`);
  for(const key of Object.keys(meta.workspaceExtras))if(v2Core.has(key))fail(`conflicting workspace extra: ${key}`);
  const data=await verifyShards(info);
  const pack={...meta.workspaceExtras,format:'mailuo-workspace',formatVersion:'0.5.2',id:m.id,
    schema:parse(info.read(m.schemas[0]),m.schemas[0]),records:data.records,relations:data.relations,sources:data.sources,
    views:m.views.map(path=>parse(info.read(path),path)),exchange:meta.exchange};
  if(m.organization?.length)pack.organization=parse(info.read(m.organization[0]),m.organization[0]);
  if(own(m,'contexts'))pack.contexts=m.contexts.map(path=>parse(info.read(path),path));
  if(own(m,'contextVersions'))pack.contextVersions=m.contextVersions.map(path=>parse(info.read(path),path));
  if(own(m,'sourceVersions'))pack.sourceVersions=m.sourceVersions.map(path=>parse(info.read(path),path));
  if(own(m,'citations'))pack.citations=m.citations.map(path=>parse(info.read(path),path));
  await validateV2(pack);
  if(!pack.exchange.origin)pack.exchange.origin=directoryDescriptor(snapshot);
  // The exchange file is deliberately excluded to prevent recursive snapshots.
  pack.exchange.directory=directoryDescriptor(snapshot,m.exchange);
  return {pack:await validateV2(pack),info};
}

async function readInputV2(input,id){
  const full=await realpath(resolve(input)),stat=await lstat(full);
  if(stat.isDirectory()){
    if(id)fail('--id applies only to a pure schema input');
    const snapshot=await snapshotDirectory(full);
    return {...await readV2Directory(snapshot),kind:'pack',source:full,snapshot};
  }
  if(!stat.isFile())fail('input must be a regular file or a pack directory');
  const bytes=await readFile(full);
  let raw,kind;
  if(bytes[0]===0x50&&bytes[1]===0x4b){
    kind='archive';
    const files=decodeZip(bytes),manifest=parse(files['manifest.json'],'archive manifest.json');
    if(manifest.version===2)raw=(await decodePackArchiveV2(bytes)).raw;
    else {
      const old=portableFromArchive(bytes).pack;
      raw={...old,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,origin:sourceDescriptor(kind,basename(full),bytes)}};
    }
  }else{
    const parsed=parse(decode(bytes,input),input);
    if(parsed?.format==='mailuo-workspace'&&parsed.formatVersion==='0.5.2'){kind='workspace';raw=(await decodeWorkspaceV2(decode(bytes,input))).raw;}
    else if(parsed?.format==='mailuo-workspace'){
      kind='workspace';if(!own(parsed,'views'))parsed.views=[];validatePortable(parsed);
      const displacedRoot=own(parsed,'exchange')?{exchange:parsed.exchange}:undefined;
      raw={...parsed,formatVersion:'0.5.2',exchange:{format:'mailuo-exchange',version:1,origin:sourceDescriptor(kind,basename(full),bytes),...(displacedRoot?{displacedRoot}:{})}};
    }else if(parsed&&Array.isArray(parsed.recordTypes)&&Array.isArray(parsed.relationTypes)){
      kind='schema';
      raw={format:'mailuo-workspace',formatVersion:'0.5.2',id:id??`schema:${hash(bytes).slice(0,16)}`,schema:parsed,records:[],relations:[],sources:[],views:[],exchange:{format:'mailuo-exchange',version:1,origin:sourceDescriptor(kind,basename(full),bytes)}};
    }else fail('unsupported input: expected workspace, schema, archive or pack');
  }
  if(id&&kind!=='schema')fail('--id applies only to a pure schema input');
  if(!raw.exchange.origin)raw.exchange.origin=sourceDescriptor(kind,basename(full),bytes);
  return {pack:await validateV2(raw),kind,source:full};
}

function put(snapshot,path,contents){
  safeExchangePath(path);
  snapshot.files.set(path,Buffer.isBuffer(contents)?contents:Buffer.from(contents));
  let parent=path.substring(0,path.lastIndexOf('/'));
  while(parent){if(!snapshot.dirs.includes(parent))snapshot.dirs.push(parent);parent=parent.substring(0,parent.lastIndexOf('/'));}
}
function uniquePath(snapshot,preferred){
  const taken=new Set([...snapshot.dirs,...snapshot.files.keys()].map(p=>p.normalize('NFC').toLowerCase()));
  let path=preferred,i=1;
  while(taken.has(path.normalize('NFC').toLowerCase()))path=preferred.replace(/(\.[^./]+)?$/,`-${i++}$1`);
  return path;
}
function setResource(snapshot,path,value){
  const old=snapshot.files.has(path)?parse(decode(snapshot.files.get(path),path),path):undefined;
  if(!isDeepStrictEqual(old,value))put(snapshot,path,json(value));
}
function updateRows(snapshot,manifest,kind,key,desired){
  const descriptors=manifest.files.filter(item=>item.kind===kind),oldById=new Map(),groups=[];
  for(const [shard,descriptor] of descriptors.entries()){
    const text=decode(snapshot.files.get(descriptor.path),descriptor.path),rows=[];
    for(const line of text.split(/\r?\n/))if(line){const item=parse(line,descriptor.path);rows.push(item);oldById.set(item.id,{shard,item,line});}
    groups.push({text,rows,desired:[]});
  }
  let last=-1;
  for(const [i,item] of desired.entries()){
    const old=oldById.get(item.id);
    if(!old&&descriptors.length!==1)fail(`workspace.${key}[${i}]: new ${kind} ${item.id} has no unambiguous shard location among ${descriptors.length} shards`);
    const shard=old?.shard??0;
    if(shard<last)fail(`workspace.${key}[${i}]: ${kind} ${item.id} was reordered across shards; shard location is ambiguous`);
    last=shard;groups[shard].desired.push(item);
  }
  let indexChanged=false;
  for(const [shard,descriptor] of descriptors.entries()){
    const group=groups[shard];
    if(isDeepStrictEqual(group.rows,group.desired))continue;
    const newline=group.text.includes('\r\n')?'\r\n':'\n';
    const render=item=>{
      const old=oldById.get(item.id);
      if(kind==='record'&&(!old||old.item.typeId!==item.typeId))indexChanged=true;
      return old&&isDeepStrictEqual(old.item,item)?old.line:JSON.stringify(item);
    };
    const sameOrder=group.rows.length===group.desired.length&&group.rows.every((item,i)=>item.id===group.desired[i].id);
    let offset=0;
    const updated=sameOrder?group.text.split(/(?<=\n)/).map(chunk=>{
      const ending=chunk.endsWith('\r\n')?'\r\n':chunk.endsWith('\n')?'\n':'';
      const body=ending?chunk.slice(0,-ending.length):chunk;
      return body?render(group.desired[offset++])+ending:chunk;
    }).join(''):group.desired.map(render).join(newline)+(group.desired.length?newline:'');
    if(kind==='record'&&group.rows.some(item=>!group.desired.some(next=>next.id===item.id)))indexChanged=true;
    put(snapshot,descriptor.path,updated);descriptor.count=group.desired.length;descriptor.sha256=hash(Buffer.from(updated));
  }
  return indexChanged;
}
function updateListed(snapshot,manifest,key,values,idOf){
  const oldPaths=manifest[key]??[],byId=new Map();
  for(const path of oldPaths){const item=parse(decode(snapshot.files.get(path),path),path),id=idOf(item);if(byId.has(id))fail(`duplicate ${key} identity: ${id}`);byId.set(id,path);}
  if(values===undefined){delete manifest[key];return;}
  const seen=new Set();
  manifest[key]=values.map((item,i)=>{
    const id=idOf(item);if(typeof id!=='string'||!id||seen.has(id))fail(`invalid or duplicate ${key} identity: ${id}`);seen.add(id);
    const path=byId.get(id)??uniquePath(snapshot,`data/exchange-${key}/${String(i+1).padStart(4,'0')}.json`);
    setResource(snapshot,path,item);return path;
  });
}
async function directoryFromV2(pack){
  const base=pack.exchange.directory??(pack.exchange.origin?.kind==='directory'?pack.exchange.origin:undefined);
  const snapshot=base?snapshotFromDescriptor(base):directoryFromPortable(pack,{allowEmptyViews:true});
  const manifest=parse(decode(snapshot.files.get('manifest.json'),'manifest.json'),'manifest.json');
  if(manifest.formatVersion==='0.6.0'&&!snapshot.files.has(manifest.exchange))
    put(snapshot,manifest.exchange,json({format:'mailuo-directory-exchange',version:1,workspaceExtras:workspaceExtras(pack),exchange:pack.exchange}));
  if(!base){
    if(own(pack,'contextVersions'))manifest.contextVersions=[];
  }
  // Validate all pre-existing shard checksums before modifying any copied bytes.
  const initial={...snapshot,dir:'<memory>'};
  const info=manifestInfo(initial,{allowV06:true,missingIndex:false});
  await verifyShards(info);
  if(manifest.schemas.length!==1)fail('manifest.schemas: expected exactly one editable schema');
  if((manifest.organization??[]).length>1)fail('manifest.organization: multiple editable resources');
  const recordIndexChanged=updateRows(snapshot,manifest,'record','records',pack.records);
  updateRows(snapshot,manifest,'relation','relations',pack.relations);
  updateRows(snapshot,manifest,'source','sources',pack.sources);
  setResource(snapshot,manifest.schemas[0],pack.schema);
  updateListed(snapshot,manifest,'views',pack.views,item=>item.id);
  updateListed(snapshot,manifest,'contexts',pack.contexts,item=>item.context?.id);
  updateListed(snapshot,manifest,'contextVersions',pack.contextVersions,item=>`${item.context?.id}@${item.context?.version}`);
  // sourceVersions/citations are identity-preserving resources; their structure is validated
  // by the workspace layer, the exchange only has to keep every resource verbatim.
  updateListed(snapshot,manifest,'sourceVersions',pack.sourceVersions,item=>item&&typeof item.sourceId==='string'&&typeof item.versionId==='string'?JSON.stringify([item.sourceId,item.versionId]):undefined);
  updateListed(snapshot,manifest,'citations',pack.citations,item=>item&&typeof item.id==='string'?item.id:undefined);
  if(own(pack,'organization')){
    const path=manifest.organization?.[0]??uniquePath(snapshot,'data/organization/organization.json');
    setResource(snapshot,path,pack.organization);manifest.organization=[path];
  }else delete manifest.organization;
  if(recordIndexChanged){
    const old=parse(decode(snapshot.files.get(manifest.indexes.recordId),manifest.indexes.recordId),manifest.indexes.recordId),index=Object.create(null);
    for(const d of manifest.files.filter(item=>item.kind==='record'))for(const line of decode(snapshot.files.get(d.path),d.path).split(/\r?\n/))if(line){const record=parse(line,d.path);index[record.id]={...(Object.hasOwn(old,record.id)?old[record.id]:{}),file:d.path,typeId:record.typeId};}
    put(snapshot,manifest.indexes.recordId,json(index));
  }
  const exchangePath=manifest.formatVersion==='0.6.0'?manifest.exchange:uniquePath(snapshot,'meta/mailuo-exchange-v2.json');
  manifest.formatVersion='0.6.0';manifest.id=pack.id;manifest.exchange=exchangePath;
  put(snapshot,exchangePath,json({format:'mailuo-directory-exchange',version:1,workspaceExtras:workspaceExtras(pack),exchange:pack.exchange}));
  put(snapshot,'manifest.json',json(manifest));
  await readV2Directory({...snapshot,dir:'<output>'});
  return snapshot;
}

async function destinationPath(output,source,sourceIsDirectory){
  const requested=resolve(output),parent=await realpath(dirname(requested)),dest=join(parent,basename(requested));
  const rel=relative(source,dest);
  if(dest===source||(sourceIsDirectory&&(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel)))))fail('output must be outside the source directory');
  try{await lstat(dest);fail(`destination already exists: ${dest}`);}catch(error){if(error.code!=='ENOENT')throw error;}
  return dest;
}
async function writeNewFile(dest,contents){
  const temp=join(dirname(dest),`.${basename(dest)}.${randomUUID()}.tmp`);
  const handle=await open(temp,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL,0o600);
  try{await writeFileContents(handle,contents);await handle.sync();}catch(error){await handle.close();await unlink(temp);throw error;}
  await handle.close();
  try{await link(temp,dest);}finally{await unlink(temp);}
}
async function writeNewDirectory(dest,snapshot){
  // Only remove paths created by this operation if a write fails.
  const dirs=new Set(snapshot.dirs);
  for(const path of [...dirs,...snapshot.files.keys()]){
    safeExchangePath(path);let parent=path.substring(0,path.lastIndexOf('/'));
    while(parent){dirs.add(parent);parent=parent.substring(0,parent.lastIndexOf('/'));}
  }
  const paths=new Set();
  for(const path of [...dirs,...snapshot.files.keys()]){
    const key=path.normalize('NFC').toLowerCase();
    if(paths.has(key))fail(`duplicate or colliding output path: ${path}`);
    paths.add(key);
  }
  const createdFiles=[],createdDirs=[];
  try{
    await mkdir(dest);createdDirs.push(dest);
    for(const dir of [...dirs].sort((a,b)=>a.split('/').length-b.split('/').length)){
      const full=join(dest,...dir.split('/'));await mkdir(full);createdDirs.push(full);
    }
    for(const [path,bytes] of snapshot.files){
      const full=join(dest,...path.split('/')),handle=await open(full,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL,0o600);
      createdFiles.push(full);try{await writeFileContents(handle,bytes);}finally{await handle.close();}
    }
  }catch(error){
    const cleanup=[];
    for(const path of createdFiles.reverse())try{await unlink(path);}catch(e){cleanup.push(`${path}: ${e.message}`);}
    for(const path of createdDirs.reverse())try{await rmdir(path);}catch(e){cleanup.push(`${path}: ${e.message}`);}
    throw Error(`failed to complete new directory ${dest}: ${error.message}${cleanup.length?`; cleanup failed: ${cleanup.join(', ')}`:''}`);
  }
}

async function main(){
  const args=parseArgs(process.argv.slice(2));if(args.help){process.stdout.write(usage);return;}
  if(args.mode==='validate-index'||args.mode==='rebuild-index'){
    const snapshot=await snapshotDirectory(args['--pack']),info=manifestInfo(snapshot,{missingIndex:args.mode==='rebuild-index',allowV06:true});
    const checked=await verifyShards(info,{rebuild:args.mode==='rebuild-index'});
    let output;
    if(args.mode==='rebuild-index'){
      if(info.manifest.formatVersion==='0.6.0'){
        const meta=parse(info.read(info.manifest.exchange),info.manifest.exchange);
        assertGenericWritePreservesSnapshot(meta?.workspaceExtras);
      }
      output=await destinationPath(args['--output'],snapshot.dir,true);
      snapshot.files.set(info.indexPath,Buffer.from(json(checked.rebuilt)));
      await writeNewDirectory(output,snapshot);
    }
    process.stdout.write(json({ok:true,operation:args.mode,source:snapshot.dir,...(output?{output}:{}),records:checked.records.length,relations:checked.relations.length,sources:checked.sources.length,index:info.indexPath}));return;
  }
  if(args.mode==='convert'&&args['--version']==='3'){
    if(args['--to']==='pack')fail('V3 directory-pack conversion is not supported; retain the original pack');
    const source=await realpath(resolve(args['--input'])),info=await lstat(source);
    let raw,kind;
    if(info.isDirectory()){
      const converted=await readInputV2(source,args['--id']);raw=converted.pack;kind=converted.kind;
    }else if(info.isFile()){
      const bytes=await readFile(source);
      if(bytes[0]===0x50&&bytes[1]===0x4b){
        if(args['--id'])fail('--id applies only to a pure schema input');
        const files=decodeZip(bytes),manifest=parse(files['manifest.json'],'archive manifest.json');kind='archive';
        if(manifest.version===3)raw=(await decodePackArchiveV3(bytes)).raw;
        else if(manifest.version===2)raw=(await decodePackArchiveV2(bytes)).raw;
        else raw=(await readInputV2(source)).pack;
      }else{
        const text=decode(bytes,source),value=parse(text,source);kind='workspace';
        if(args['--id']&&value?.format==='mailuo-workspace')fail('--id applies only to a pure schema input');
        if(value?.format==='mailuo-workspace'&&value.formatVersion==='0.5.3')raw=(await decodeWorkspaceV3(text)).raw;
        else if(value?.format==='mailuo-workspace'&&value.formatVersion==='0.5.2')raw=(await decodeWorkspaceV2(text)).raw;
        else raw=(await readInputV2(source,args['--id'])).pack;
      }
    }else fail('input must be a regular file or a pack directory');
    assertGenericWritePreservesSnapshot(raw);
    const result=raw.formatVersion==='0.5.3'?raw:await migrateWorkspaceV2ToV3(raw);
    const output=await destinationPath(args['--output'],source,info.isDirectory());
    if(args['--to']==='workspace'){
      const text=json(result);await decodeWorkspaceV3(text);await writeNewFile(output,text);
    }else await writeNewFile(output,await encodePackArchiveV3(result));
    process.stdout.write(json({ok:true,source,output,from:kind,to:args['--to'],version:3,workspaceFormat:'0.5.3'}));return;
  }
  if(args.mode==='restore-original'||args['--version']!=='1'){
    const input=await readInputV2(args['--input'],args['--id']);
    const output=await destinationPath(args['--output'],input.source,input.kind==='pack');
    if(args.mode==='restore-original'){
      const origin=input.pack.exchange.origin;if(!origin)fail('workspace.exchange.origin is missing; no original resource to restore');
      if(origin.kind==='directory')await writeNewDirectory(output,snapshotFromDescriptor(origin));
      else await writeNewFile(output,decodeExchangeBytes(origin.base64,`origin ${origin.name}`));
      process.stdout.write(json({ok:true,operation:'restore-original',source:input.source,output,origin:origin.kind}));return;
    }
    assertGenericWritePreservesSnapshot(input.pack);
    const target=args['--to'];
    if(target==='workspace'){
      const text=json(input.pack);await decodeWorkspaceV2(text);await writeNewFile(output,text);
    }else if(target==='archive')await writeNewFile(output,await encodePackArchiveV2(input.pack));
    else await writeNewDirectory(output,await directoryFromV2(input.pack));
    process.stdout.write(json({ok:true,source:input.source,output,from:input.kind,to:target,version:2,mode:'editable',...(target==='pack'?{formatVersion:'0.6.0'}:{})}));return;
  }
  const input=await readInput(args['--input']),target=args['--to'];
  const output=await destinationPath(args['--output'],input.source,input.kind==='pack');
  if(input.kind==='pack'&&target==='pack'){
    await writeNewDirectory(output,input.snapshot);
    process.stdout.write(json({ok:true,source:input.source,output,from:'pack',to:'pack',losses:[]}));return;
  }
  const losses=[...input.losses,...targetLosses(input.pack,target)];
  if(losses.length&&!args.allowLoss){process.stderr.write(json({ok:false,error:'conversion would lose resources; use --allow-loss only after reviewing every item',losses}));process.exitCode=1;return;}
  if(target==='workspace')await writeNewFile(output,json(input.pack));
  else if(target==='archive'){
    const archive=exportPackArchive(input.pack,{preserveEmptyResources:true});
    // The encoder can produce a ZIP larger than the reader's safety limit. Do
    // not publish an archive that this application cannot subsequently open.
    portableFromArchive(archive);
    await writeNewFile(output,archive);
  }
  else{
    const copy=directoryFromPortable(input.pack);
    // Verify generated checksums, index, and raw resource import before publication.
    await directoryPortable({...copy,dir:output});
    await writeNewDirectory(output,copy);
  }
  process.stdout.write(json({ok:true,source:input.source,output,from:input.kind,to:target,losses,...(target==='pack'?{generatedMetadata:{'manifest.formatVersion':'0.5.0','manifest.version':'0.0.0'}}:{})}));
}
try{await main();}catch(error){process.stderr.write(json({ok:false,error:error instanceof Error?error.message:String(error)}));process.exitCode=1;}
