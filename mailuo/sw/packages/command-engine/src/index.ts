import type {GraphSnapshot,RecordEntity,RelationEntity,SourceEntity,RevisionEntry,ID,TypeDefinition,RelationTypeDefinition,FieldDefinition,RelationSemantic} from '../../core-model/src/index.js';
import {SchemaRegistry} from '../../schema-engine/src/index.js';
import {declaredSourceIds,sourceReferenceIssues,sourceReferenceKind} from '../../core-model/src/source-references.js';
import {readFieldSources} from '../../core-model/src/field-sources.js';
import {relationEndpointUniquenessKey} from '../../core-model/src/relation-semantics.js';
export interface FieldMigration {from?:string;to:string;defaultValue?:unknown;}
export interface SchemaMigration {next:TypeDefinition;rename?:Record<string,string>;drop?:string[];defaults?:Record<string,unknown>;}
export type EditOperation =
  | {type:'record.upsert';value:RecordEntity;expectedRevision?:number}
  | {type:'record.delete';id:ID;expectedRevision?:number}
  | {type:'relation.upsert';value:RelationEntity;expectedRevision?:number}
  | {type:'relation.semantic.upsert';relationId:ID;value:RelationSemantic;expectedRevision?:number}
  | {type:'relation.semantic.remove';relationId:ID;semanticId:ID;expectedRevision?:number}
  | {type:'relation.copy-incomplete';sourceId:ID;id:ID;expectedRevision?:number}
  | {type:'relation.delete';id:ID;expectedRevision?:number}
  | {type:'source.upsert';value:SourceEntity}
  | {type:'schema.publish';value:TypeDefinition}
  | {type:'schema.migrate';value:SchemaMigration}
  | {type:'schema.relation.publish';value:RelationTypeDefinition};
