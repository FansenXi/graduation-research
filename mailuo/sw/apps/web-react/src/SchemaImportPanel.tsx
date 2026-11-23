import {useRef,useState} from 'react';
import type {ChangeEvent} from 'react';
import type {FieldDefinition,TypeDefinition} from '../../../packages/core-model/src/index.js';
import {readSchemaImport,schemaImportType,type SchemaImportPreview} from './schema-import';

interface Props {
  onPublish:(value:TypeDefinition)=>void|Promise<void>;
}

function fieldConstraints(field:FieldDefinition):string{
  const constraints=[field.dataType,field.required?'必填':'可选'];
  const validation=field.validation;
  if(validation?.min!==undefined)constraints.push(`最小值 ${validation.min}`);
  if(validation?.max!==undefined)constraints.push(`最大值 ${validation.max}`);
  if(validation?.choices)constraints.push(`选项 ${validation.choices.join('、')}`);
  if(Object.hasOwn(field,'defaultValue'))constraints.push(`默认值 ${JSON.stringify(field.defaultValue)}`);
  return constraints.join(' · ');
}

export function SchemaImportPanel({onPublish}:Props){
  const [input,setInput]=useState<{name:string;preview:SchemaImportPreview}>();
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  const [publishing,setPublishing]=useState(false);
  const request=useRef(0);

  async function readFile(event:ChangeEvent<HTMLInputElement>){
    const control=event.currentTarget;
    const file=control.files?.[0];
    control.value='';
    if(!file)return;
    const sequence=++request.current;
    setInput(undefined);
    setError('');
    setReading(true);
    try{
      const text=await file.text();
      let raw:unknown;
      try{raw=JSON.parse(text.replace(/^\uFEFF/,''));}
      catch{throw Error('文件不是有效的 JSON');}
      const preview=readSchemaImport(raw);
      if(sequence===request.current)setInput({name:file.name,preview});
    }catch(cause){
      if(sequence===request.current)setError(cause instanceof Error?cause.message:String(cause));
    }finally{
      if(sequence===request.current)setReading(false);
    }
  }

  async function publish(){
    if(!input||publishing)return;
    setPublishing(true);
    try{
      const value=schemaImportType(input.preview,`record.${crypto.randomUUID()}`);
      setError('');
      await onPublish(value);
    }catch(cause){
      setError(cause instanceof Error?cause.message:String(cause));
    }finally{setPublishing(false);}
  }

  return <fieldset>
    <legend>导入 JSON Schema</legend>
    <label className="field">选择 JSON Schema 文件
      <input type="file" accept=".json,application/json,application/schema+json" onChange={event=>void readFile(event)}/>
    </label>
    <p className="help">支持一个对象的字段定义、必填项、字符串枚举、数值上下界和默认值。数组和对象字段可保存 JSON 值。</p>
    {reading&&<p role="status">正在读取类型定义…</p>}
    {input&&<>
      <p><strong>{input.preview.label||input.name}</strong> · {input.preview.fields.length} 个字段</p>
      {input.preview.label&&<p className="help">{input.name}</p>}
      {(input.preview.description||input.preview.sourceId||input.preview.fieldDescriptions.size>0)
        &&<p className="help">源文件标识和说明在此预览。</p>}
      {input.preview.description&&<p>{input.preview.description}</p>}
      {input.preview.sourceId&&<p className="help">{input.preview.sourceId}</p>}
      {input.preview.fields.length>0&&<dl>
        {input.preview.fields.map(field=><div key={field.id}>
          <dt>{field.label===field.id?field.id:`${field.label}（${field.id}）`}</dt>
          <dd>{fieldConstraints(field)}
            {input.preview.fieldDescriptions.has(field.id)&&<p>{input.preview.fieldDescriptions.get(field.id)}</p>}
          </dd>
        </div>)}
      </dl>}
      {input.preview.closesUnspecifiedProperties&&<p className="help">导入后，记录只接收上面列出的字段。</p>}
      <p className="help">编辑器按未填写处理空值。</p>
      <button type="button" className="primary" disabled={publishing} onClick={()=>void publish()}>发布导入类型</button>
    </>}
    {error&&<p role="alert">{error}</p>}
  </fieldset>;
}
