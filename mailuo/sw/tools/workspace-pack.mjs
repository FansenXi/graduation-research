#!/usr/bin/env node
// Conversion is deliberately explicit: the established formats do not all carry the same data.
import {constants as fsConstants} from 'node:fs';
import {lstat,mkdir,open,readFile,readdir,realpath,writeFile} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {ShardedPackReader} from '../dist/data-engine/src/index.js';
import {validateGraphFieldReferences} from '../dist/command-engine/src/index.js';
import {importPack,importPackArchive,exportPackArchive} from '../dist/package-io/src/index.js';
import {decodeZip} from '../dist/archive-engine/src/index.js';
import {parseResearchContextDocuments,parseResearchContextVersion} from '../dist/context-engine/src/index.js';

const usage=`Usage:
  node tools/workspace-pack.mjs convert --input PATH --output NEW_PATH --to workspace|archive|pack [--allow-loss]
  node tools/workspace-pack.mjs validate-index --pack DIR
  node tools/workspace-pack.mjs rebuild-index --pack DIR --output NEW_DIR

Build first with npm run build:core. Input formats are detected from content.
Conversion rejects unrepresentable resources unless --allow-loss is explicit; every
loss is reported as a resource and reason. Output paths must not already exist.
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
  const required=mode==='convert'?['--input','--output','--to']:mode==='validate-index'?['--pack']:mode==='rebuild-index'?['--pack','--output']:null;
  if(!required)fail('choose convert, validate-index or rebuild-index');
  const result={mode};
  for(let i=0;i<rest.length;i++){
    const key=rest[i];
    if(key==='--allow-loss'&&mode==='convert'&&!result.allowLoss){result.allowLoss=true;continue;}
    if(!required.includes(key)||own(result,key)||!rest[i+1]||rest[i+1].startsWith('--'))fail(`invalid option ${key}`);
    result[key]=rest[++i];
  }
  for(const key of required)if(!result[key])fail(`missing ${key}`);
  if(mode==='convert'&&!['workspace','archive','pack'].includes(result['--to']))fail('invalid --to; choose workspace, archive or pack');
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

function manifestInfo(snapshot,{missingIndex=false}={}){
  const {files}=snapshot;
  const read=(path)=>{safePath(path);const content=files.get(path);if(!content)fail(`missing pack resource: ${path}`);return decode(content,path);};
  const manifest=parse(read('manifest.json'),'manifest.json');
  if(!manifest||manifest.format!=='mailuo-pack'||!/^0\.5\./.test(String(manifest.formatVersion))||typeof manifest.id!=='string'||!manifest.id.trim()||typeof manifest.version!=='string'||!Array.isArray(manifest.files)||!manifest.indexes||typeof manifest.indexes!=='object'||Array.isArray(manifest.indexes)||!Array.isArray(manifest.schemas)||!Array.isArray(manifest.views))fail('unsupported or invalid pack manifest');
  for(const key of ['organization','contexts'])if(own(manifest,key)&&!Array.isArray(manifest[key]))fail(`manifest.${key} must be an array`);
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
  for(const kind of ['schemas','views','organization','contexts'])for(const path of manifest[kind]??[])claim(path,kind);
  return {manifest,read,indexPath,used};
}

async function verifyShards(info,{rebuild=false}={}){
  const loader={text:async path=>info.read(path)};
  const reader=new ShardedPackReader(info.manifest,loader);
  // buildRecordIndex uses the same row-count and SHA-256 validation as normal reads,
  // but does not trust the possibly missing or corrupt old index.
  const rebuilt=await reader.buildRecordIndex();
  if(!rebuild)parse(info.read(info.indexPath),info.indexPath);
  const records=rebuild?await new ShardedPackReader(info.manifest,{text:async path=>path===info.indexPath?JSON.stringify(rebuilt):info.read(path)}).getRecords():await reader.getRecords();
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
  for(const [file,key] of [['organization.json','organization'],['contexts.json','contexts'],['context-versions.json','contextVersions']])if(own(files,file))pack[key]=parse(files[file],`archive ${file}`);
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

function directoryFromPortable(pack){
  if(!pack.views.length)fail('mailuo-pack loader requires at least one authored view; a default would change workspace.views');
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

async function destinationPath(output,source,sourceIsDirectory){
  const requested=resolve(output),parent=await realpath(dirname(requested)),dest=join(parent,basename(requested));
  const rel=relative(source,dest);
  if(dest===source||(sourceIsDirectory&&(rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel)))))fail('output must be outside the source directory');
  try{await lstat(dest);fail(`destination already exists: ${dest}`);}catch(error){if(error.code!=='ENOENT')throw error;}
  return dest;
}
async function writeNewFile(dest,contents){
  const handle=await open(dest,fsConstants.O_WRONLY|fsConstants.O_CREAT|fsConstants.O_EXCL,0o600);
  try{await handle.writeFile(contents);}catch(error){throw Error(`failed to complete new file ${dest}; partial output remains: ${error.message}`);}finally{await handle.close();}
}
async function writeNewDirectory(dest,snapshot){
  await mkdir(dest);
  try{
    for(const dir of [...snapshot.dirs].sort((a,b)=>a.split('/').length-b.split('/').length))await mkdir(join(dest,...dir.split('/')),{recursive:true});
    for(const [path,bytes] of snapshot.files){const full=join(dest,...safePath(path).split('/'));await mkdir(dirname(full),{recursive:true});await writeFile(full,bytes,{flag:'wx'});}
  }catch(error){throw Error(`failed to complete new directory ${dest}; partial output remains: ${error.message}`);}
}

async function main(){
  const args=parseArgs(process.argv.slice(2));if(args.help){process.stdout.write(usage);return;}
  if(args.mode==='validate-index'||args.mode==='rebuild-index'){
    const snapshot=await snapshotDirectory(args['--pack']),info=manifestInfo(snapshot,{missingIndex:args.mode==='rebuild-index'});
    const checked=await verifyShards(info,{rebuild:args.mode==='rebuild-index'});
    let output;
    if(args.mode==='rebuild-index'){
      output=await destinationPath(args['--output'],snapshot.dir,true);
      snapshot.files.set(info.indexPath,Buffer.from(json(checked.rebuilt)));
      await writeNewDirectory(output,snapshot);
    }
    process.stdout.write(json({ok:true,operation:args.mode,source:snapshot.dir,...(output?{output}:{}),records:checked.records.length,relations:checked.relations.length,sources:checked.sources.length,index:info.indexPath}));return;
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
