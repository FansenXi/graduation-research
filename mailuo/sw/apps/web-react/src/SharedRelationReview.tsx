import type {DraftValue,RelationDraftChoice,RelationDraftDifference,RelationDraftPlan} from '../../../packages/workspace-commands/src/index.js';

type Props={
  revision:number;
  plan:RelationDraftPlan;
  choices:readonly RelationDraftChoice[];
  onChoose:(difference:RelationDraftDifference,use:RelationDraftChoice['use'])=>void;
  onApply:()=>void;
  saving:boolean;
};

function display(value:DraftValue):string{
  if(!value.present)return '未填写';
  if(Array.isArray(value.value)&&value.value.every(item=>typeof item==='string'))return value.value.length?value.value.join('、'):'空列表';
  if(typeof value.value==='string')return value.value||'空文本';
  return JSON.stringify(value.value)??'未填写';
}

export function SharedRelationReview({revision,plan,choices,onChoose,onApply,saving}:Props){
  if(plan.status==='unavailable')return <p role="alert">{plan.reason==='deleted'
    ?'共享工作区中的关系已移除，草稿仍可复制。':'共享工作区中的关系类型已变化，草稿仍可复制。'}</p>;

  const hasChoice=(item:RelationDraftDifference)=>choices.find(choice=>choice.group===item.group&&choice.key===item.key);
  const hasUnresolved=plan.status==='conflict'&&plan.unresolved.some(item=>!hasChoice(item));
  return <section className="shared-relation-review" aria-label="对照关系修改">
    <h2>对照第 {revision} 版</h2>
    {plan.differences.map(item=><fieldset key={JSON.stringify([item.group,item.key])}>
      <legend>{item.group==='roles'?'角色':'字段'} · {item.key}</legend>
      <dl><div><dt>共同基线</dt><dd>{display(item.baseline)}</dd></div>
        <div><dt>已提交</dt><dd>{display(item.latest)}</dd></div>
        <div><dt>当前草稿</dt><dd>{display(item.draft)}</dd></div>
      </dl>
      {item.conflict&&<label>采用内容<select value={hasChoice(item)?.use??''}
        onChange={event=>{
          const value=event.target.value;
          if(value==='latest'||value==='draft')onChoose(item,value);
        }}>
        <option value="" disabled>选择一项</option><option value="latest">已提交</option><option value="draft">当前草稿</option>
      </select></label>}
    </fieldset>)}
    <button type="button" className="primary" disabled={saving||hasUnresolved} onClick={onApply}>重新应用并提交</button>
  </section>;
}
