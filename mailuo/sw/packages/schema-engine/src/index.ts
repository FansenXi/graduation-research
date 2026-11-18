import type {DomainSchema,RecordEntity,RelationEntity,ValidationResult,FieldDefinition,TypeDefinition,RelationTypeDefinition,PresentationBag} from '../../core-model/src/index.js';
const known=new Set(['string','text','number','boolean','date-range','enum','record-reference','source-reference','array','object','quantity']);
const validId=(id:string)=>/^[a-zA-Z][\w.:-]*$/.test(id);
function validField(f:FieldDefinition):string[]{const e:string[]=[];if(!validId(f.id))e.push(`invalid field id ${f.id}`);if(!known.has(f.dataType))e.push(`unknown field type ${f.dataType}`);return e;}
function fieldErrors(f:FieldDefinition,value:unknown):string[]{
  const p=f.id;if(value===undefined||value===null||value==='')return f.required?[`${p}: required`]:[];
  const t=f.dataType;
  const check=(ok:boolean,reason:string)=>ok?[]:[`${p}: ${reason}`];
  if(t==='string'||t==='text'||t==='record-reference'||t==='source-reference'||t==='enum'){
    const errs=check(typeof value==='string','expected string');if(errs.length)return errs;
    const s=value as string;
    if(f.validation?.minLength!==undefined&&s.length<f.validation.minLength)return [`${p}: too short`];
    if(f.validation?.choices&&!f.validation.choices.includes(s))return [`${p}: value not in choices`];
    return [];
  }
  if(t==='number')return check(typeof value==='number'&&Number.isFinite(value)&&(f.validation?.min===undefined||value>=f.validation.min)&&(f.validation?.max===undefined||value<=f.validation.max),'invalid number or range');
  if(t==='boolean')return check(typeof value==='boolean','expected boolean');
  if(t==='array')return check(Array.isArray(value),'expected array');
  if(t==='object')return check(typeof value==='object'&&!Array.isArray(value)&&value!==null,'expected object');
  if(t==='quantity')return check(typeof value==='object'&&value!==null&&Number.isFinite((value as {value?:number}).value)&&typeof (value as {unit?:unknown}).unit==='string'&&Boolean((value as {unit?:string}).unit),'expected {value:number,unit:string}');
  if(t==='date-range'){
    const v=value as {start?:unknown;end?:unknown};
    return check(typeof value==='object'&&value!==null&&!Array.isArray(value)&&v.start!==undefined&&v.end!==undefined&&
      (typeof v.start==='number'||typeof v.start==='string')&&(typeof v.end==='number'||typeof v.end==='string')&&
      (typeof v.start===typeof v.end&&v.start<=v.end),'expected ordered {start,end}');
  }
  return [];
}
export class SchemaRegistry {
  private records=new Map<string,TypeDefinition>();private relations=new Map<string,RelationTypeDefinition>();
  /** Display semantics are an opaque schema-level bag here; presentation-engine owns validation. */
  private presentation:PresentationBag|undefined;
  constructor(schema?:DomainSchema){if(schema)this.load(schema);}
  load(schema:DomainSchema){
    if(schema.presentation!==undefined&&(typeof schema.presentation!=='object'||schema.presentation===null||Array.isArray(schema.presentation)))throw Error('schema.presentation must be an object');
    this.presentation=schema.presentation===undefined?undefined:structuredClone(schema.presentation);
    for(const t of schema.recordTypes)this.registerRecordType(t);for(const t of schema.relationTypes)this.registerRelationType(t);
  }
  registerRecordType(type:TypeDefinition){if(!validId(type.id)||!Number.isInteger(type.version)||type.version<1)throw Error('invalid record type identity');const ids=new Set<string>();for(const f of type.fields){const err=validField(f);if(err.length||ids.has(f.id))throw Error(`invalid field ${f.id}: ${err.join(';')} duplicate=${ids.has(f.id)}`);ids.add(f.id);}const previous=this.records.get(type.id);if(previous&&type.version<=previous.version)throw Error('schema version must increase');this.records.set(type.id,structuredClone(type));}
  registerRelationType(type:RelationTypeDefinition){
    if(!validId(type.id)||!Number.isInteger(type.version)||type.version<1)throw Error('invalid relation type identity');
    if(!type.roles||typeof type.roles!=='object'||Array.isArray(type.roles)||!Object.keys(type.roles).length)throw Error('relation roles must be a role-to-constraint object');
    for(const [role,rule] of Object.entries(type.roles)){
      if(!validId(role)||!rule||typeof rule!=='object'||Array.isArray(rule)||!Number.isInteger(rule.min)||rule.min<0||
        (rule.max!==undefined&&(!Number.isInteger(rule.max)||rule.max<rule.min))||
        (rule.allowedTypes!==undefined&&(!Array.isArray(rule.allowedTypes)||!rule.allowedTypes.every(validId))))
        throw Error(`invalid relation role constraint: ${role}`);
    }
    const ids=new Set<string>();for(const f of type.fields??[]){const err=validField(f);if(err.length||ids.has(f.id))throw Error(`invalid relation field ${f.id}`);ids.add(f.id);}
    const previous=this.relations.get(type.id);if(previous&&type.version<=previous.version)throw Error('schema version must increase');
    this.relations.set(type.id,structuredClone(type));
  }
  getRecordType(id:string){const v=this.records.get(id);return v?structuredClone(v):undefined;}
  getRelationType(id:string){const v=this.relations.get(id);return v?structuredClone(v):undefined;}
  listRecordTypes(){return [...this.records.values()].map(x=>structuredClone(x));}
  toJSON():DomainSchema{
    const schema:DomainSchema={recordTypes:this.listRecordTypes(),relationTypes:[...this.relations.values()].map(x=>structuredClone(x))};
    if(this.presentation!==undefined)schema.presentation=structuredClone(this.presentation);
    return schema;
  }
  validateRecord(record:RecordEntity):ValidationResult{
    const t=this.records.get(record.typeId);if(!t)return {ok:false,errors:[`unknown record type ${record.typeId}`]};
    const errors:string[]=[];if(record.schemaVersion!==t.version)errors.push('schema version mismatch');
    for(const f of t.fields)errors.push(...fieldErrors(f,record.fields[f.id]));
    const allowed=new Set(t.fields.map(f=>f.id));
    for(const id of Object.keys(record.fields))if(!allowed.has(id))errors.push(`undeclared field ${id}`);
    return {ok:!errors.length,errors};
  }
  validateRelation(rel:RelationEntity,records:ReadonlyMap<string,RecordEntity>):ValidationResult{
    const type=this.relations.get(rel.typeId);if(!type)return {ok:false,errors:[`unknown relation type ${rel.typeId}`]};
    const errors:string[]=[];if(rel.schemaVersion!==type.version)errors.push('schema version mismatch');
    for(const [role,rule] of Object.entries(type.roles)){
      const ids=rel.roles[role]??[];
      if(ids.length<rule.min||(rule.max!==undefined&&ids.length>rule.max))errors.push(`${role}: wrong cardinality`);
      for(const id of ids){const item=records.get(id);if(!item)errors.push(`${role}: dangling ref ${id}`);else if(rule.allowedTypes?.length&&!rule.allowedTypes.includes(item.typeId))errors.push(`${role}: wrong endpoint type ${item.typeId}`);}
    }
    for(const role of Object.keys(rel.roles))if(!type.roles[role])errors.push(`unexpected role ${role}`);
    for(const f of type.fields??[])errors.push(...fieldErrors(f,rel.fields[f.id]));
    const allowed=new Set((type.fields??[]).map(f=>f.id));
    for(const id of Object.keys(rel.fields))if(!allowed.has(id))errors.push(`undeclared relation field ${id}`);
    return {ok:!errors.length,errors};
  }
  previewTypeUpgrade(type:TypeDefinition,existing:readonly RecordEntity[]){const previous=this.records.get(type.id);return {from:previous?.version??null,to:type.version,affected:existing.filter(r=>r.typeId===type.id).map(r=>r.id),removedFields:(previous?.fields??[]).filter(f=>!type.fields.some(x=>x.id===f.id)).map(f=>f.id)};}
}
