import type {DatasetManifest, DataOrganization, DomainSchema, RecordEntity, RelationEntity, SourceEntity, PackReader, ID, ViewDefinition} from '../../core-model/src/index.js';
export interface AssetLoader { text(path:string):Promise<string>; }
export class ShardedPackReader implements PackReader {
  private cache = new Map<string, unknown[]>();
  private recordIndex: Record<string,{file:string,typeId:string}> | null = null;
  private validatedIndex=false;
  constructor(public readonly manifest:DatasetManifest, private readonly loader:AssetLoader, options:{allowV06?:boolean}={}) {
    const supported=/^0\.5\./.test(manifest.formatVersion)||(options.allowV06===true&&manifest.formatVersion==='0.6.0');
    if(manifest.format!=='mailuo-pack'||!supported||!Array.isArray(manifest.files)||!manifest.indexes?.recordId)throw Error('unsupported or invalid data manifest');
  }
  private async rows(path:string):Promise<unknown[]> {
    if (!this.cache.has(path)) {
      const raw=await this.loader.text(path);
      const descriptor=this.manifest.files.find(f=>f.path===path);
      if(!descriptor)throw Error(`unlisted data shard ${path}`);
      const bytes=new TextEncoder().encode(raw);
      const digest=await crypto.subtle.digest('SHA-256',bytes);
      const hash=[...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,'0')).join('');
      if(hash!==descriptor.sha256)throw Error(`shard checksum mismatch ${path}`);
      const rows=raw.split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s) as unknown);
      if(rows.length!==descriptor.count)throw Error(`shard row-count mismatch ${path}`);
      this.cache.set(path,rows);
    }
    return this.cache.get(path)!;
  }
  private async index() {
    if (!this.recordIndex) this.recordIndex=JSON.parse(await this.loader.text(this.manifest.indexes.recordId));
    return this.recordIndex!;
  }
  private async scanRecords():Promise<{records:RecordEntity[];index:Record<string,{file:string;typeId:string}>}> {
    const result:RecordEntity[]=[];
    const observed:Record<string,{file:string;typeId:string}>=Object.create(null);
    for(const shard of this.manifest.files.filter(f=>f.kind==='record')){
      for(const raw of await this.rows(shard.path)){
        const record=raw as RecordEntity;
        if(!record||typeof record.id!=='string'||!record.id.trim()||typeof record.typeId!=='string'||!record.typeId.trim())throw Error(`invalid record in ${shard.path}`);
        if(Object.hasOwn(observed,record.id))throw Error(`duplicate record ID ${record.id}`);
        observed[record.id]={file:shard.path,typeId:record.typeId};result.push(record);
      }
    }
    return {records:result,index:observed};
  }
  /** Rebuild only from checksum- and count-validated record shards; the old index is not read. */
  async buildRecordIndex():Promise<Record<string,{file:string;typeId:string}>> {
    return (await this.scanRecords()).index;
  }
  async getRecords():Promise<RecordEntity[]> {
    const {records,index:observed}=await this.scanRecords();
    const index=await this.index();
    if(!index||typeof index!=='object'||Array.isArray(index)||Object.keys(index).length!==Object.keys(observed).length)throw Error('record index size mismatch');
    for(const [id,locator] of Object.entries(observed)){const stored=Object.hasOwn(index,id)?index[id]:undefined;if(!stored||stored.file!==locator.file||stored.typeId!==locator.typeId)throw Error(`stale record index ${id}`);}
    this.validatedIndex=true;
    return records;
  }
  async getRecord(id:ID):Promise<RecordEntity|null> {
    if(!this.validatedIndex)await this.getRecords();
    const index=await this.index();
    const location=Object.hasOwn(index,id)?index[id]:undefined;
    if (!location) return null;
    return ((await this.rows(location.file)) as RecordEntity[]).find(record=>record.id===id)??null;
  }
  async getRelations(ids?:ID[]):Promise<RelationEntity[]> {
    const out:RelationEntity[]=[];
    for(const shard of this.manifest.files.filter(f=>f.kind==='relation'))out.push(...await this.rows(shard.path) as RelationEntity[]);
    return ids?out.filter(r=>ids.includes(r.id)):out;
  }
  async getSources():Promise<SourceEntity[]> {
    const out:SourceEntity[]=[];
    for(const shard of this.manifest.files.filter(f=>f.kind==='source'))out.push(...await this.rows(shard.path) as SourceEntity[]);
    return out;
  }
  invalidate(path?:string) {if(path)this.cache.delete(path);else this.cache.clear();this.validatedIndex=false;this.recordIndex=null;}
}
export function webAssetLoader(baseURL:string):AssetLoader {
  return {async text(path){if(path.startsWith('/')||path.includes('..')||path.includes('\\'))throw new Error('Invalid pack path');const r=await fetch(new URL(path,baseURL));if(!r.ok)throw new Error(`Load failed: ${r.status}`);return r.text();}};
}

