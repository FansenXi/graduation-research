import type {RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {ReferenceSelect,type ReferenceOption} from './ReferenceSelect';

export function roleAction(count:number,max?:number){
  if(max===1&&count)return '更换';
  if(max!==undefined&&count>=max)return '已选满';
  return count?'添加':'选择';
}

interface Props {
  title:string;
  rule:RelationTypeDefinition['roles'][string];
  participants:readonly string[];
  options:readonly ReferenceOption[];
  name:(id:string)=>string;
  picking:boolean;
  onPick:()=>void;
  onAdd:(id:string)=>void;
  onRemove:(index:number)=>void;
}

/** A single participant is the value of the control. Render a separate list
 * only when the role can actually accumulate people. */
export function RelationRolePicker({title,rule,participants,options,name,picking,onPick,onAdd,onRemove}:Props){
  const count=participants.length,missing=rule.min-count;
  const single=rule.max===1&&count<=1;
  const current=single?participants[0]:undefined;
  const limit=rule.min===rule.max?' / '+rule.min:
    !rule.min?(rule.max===undefined?' · 可选':' · 最多 '+rule.max):
    rule.max===undefined?' · 至少 '+rule.min:' · 需 '+rule.min+'–'+rule.max;
  const action=roleAction(count,rule.max);
  const remove=(id:string,index:number)=><button type="button" className="zoom-chip"
    aria-label={'移除'+title+'「'+name(id)+'」'} onClick={()=>onRemove(index)}>移除</button>;
  return <section className="relation-role" aria-label={title+'参与者'}>
    <div className="relation-role-head">
      <h3>{title}</h3>
      <span role="status" aria-atomic="true">已选 {count}{limit}{missing>0&&<strong> · 缺 {missing}</strong>}</span>
      {current&&remove(current,0)}
    </div>
    <div className="relation-role-pick">
      <ReferenceSelect compact label={'选择'+title+'记录'} value={current??''}
        placeholder={current?'清除选择':action==='已选满'?action:action+title}
        options={single?options:options.filter(record=>!participants.includes(record.id))}
        onChange={id=>{if(id)onAdd(id);else if(current)onRemove(0);}}/>
      <button type="button" aria-label={'在画布选择：'+title} aria-pressed={picking}
        onClick={onPick}>{picking?'结束点选':'画布点选'}</button>
    </div>
    {!single&&count>0&&<ul className="relation-role-participants">{participants.map((id,index)=>
      <li key={JSON.stringify([id,index])}><span>{name(id)}</span>{remove(id,index)}</li>)}</ul>}
  </section>;
}
