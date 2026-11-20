import type {DraftValue,RelationDraftChoice,RelationDraftDifference,RelationDraftPlan} from '../../../packages/workspace-commands/src/index.js';
import type {RelationTypeDefinition} from '../../../packages/core-model/src/index.js';

type Props={
  revision:number;
  plan:RelationDraftPlan;
  choices:readonly RelationDraftChoice[];
  onChoose:(difference:RelationDraftDifference,use:RelationDraftChoice['use'])=>void;
  onApply:()=>void;
  saving:boolean;
  type?:RelationTypeDefinition;
  recordName:(id:string)=>string;
  sourceName:(id:string)=>string;
};

function display(value:DraftValue,nameOf?:((id:string)=>string)):string{
  if(!value.present)return '未填写';
  if(Array.isArray(value.value)&&value.value.every(item=>typeof item==='string'))return value.value.length?(nameOf?value.value.map(nameOf):value.value).join('、'):'空列表';
  if(typeof value.value==='string')return value.value?(nameOf?nameOf(value.value):value.value):'空文本';
  return JSON.stringify(value.value)??'未填写';
}

export function SharedRelationReview({revision,plan,choices,onChoose,onApply,saving,type,recordName,sourceName}:Props){
  if(plan.status==='unavailable')return <p role="alert">{plan.reason==='deleted'
    ?'共享工作区中的关系已移除，草稿仍可复制。':'共享工作区中的关系类型已变化，草稿仍可复制。'}</p>;

  const hasChoice=(item:RelationDraftDifference)=>choices.find(choice=>choice.group===item.group&&choice.key===item.key);
  const hasUnresolved=plan.status==='conflict'&&plan.unresolved.some(item=>!hasChoice(item));
  return <section className="shared-relation-review" aria-label="对照关系修改">
    <h2>对照第 {revision} 版</h2>
    {plan.differences.map(item=>{
      const role=item.group==='roles';
      const field=role?undefined:type?.fields?.find(definition=>definition.id===item.key);
      const label=role?type?.roles[item.key]?.label??(item.key==='source'?'起点':item.key==='target'?'终点':item.key):field?.label??item.key;
      const nameOf=role||field?.dataType==='record-reference'?recordName:field?.dataType==='source-reference'?sourceName:undefined;
      return <fieldset key={JSON.stringify([item.group,item.key])}>
      <legend>{role?'角色':'字段'} · {label}</legend>
      <dl><div><dt>共同基线</dt><dd>{display(item.baseline,nameOf)}</dd></div>
        <div><dt>已提交</dt><dd>{display(item.latest,nameOf)}</dd></div>
        <div><dt>当前草稿</dt><dd>{display(item.draft,nameOf)}</dd></div>
      </dl>
      {item.conflict&&<label>采用内容<select value={hasChoice(item)?.use??''}
        onChange={event=>{
          const value=event.target.value;
          if(value==='latest'||value==='draft')onChoose(item,value);
        }}>
        <option value="" disabled>选择一项</option><option value="latest">已提交</option><option value="draft">当前草稿</option>
      </select></label>}
    </fieldset>;
    })}
    <button type="button" className="primary" disabled={saving||hasUnresolved} onClick={onApply}>重新应用并提交</button>
  </section>;
}