export interface PackBundle {
  /** Validated manifest; data shards are read through a `ShardedPackReader` with the same loader. */
  manifest:DatasetManifest;
  schema:DomainSchema;
  /** First view declared by the manifest (multi-view packs are a later increment). */
  view:ViewDefinition;
  schemaPath:string;
  viewPath:string;
  /** Optional data-level organisation artifact declared by the manifest. */
  organization?:DataOrganization;
  organizationPath?:string;
  /** Raw context resources declared by the manifest; workspace validates them with context-engine. */
  contextDocuments?:unknown[];
}

const PACK_MANIFEST_VERSION=/^0\.5\./;

/**
 * Load any pack directory from its `manifest.json`: the manifest decides where schema and view live,
 * so the web app can point at an arbitrary relative pack directory (`?pack=<dir>`), not just the two
 * built-in pack names. Data records/relations/sources are still read through `ShardedPackReader`.
 */
export async function loadPackBundle(loader:AssetLoader,manifestPath='manifest.json'):Promise<PackBundle> {
  const rawManifest=await loader.text(manifestPath);
  let manifest:DatasetManifest;
  try{manifest=JSON.parse(rawManifest) as DatasetManifest;}catch{throw new Error(`invalid pack manifest JSON: ${manifestPath}`);}
  if(!manifest||manifest.format!=='mailuo-pack'||!PACK_MANIFEST_VERSION.test(String(manifest.formatVersion))||!Array.isArray(manifest.files)||!manifest.indexes?.recordId)
    throw new Error(`unsupported or invalid data manifest: ${manifestPath}`);
  const schemaPath=manifest.schemas?.[0];
  if(!schemaPath)throw new Error(`pack manifest declares no schema: ${manifestPath}`);
  const viewPath=manifest.views?.[0];
  if(!viewPath)throw new Error(`pack manifest declares no view: ${manifestPath}`);
  let schema:DomainSchema;
  try{schema=JSON.parse(await loader.text(schemaPath)) as DomainSchema;}catch{throw new Error(`invalid schema JSON: ${schemaPath}`);}
  if(!schema||!Array.isArray(schema.recordTypes)||!Array.isArray(schema.relationTypes))throw new Error(`invalid schema: ${schemaPath}`);
  let view:ViewDefinition;
  try{view=JSON.parse(await loader.text(viewPath)) as ViewDefinition;}catch{throw new Error(`invalid view JSON: ${viewPath}`);}
  if(!view||typeof view!=='object'||typeof view.id!=='string'||typeof view.positions!=='object'||view.positions===null)throw new Error(`invalid view: ${viewPath}`);
  const organizationPath=manifest.organization?.[0];
  let organization:DataOrganization|undefined;
  if(organizationPath){
    try{organization=JSON.parse(await loader.text(organizationPath)) as DataOrganization;}catch{throw new Error(`invalid organization JSON: ${organizationPath}`);}
    if(!organization||typeof organization!=='object'||typeof organization.version!=='number'||!Array.isArray(organization.lineages))throw new Error(`invalid data organization: ${organizationPath}`);
    for(const lineage of organization.lineages){
      if(!lineage||typeof lineage.id!=='string'||!Array.isArray(lineage.skeletonIds)||!Array.isArray(lineage.steps))throw new Error(`invalid organization lineage in ${organizationPath}`);
      for(const step of lineage.steps)if(!step||typeof step.recordId!=='string')throw new Error(`invalid organization step in ${organizationPath}`);
    }
  }
  const contextDocuments:unknown[]=[];
  for(const contextPath of manifest.contexts??[]){
    let document:unknown;
    try{document=JSON.parse(await loader.text(contextPath));}catch{throw new Error(`invalid research context JSON: ${contextPath}`);}
    if(!document||typeof document!=='object')throw new Error(`invalid research context document: ${contextPath}`);
    contextDocuments.push(document);
  }
  return {manifest,schema,view,schemaPath,viewPath,organization,organizationPath,contextDocuments};
}
