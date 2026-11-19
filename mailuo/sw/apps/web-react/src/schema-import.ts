import type {FieldDefinition, TypeDefinition} from '../../../packages/core-model/src/index.js';

const typeIdentity=/^[a-zA-Z][\w.:-]*$/;
const dialects=new Set([
  'https://json-schema.org/draft/2020-12/schema',
  'https://json-schema.org/draft/2019-09/schema',
  'http://json-schema.org/draft-07/schema',
  'https://json-schema.org/draft-07/schema',
]);
const fieldTypes=['string','number','boolean','array','object'] as const;
type ImportFieldType=(typeof fieldTypes)[number];
const rootKeywords=['$schema','$id','title','description','type','properties','required','additionalProperties'];
const fieldKeywords=['title','description','type','default'];

export interface SchemaImportPreview {
  label?:string;
  sourceId?:string;
  description?:string;
  fields:FieldDefinition[];
  fieldDescriptions:Map<string,string>;
  closesUnspecifiedProperties:boolean;
}

function object(value:unknown):value is Record<string,unknown>{
  return typeof value==='object'&&value!==null&&!Array.isArray(value);
}

function readObject(value:unknown,path:string):Record<string,unknown>{
  if(!object(value))throw Error(`${path} 必须是对象`);
  return value;
}

function checkKeywords(schema:Record<string,unknown>,allowed:readonly string[],path:string){
  for(const key of Object.keys(schema)){
    if(!allowed.includes(key))throw Error(`${path}[${JSON.stringify(key)}] 暂不支持`);
  }
}

function optionalString(schema:Record<string,unknown>,key:string,path:string):string|undefined{
  const value=schema[key];
  if(!Object.hasOwn(schema,key))return undefined;
  if(typeof value!=='string')throw Error(`${path}.${key} 必须是字符串`);
  return value;
}

function requiredFields(schema:Record<string,unknown>,properties:Record<string,unknown>):Set<string>{
  if(!Object.hasOwn(schema,'required'))return new Set();
  if(!Array.isArray(schema.required))throw Error('$.required 必须是字段名数组');
  const result=new Set<string>();
  schema.required.forEach((id:unknown,index:number)=>{
    const path=`$.required[${index}]`;
    if(typeof id!=='string'||!Object.hasOwn(properties,id))throw Error(`${path} 必须引用 properties 中已声明的字段`);
    if(result.has(id))throw Error(`${path} 重复声明字段 ${id}`);
    result.add(id);
  });
  return result;
}

function numericBound(schema:Record<string,unknown>,key:string,path:string):number|undefined{
  if(!Object.hasOwn(schema,key))return undefined;
  const value=schema[key];
  if(typeof value!=='number'||!Number.isFinite(value))throw Error(`${path}.${key} 必须是有限数字`);
  return value;
}

function stringChoices(value:unknown,path:string):string[]{
  if(!Array.isArray(value)||!value.length||!value.every(item=>typeof item==='string'&&item.trim().length>0)){
    throw Error(`${path}.enum 必须包含可选择的非空字符串`);
  }
  if(new Set(value).size!==value.length)throw Error(`${path}.enum 包含重复值`);
  return value;
}

function finiteJson(value:unknown):boolean{
  if(Array.isArray(value))return value.every(finiteJson);
  if(object(value))return Object.values(value).every(finiteJson);
  return value===null||typeof value==='string'||typeof value==='boolean'||
    (typeof value==='number'&&Number.isFinite(value));
}

function checkDefault(value:unknown,field:FieldDefinition,type:ImportFieldType,path:string){
  const matches=type==='array'?Array.isArray(value):type==='object'?object(value):typeof value===type;
  if(!matches||!finiteJson(value)||(typeof value==='string'&&!value.trim())){
    throw Error(`${path}.default 与字段类型或可用值不符`);
  }
  const constraints=field.validation;
  if(constraints?.choices&&!constraints.choices.includes(value))throw Error(`${path}.default 不在 enum 中`);
  if(typeof value==='number'&&((constraints?.min!==undefined&&value<constraints.min)||
    (constraints?.max!==undefined&&value>constraints.max))){
    throw Error(`${path}.default 超出数值范围`);
  }
}

/** Import a schema only when every validation keyword has an editor representation. */
export function readSchemaImport(value:unknown):SchemaImportPreview{
  const schema=readObject(value,'$');
  checkKeywords(schema,rootKeywords,'$');
  const dialect=optionalString(schema,'$schema','$');
  if(dialect!==undefined&&!dialects.has(dialect.replace(/#$/,'')))throw Error('$.$schema 指定了暂不支持的规范版本');
  if(schema.type!=='object')throw Error('$.type 只支持 object');
  if(Object.hasOwn(schema,'additionalProperties')&&schema.additionalProperties!==false){
    throw Error('$.additionalProperties 只支持 false。编辑器的记录仅接收已声明字段');
  }
  const properties=readObject(schema.properties,'$.properties');
  const required=requiredFields(schema,properties);
  const fieldDescriptions=new Map<string,string>();
  const fields=Object.entries(properties).map(([id,input]):FieldDefinition=>{
    const path=`$.properties[${JSON.stringify(id)}]`;
    if(!typeIdentity.test(id))throw Error(`${path} 的字段 ID 须以字母开头，可包含字母、数字、下划线、点、冒号和连字符`);
    const definition=readObject(input,path);
    const type=fieldTypes.find(candidate=>candidate===definition.type);
    if(!type)throw Error(`${path}.type 只支持 string、number、boolean、array、object`);
    const keywords=type==='number'?['minimum','maximum']:type==='string'?['enum']:[];
    checkKeywords(definition,[...fieldKeywords,...keywords],path);
    const label=optionalString(definition,'title',path);
    const description=optionalString(definition,'description',path);
    if(description)fieldDescriptions.set(id,description);
    const field:FieldDefinition={id,label:label||id,dataType:type};
    if(required.has(id))field.required=true;
    if(type==='number'){
      const min=numericBound(definition,'minimum',path),max=numericBound(definition,'maximum',path);
      if(min!==undefined&&max!==undefined&&min>max)throw Error(`${path} 的 minimum 大于 maximum`);
      if(min!==undefined||max!==undefined)field.validation={min,max};
    }
    if(type==='string'&&Object.hasOwn(definition,'enum')){
      field.dataType='enum';
      field.validation={choices:stringChoices(definition.enum,path)};
    }
    if(Object.hasOwn(definition,'default')){
      checkDefault(definition.default,field,type,path);
      field.defaultValue=definition.default;
    }
    return field;
  });
  return {
    label:optionalString(schema,'title','$'),
    sourceId:optionalString(schema,'$id','$'),
    description:optionalString(schema,'description','$'),
    fields,fieldDescriptions,
    closesUnspecifiedProperties:!Object.hasOwn(schema,'additionalProperties'),
  };
}

export function schemaImportType(preview:SchemaImportPreview,typeId:string):TypeDefinition{
  const id=typeId.trim();
  if(!typeIdentity.test(id))throw Error('类型 ID 须以字母开头，可包含字母、数字、下划线、点、冒号和连字符');
  return {id,version:1,label:preview.label||id,fields:preview.fields};
}