export interface TransactionResult {revision:number;changedIds:string[];}
export interface WorkingState {snapshot:GraphSnapshot;schema:SchemaRegistry;}
const copy=<T>(value:T):T=>structuredClone(value);
export function cloneSnapshot(s:GraphSnapshot):GraphSnapshot{return {records:new Map([...s.records].map(([k,v])=>[k,copy(v)])),relations:new Map([...s.relations].map(([k,v])=>[k,copy(v)])),sources:new Map([...s.sources].map(([k,v])=>[k,copy(v)])),revision:s.revision};}
export function blankSnapshot():GraphSnapshot {return {records:new Map(),relations:new Map(),sources:new Map(),revision:0};}
function checkFieldReferences(snapshot:GraphSnapshot,kind:'record'|'relation',entity:RecordEntity|RelationEntity,fields:readonly FieldDefinition[],checkSources:boolean){
  for(const field of fields){
    const value=Object.hasOwn(entity.fields,field.id)?entity.fields[field.id]:undefined;
    if(value===null||value===undefined||value==='')continue;
    if(field.dataType==='record-reference'&&!snapshot.records.has(String(value))){
      throw Error(`${kind} ${entity.id}: dangling reference ${field.id}: ${value}`);
    }
  }
  // An opened workspace may contain unresolved list entries; authoring validates
  // changes to them separately and previews report unresolved references.
  if(checkSources){const issues=sourceReferenceIssues(entity.fields,fields.filter(field=>sourceReferenceKind(field)==='single'),snapshot.sources);if(issues.length)throw Error(`${kind} ${entity.id}: ${issues.join('; ')}`);}
}
function checkedRevision(value:number):number{
  if(!Number.isSafeInteger(value)||value<0)throw Error('invalid workspace revision');
  return value;
}
/** Validate typed field references after record and relation schemas have been validated. */
export function validateGraphFieldReferences(snapshot:GraphSnapshot,schema:SchemaRegistry,options:{skipSources?:boolean}={}):void {
  for(const record of snapshot.records.values()){
    const type=schema.getRecordType(record.typeId)!;
    checkFieldReferences(snapshot,'record',record,type.fields,!options.skipSources);
  }
  for(const relation of snapshot.relations.values()){
    const type=schema.getRelationType(relation.typeId)!;
    checkFieldReferences(snapshot,'relation',relation,type.fields??[],!options.skipSources);
    for(const semantic of relation.mailuoSemantics?.items??[]){
      const semanticType=schema.getRelationType(semantic.relationTypeId);
      if(!semanticType)throw Error(`relation ${relation.id}: missing semantic relation type ${semantic.relationTypeId}`);
      if(!options.skipSources){
        const issues=sourceReferenceIssues(semantic.fields,semanticType.fields??[],snapshot.sources);
        if(issues.length)throw Error(`relation ${relation.id} semantic ${semantic.id}: ${issues.join('; ')}`);
      }
    }
  }
}
export class WorkspaceEditor {
  private state:WorkingState;private past:WorkingState[]=[];private future:WorkingState[]=[];
  private latestRevision:number;
  readonly history:RevisionEntry[]=[];
  constructor(snapshot:GraphSnapshot,schema:SchemaRegistry,private readonly options:{allowIncompleteRelations?:boolean}={}){
    this.latestRevision=checkedRevision(snapshot.revision);
    this.state={snapshot:cloneSnapshot(snapshot),schema:new SchemaRegistry(schema.toJSON())};
  }
  get snapshot(){return cloneSnapshot(this.state.snapshot);}
  get schema(){return new SchemaRegistry(this.state.schema.toJSON());}
  get canUndo(){return this.past.length>0;}
  get canRedo(){return this.future.length>0;}
  transact(operations:EditOperation[]):TransactionResult {
    if(!operations.length)throw Error('empty transaction');
    const draft:WorkingState={snapshot:cloneSnapshot(this.state.snapshot),schema:new SchemaRegistry(this.state.schema.toJSON())};
    const changed:string[]=[];
    for(const op of operations){
      if(op.type==='schema.migrate'){
        const {next,rename={},drop=[],defaults={}}=op.value;
        const current=draft.schema.getRecordType(next.id);
        if(!current)throw Error('cannot migrate absent type');
        if(next.version!==current.version+1)throw Error('migration must advance one schema version');
        const nextFieldIds=new Set(next.fields.map(f=>f.id));
        for(const key of Object.keys(defaults))if(!nextFieldIds.has(key))throw Error(`unknown migration default ${key}`);
        for(const field of current.fields)if(drop.includes(field.id)&&rename[field.id])throw Error(`field ${field.id} cannot be both renamed and dropped`);
        if(new Set(Object.values(rename)).size!==Object.values(rename).length)throw Error('migration rename collision');
        for(const [source,target] of Object.entries(rename)){
          if(!current.fields.some(f=>f.id===source)||!nextFieldIds.has(target))throw Error('invalid migration rename');
        }
        for(const id of drop)if(!current.fields.some(f=>f.id===id))throw Error(`unknown drop ${id}`);
        for(const field of current.fields){
          if(!nextFieldIds.has(field.id)&&rename[field.id]===undefined&&!drop.includes(field.id))throw Error(`field ${field.id} requires explicit drop or rename`);
        }
        draft.schema.registerRecordType(next);
        for(const [id,old] of draft.snapshot.records){
          if(old.typeId!==next.id)continue;
          const fields:Record<string,unknown>={};
          for(const [key,value] of Object.entries(old.fields)){
            if(drop.includes(key))continue;
            const dest=rename[key]??key;
            if(!nextFieldIds.has(dest))throw Error(`unmapped field ${key}`);
            if(Object.prototype.hasOwnProperty.call(fields,dest))throw Error(`conflicting destination field ${dest}`);
            fields[dest]=value;
          }
          for(const [key,value] of Object.entries(defaults))if(!Object.prototype.hasOwnProperty.call(fields,key))fields[key]=value;
          const updated=copy(old);updated.schemaVersion=next.version;updated.fields=fields;updated.revision=(old.revision??0)+1;
          if(old.mailuoFieldSources!==undefined){
            const links=readFieldSources(old.mailuoFieldSources,current.fields);
            if(!links)throw Error('字段文献关联包含无法识别的数据，无法安全迁移');
            links.fields=links.fields.filter(item=>!drop.includes(item.fieldId)).map(item=>({...item,fieldId:rename[item.fieldId]??item.fieldId}));
            if(new Set(links.fields.map(item=>item.fieldId)).size!==links.fields.length)throw Error('字段文献关联迁移目标冲突');
            updated.mailuoFieldSources=links;
          }
          draft.snapshot.records.set(id,updated);changed.push(id);
        }
        changed.push(`schema:${next.id}`);continue;
      }
      if(op.type==='schema.relation.publish'){draft.schema.registerRelationType(op.value);changed.push(`relation-schema:${op.value.id}`);continue;}
      if(op.type==='schema.publish'){
        const existing=draft.schema.getRecordType(op.value.id);
        if(existing){const preview=draft.schema.previewTypeUpgrade(op.value,[...draft.snapshot.records.values()]);
          if(preview.affected.length)throw Error('schema upgrade requires explicit migration for existing records');}
        draft.schema.registerRecordType(op.value);changed.push(`schema:${op.value.id}`);continue;
      }
      if(op.type==='record.upsert'){
        const old=draft.snapshot.records.get(op.value.id);
        if(op.expectedRevision!==undefined&&(old?.revision??0)!==op.expectedRevision)throw Error('stale record revision');
        const value=copy(op.value);value.revision=(old?.revision??0)+1;
        if(old?.mailuoFieldSources!==undefined&&!Object.hasOwn(value,'mailuoFieldSources'))value.mailuoFieldSources=copy(old.mailuoFieldSources);
        const validation=draft.schema.validateRecord(value);if(!validation.ok)throw Error(validation.errors.join('; '));
        draft.snapshot.records.set(value.id,value);changed.push(value.id);
      }else if(op.type==='record.delete'){
        const old=draft.snapshot.records.get(op.id);if(!old)throw Error('missing record');
        if(op.expectedRevision!==undefined&&(old.revision??0)!==op.expectedRevision)throw Error('stale record revision');
        const referringRelations=[...draft.snapshot.relations.values()].filter(relation=>Object.values(relation.roles).some(ids=>ids.includes(op.id)));
        if(referringRelations.length)throw Error(`record referenced by relation ${referringRelations.map(relation=>relation.id).join(', ')}`);
        draft.snapshot.records.delete(op.id);changed.push(op.id);
      }else if(op.type==='relation.upsert'){
        const old=draft.snapshot.relations.get(op.value.id);
        if(op.expectedRevision!==undefined&&(old?.revision??0)!==op.expectedRevision)throw Error('stale relation revision');
        if(this.options.allowIncompleteRelations&&op.value.mailuoRelationCompletion&&!old?.mailuoRelationCompletion){
          if(!old)throw Error('an incomplete relation must originate in an existing relation');
          const deleted=new Set(operations.filter((item):item is Extract<EditOperation,{type:'record.delete'}>=>item.type==='record.delete').map(item=>item.id));
          if(!deleted.size||![...deleted].some(id=>Object.values(old.roles).some(ids=>ids.includes(id))))
            throw Error('an incomplete relation requires deletion of one of its participants');
          const expected=Object.fromEntries(Object.entries(old.roles).map(([role,ids])=>[role,ids.filter(id=>!deleted.has(id))]));
          const cleared=copy(old);
          for(const field of draft.schema.getRelationType(old.typeId)?.fields??[])
            if(!field.required&&field.dataType==='record-reference'&&typeof cleared.fields[field.id]==='string'&&deleted.has(cleared.fields[field.id] as string))delete cleared.fields[field.id];
          const {roles:oldRoles,revision:oldRevision,mailuoRelationCompletion:oldCompletion,...oldRest}=cleared;
          const {roles:newRoles,revision:newRevision,mailuoRelationCompletion:newCompletion,...newRest}=op.value;
          if(JSON.stringify(expected)!==JSON.stringify(newRoles)||JSON.stringify(oldRest)!==JSON.stringify(newRest))
            throw Error('creating an incomplete relation may only remove the deleted participants');
        }
        if(this.options.allowIncompleteRelations&&old?.mailuoRelationCompletion&&op.value.mailuoRelationCompletion&&
          Array.isArray(old.mailuoRelationCompletion.missing)&&Array.isArray(op.value.mailuoRelationCompletion.missing)){
          const earlier=new Map(old.mailuoRelationCompletion.missing.map(item=>[item.role,item.actual]));
          const worsened=op.value.mailuoRelationCompletion.missing.some(item=>!earlier.has(item.role)||item.actual<earlier.get(item.role)!);
          if(worsened){
            const deleted=new Set(operations.filter((item):item is Extract<EditOperation,{type:'record.delete'}>=>item.type==='record.delete').map(item=>item.id));
            const expected=Object.fromEntries(Object.entries(old.roles).map(([role,ids])=>[role,ids.filter(id=>!deleted.has(id))]));
            const cleared=copy(old);
            for(const field of draft.schema.getRelationType(old.typeId)?.fields??[])
              if(!field.required&&field.dataType==='record-reference'&&typeof cleared.fields[field.id]==='string'&&deleted.has(cleared.fields[field.id] as string))delete cleared.fields[field.id];
            const {roles:oldRoles,revision:oldRevision,mailuoRelationCompletion:oldCompletion,...oldRest}=cleared;
            const {roles:newRoles,revision:newRevision,mailuoRelationCompletion:newCompletion,...newRest}=op.value;
            if(!deleted.size||JSON.stringify(expected)!==JSON.stringify(newRoles)||JSON.stringify(oldRest)!==JSON.stringify(newRest))
              throw Error('additional missing roles require deleting the affected participants');
          }
        }
        const value=copy(op.value);value.revision=(old?.revision??0)+1;
        draft.snapshot.relations.set(value.id,value);changed.push(value.id);
      }else if(op.type==='relation.semantic.upsert'){
        const relation=draft.snapshot.relations.get(op.relationId);
        if(!relation)throw Error('missing relation');
        if(op.expectedRevision!==undefined&&(relation.revision??0)!==op.expectedRevision)throw Error('stale relation revision');
        const semantic=copy(op.value);
        const type=draft.schema.getRelationType(semantic.relationTypeId);
        if(!type||type.version!==semantic.schemaVersion)throw Error('semantic relation type/version is unavailable');
        const key=relationEndpointUniquenessKey(relation);
        const semanticKey=relationEndpointUniquenessKey({id:relation.id,typeId:semantic.relationTypeId,
          schemaVersion:semantic.schemaVersion,roles:semantic.roles,fields:semantic.fields});
        if(!key||semanticKey!==key||!key.startsWith('["binary"'))
          throw Error('semantic assertion must describe the same direct endpoint pair');
        const validation=draft.schema.validateRelation({id:relation.id,typeId:semantic.relationTypeId,
          schemaVersion:semantic.schemaVersion,roles:semantic.roles,fields:semantic.fields},draft.snapshot.records,
          {allowIncomplete:this.options.allowIncompleteRelations});
        if(!validation.ok)throw Error(`semantic ${semantic.id}: ${validation.errors.join('; ')}`);
        const sourceIssues=sourceReferenceIssues(semantic.fields,type.fields??[],draft.snapshot.sources);
        if(sourceIssues.length)throw Error(`invalid or missing source for semantic ${semantic.id}: ${sourceIssues.join('; ')}`);
        const sourceIds=declaredSourceIds(semantic.fields,type.fields);
        semantic.sourceIds=[...new Set([...(semantic.sourceIds??[]),...sourceIds])].sort();
        const value=copy(relation);
        const existing=value.mailuoSemantics;
        const base:RelationSemantic={id:`legacy-relation:${relation.id}`,relationTypeId:relation.typeId,
          schemaVersion:relation.schemaVersion,roles:copy(relation.roles),fields:copy(relation.fields),
          sourceIds:declaredSourceIds(relation.fields,draft.schema.getRelationType(relation.typeId)?.fields??[]),
          ...(relation.legacy!==undefined?{legacy:copy(relation.legacy)}:{}),
          ...(relation.mailuoRelationCompletion!==undefined?{completion:copy(relation.mailuoRelationCompletion)}:{})};
        const items=existing?copy(existing.items):[base];
        const at=items.findIndex(item=>item.id===semantic.id);
        if(at>=0)items[at]=semantic;else items.push(semantic);
        value.mailuoSemantics={format:'mailuo-relation-semantics',version:1,items,
          sourceRelationIds:[...new Set([...(existing?.sourceRelationIds??[]),relation.id])].sort(),
          fusionSeed:existing?.fusionSeed??0};
        value.revision=(relation.revision??0)+1;
        draft.snapshot.relations.set(value.id,value);changed.push(value.id);
      }else if(op.type==='relation.semantic.remove'){
        const relation=draft.snapshot.relations.get(op.relationId);
        if(!relation)throw Error('missing relation');
        if(op.expectedRevision!==undefined&&(relation.revision??0)!==op.expectedRevision)throw Error('stale relation revision');
        if(!relation.mailuoSemantics)throw Error('relation has no semantic collection');
        const items=relation.mailuoSemantics.items.filter(item=>item.id!==op.semanticId);
        if(items.length===relation.mailuoSemantics.items.length)throw Error('semantic assertion not found');
        const value=copy(relation);
        value.mailuoSemantics={...copy(relation.mailuoSemantics),items};
        value.revision=(relation.revision??0)+1;
        draft.snapshot.relations.set(value.id,value);changed.push(value.id);
      }else if(op.type==='relation.copy-incomplete'){
        if(Object.keys(op).some(key=>!['type','sourceId','id','expectedRevision'].includes(key))||
          typeof op.sourceId!=='string'||!op.sourceId.trim()||typeof op.id!=='string'||!op.id.trim())
          throw Error('invalid incomplete relation copy');
        const source=draft.snapshot.relations.get(op.sourceId);
        if(!source)throw Error('missing source relation');
        if(draft.snapshot.relations.has(op.id))throw Error('duplicate relation ID');
        if(!this.options.allowIncompleteRelations||source.mailuoRelationCompletion?.format!=='mailuo-relation-completion'||
          source.mailuoRelationCompletion.version!==1||source.mailuoRelationCompletion.status!=='incomplete')
          throw Error('source relation is not a supported incomplete relation');
        if(op.expectedRevision!==undefined&&(source.revision??0)!==op.expectedRevision)throw Error('stale source relation revision');
        const value=copy(source);value.id=op.id;value.revision=1;
        draft.snapshot.relations.set(value.id,value);changed.push(value.id);
      }else if(op.type==='relation.delete'){
        const old=draft.snapshot.relations.get(op.id);if(!old)throw Error('missing relation');
        if(op.expectedRevision!==undefined&&(old.revision??0)!==op.expectedRevision)throw Error('stale relation revision');
        draft.snapshot.relations.delete(op.id);changed.push(op.id);
      }else if(op.type==='source.upsert'){
        draft.snapshot.sources.set(op.value.id,copy(op.value));changed.push(op.value.id);
      }
    }
    // Enforce one direct binary relation per unordered endpoint pair on writes. Legacy
    // duplicates remain importable so the explicit rebuild can migrate them without data loss.
    const touchedRelations=new Set(changed.filter(id=>draft.snapshot.relations.has(id)));
    const endpointOwners=new Map<string,string>();
    for(const relation of draft.snapshot.relations.values()){
      const key=relationEndpointUniquenessKey(relation);
      if(!key)continue;
      const owner=endpointOwners.get(key);
      if(owner&&(touchedRelations.has(owner)||touchedRelations.has(relation.id)))
        throw Error(`duplicate direct relation for endpoint pair: ${owner} and ${relation.id}; fuse semantic claims before editing`);
      if(!owner)endpointOwners.set(key,relation.id);
    }
    // Validate complete resulting graph, not intermediate operation order.
    for(const r of draft.snapshot.records.values()){const v=draft.schema.validateRecord(r);if(!v.ok)throw Error(`record ${r.id}: ${v.errors.join('; ')}`);}
    for(const r of draft.snapshot.relations.values()){
      const v=draft.schema.validateRelation(r,draft.snapshot.records,{allowIncomplete:this.options.allowIncompleteRelations});
      if(!v.ok)throw Error(`relation ${r.id}: ${v.errors.join('; ')}`);
      const semantics=r.mailuoSemantics;
      if(semantics!==undefined){
        if(semantics.format!=='mailuo-relation-semantics'||semantics.version!==1||!Array.isArray(semantics.items)||
          !Array.isArray(semantics.sourceRelationIds)||!Number.isSafeInteger(semantics.fusionSeed)||semantics.fusionSeed<0||semantics.fusionSeed>0xffffffff||
          !semantics.sourceRelationIds.includes(r.id)||new Set(semantics.sourceRelationIds).size!==semantics.sourceRelationIds.length)
          throw Error(`relation ${r.id}: invalid multi-semantic extension`);
        const semanticIds=new Set<string>();
        for(const item of semantics.items){
          if(!item||typeof item.id!=='string'||!item.id.trim()||semanticIds.has(item.id))throw Error(`relation ${r.id}: duplicate or invalid semantic ID`);
          semanticIds.add(item.id);
          if(item.sourceIds!==undefined&&(!Array.isArray(item.sourceIds)||item.sourceIds.some(id=>typeof id!=='string'||!id.trim())||
            new Set(item.sourceIds).size!==item.sourceIds.length||item.sourceIds.some(id=>!draft.snapshot.sources.has(id))))
            throw Error(`relation ${r.id} semantic ${item.id}: invalid or missing source IDs`);
          const type=draft.schema.getRelationType(item.relationTypeId);
          if(!type||type.version!==item.schemaVersion)throw Error(`relation ${r.id}: missing semantic relation schema ${item.relationTypeId}@${item.schemaVersion}`);
          const semantic={id:r.id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,roles:item.roles,fields:item.fields};
          const semanticValidation=draft.schema.validateRelation(semantic,draft.snapshot.records,{allowIncomplete:this.options.allowIncompleteRelations});
          if(!semanticValidation.ok)throw Error(`relation ${r.id} semantic ${item.id}: ${semanticValidation.errors.join('; ')}`);
        }
      }
    }
    validateGraphFieldReferences(draft.snapshot,draft.schema,{skipSources:true});
    for(const [id,record] of draft.snapshot.records){
      const previous=this.state.snapshot.records.get(id),type=draft.schema.getRecordType(record.typeId)!;
      if(record.mailuoFieldSources===undefined)continue;
      const links=readFieldSources(record.mailuoFieldSources,type.fields);
      if(!links){
        if(JSON.stringify(record.mailuoFieldSources)!==JSON.stringify(previous?.mailuoFieldSources))throw Error('字段文献关联包含无法识别的数据');
        continue;
      }
      const oldType=previous&&this.state.schema.getRecordType(previous.typeId);
      const old=previous&&oldType?readFieldSources(previous.mailuoFieldSources,oldType.fields):undefined;
      const migration=operations.find(op=>op.type==='schema.migrate'&&op.value.next.id===record.typeId);
      const rename=migration?.type==='schema.migrate'?migration.value.rename??{}:{};
      for(const item of links.fields)for(const sourceId of item.sourceIds){
        const existed=old?.fields.some(entry=>(rename[entry.fieldId]??entry.fieldId)===item.fieldId&&entry.sourceIds.includes(sourceId));
        if(!existed&&!draft.snapshot.sources.has(sourceId))throw Error(`找不到来源：${sourceId}`);
      }
    }
    // Existing unresolved source references do not block unrelated edits, but
    // every newly authored or changed source field must resolve in this batch.
    for(const kind of ['record','relation'] as const){
      const entries=kind==='record'?draft.snapshot.records:draft.snapshot.relations;
      for(const [id,r] of entries){
        const previous=kind==='record'?this.state.snapshot.records.get(id):this.state.snapshot.relations.get(id);
        const type=kind==='record'?draft.schema.getRecordType(r.typeId):draft.schema.getRelationType(r.typeId);
        const oldType=previous&&(kind==='record'?this.state.schema.getRecordType(previous.typeId):this.state.schema.getRelationType(previous.typeId));
        const fields=(type?.fields??[]).filter(field=>!!sourceReferenceKind(field)&&(!previous||previous.typeId!==r.typeId||
          oldType?.fields.find(old=>old.id===field.id)?.dataType!==field.dataType||
          JSON.stringify(previous.fields[field.id])!==JSON.stringify(r.fields[field.id])));
        const issues=sourceReferenceIssues(r.fields,fields,draft.snapshot.sources);
        if(issues.length)throw Error(`${kind} ${id}: ${issues.join('; ')}`);
      }
    }
    const revision=checkedRevision(this.latestRevision+1);
    this.past.push(this.state);this.future=[];draft.snapshot.revision=revision;this.state=draft;
    this.latestRevision=revision;
    this.history.push({id:`revision:${draft.snapshot.revision}`,revision:draft.snapshot.revision,commandType:operations.map(o=>o.type).join(','),changedIds:changed,at:new Date().toISOString()});
    return {revision:draft.snapshot.revision,changedIds:changed};
  }
  undo(){const prior=this.past.pop();if(!prior)return false;this.future.push(this.state);this.state=prior;return true;}
  redo(){const later=this.future.pop();if(!later)return false;this.past.push(this.state);this.state=later;return true;}
  checkpoint(){return {snapshot:this.snapshot,schema:this.schema.toJSON(),history:copy(this.history)};}
  /** Full offline session: retained undo/redo states remain restorable after reload. */
  exportSession(){
    const encode=(s:WorkingState)=>({schema:s.schema.toJSON(),records:[...s.snapshot.records.values()],relations:[...s.snapshot.relations.values()],sources:[...s.snapshot.sources.values()],revision:s.snapshot.revision});
    return {format:'mailuo-session',formatVersion:this.options.allowIncompleteRelations?2:1,current:encode(this.state),past:this.past.map(encode),future:this.future.map(encode),history:copy(this.history)};
  }
  static restoreSession(input:ReturnType<WorkspaceEditor['exportSession']>):WorkspaceEditor{
    if(input.format!=='mailuo-session'||![1,2].includes(input.formatVersion))throw Error('unsupported editing session');
    const allowIncompleteRelations=input.formatVersion===2;
    const decode=(s:typeof input.current):WorkingState=>{
      const unique=<T extends {id:string}>(values:T[]):Map<string,T>=>{const m=new Map<string,T>();for(const v of values){if(m.has(v.id))throw Error(`duplicate id ${v.id}`);m.set(v.id,copy(v));}return m;};
      const schema=new SchemaRegistry(s.schema),snapshot:GraphSnapshot={records:unique(s.records),relations:unique(s.relations),sources:unique(s.sources),revision:checkedRevision(s.revision)};
      for(const record of snapshot.records.values()){const v=schema.validateRecord(record);if(!v.ok)throw Error(`invalid restored record ${record.id}: ${v.errors.join('; ')}`);}
      for(const relation of snapshot.relations.values()){const v=schema.validateRelation(relation,snapshot.records,{allowIncomplete:allowIncompleteRelations});if(!v.ok)throw Error(`invalid restored relation ${relation.id}: ${v.errors.join('; ')}`);}
      return {schema,snapshot};
    };
    const current=decode(input.current);const editor=new WorkspaceEditor(current.snapshot,current.schema,{allowIncompleteRelations});
    editor.past=input.past.map(decode);editor.future=input.future.map(decode);
    for(const stack of [editor.past,editor.future]){
      for(const state of stack)editor.latestRevision=Math.max(editor.latestRevision,state.snapshot.revision);
    }
    for(const entry of input.history){
      editor.latestRevision=Math.max(editor.latestRevision,checkedRevision(entry.revision));
      editor.history.push(copy(entry));
    }
    return editor;
  }
}
