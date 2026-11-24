import type {FieldDefinition} from '../../../packages/core-model/src/index.js';

export type EditableField=FieldDefinition&{key:number};
const fieldKinds=[['string','短文本'],['text','长文本'],['number','数字'],['boolean','是／否'],
  ['source-reference','来源引用'],['source-reference-list','多个来源引用'],['record-reference','记录引用']];

export function completeFields(fields:readonly EditableField[]):FieldDefinition[]{
  return fields.map(field=>{
    const {key,...definition}=field;
    const label=definition.label?.trim();
    if(!label)throw Error('请为每个字段填写名称。');
    return {...definition,label};
  });
}

export function FieldDefinitionEditor({title,addLabel,fields,onChange}:{
  title:string;addLabel:string;fields:EditableField[];onChange:(fields:EditableField[])=>void;
}){
  function update(key:number,patch:Partial<FieldDefinition>){
    onChange(fields.map(field=>field.key===key?{...field,...patch}:field));
  }
  return <fieldset className="relation-field-authoring">
    <legend>{title}</legend>
    {fields.map((field,index)=><fieldset key={field.key}>
      <legend>字段 {index+1}</legend>
      <label className="field">字段 {index+1} 名称<input value={field.label??''} onChange={event=>update(field.key,{label:event.target.value})}/></label>
      <label className="field">字段 {index+1} 类型<select value={field.dataType} onChange={event=>update(field.key,{dataType:event.target.value})}>
        {!fieldKinds.some(([value])=>value===field.dataType)&&<option value={field.dataType}>{field.dataType}</option>}
        {fieldKinds.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="relation-field-required"><input type="checkbox" checked={!!field.required} onChange={event=>update(field.key,{required:event.target.checked})}/>必填</label>
      <button type="button" className="zoom-chip" onClick={()=>onChange(fields.filter(item=>item.key!==field.key))}>移除此字段</button>
    </fieldset>)}
    <button type="button" className="zoom-chip" onClick={()=>onChange([...fields,{
      key:Math.max(-1,...fields.map(field=>field.key))+1,id:`field.${crypto.randomUUID()}`,label:'',dataType:'string',
    }])}>{addLabel}</button>
  </fieldset>;
}
