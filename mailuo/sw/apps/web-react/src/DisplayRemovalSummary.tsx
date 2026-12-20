import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,ViewDefinition} from '../../../packages/core-model/src/index.js';
import type {ProjectDisplayDeletionPreview,ProjectRecordDeletionPreview} from './project-service';
import {detachedTopics,outsideChildren} from './topic-impact';

function DetachedTopics({nodes,names}:{nodes:readonly AuthoredViewNodeDisplay[];names:ReadonlyMap<string,string>}){
  if(!nodes.length)return null;
  const titles=nodes.map(n=>names.get(n.entityId)??'未命名主题');
  return <>
    <p>{nodes.length} 个子主题将成为独立主题。</p>
    {titles.length<=5?<p>{titles.join('、')}</p>:
      <details><summary>保留的子主题</summary><p>{titles.join('、')}</p></details>}
  </>;
}

export function RecordTopicImpact({views,previews,names}:{
  views:readonly ViewDefinition[];previews:Parameters<typeof detachedTopics>[1];names:ReadonlyMap<string,string>;
}){
  return <DetachedTopics nodes={detachedTopics(views,previews)} names={names}/>;
}

export function RecordRelationImpact({preview,details,names}:{
  preview:ProjectRecordDeletionPreview;names?:Record<string,string>;
  details?:Record<string,{label:string;removedRoles:string[];missingRoles:string[]}>;
}){
  const removed=preview.relations.filter(item=>item.action==='delete');
  const updated=preview.relations.filter(item=>item.action==='update');
  const participants=(nodes:readonly {id:string}[])=>nodes.map(node=>names?.[node.id]??'找不到原节点').join('、')||'无其他参与者';
  return <>
    {!!removed.length&&<>
      <p>将删除 {removed.length} 条二元关系</p>
      <ul>{removed.map(item=><li key={item.relationId}>
        {details?.[item.relationId]?.label??'未命名关系'} · {participants(item.remainingParticipants)}
      </li>)}</ul>
    </>}
    {!!updated.length&&<>
      <p>将保留并更新 {updated.length} 条多角色关系</p>
      <ul>{updated.map(item=>{
        const info=details?.[item.relationId];
        return <li key={item.relationId}>
          {info?.label??'未命名关系'} · 移除{info?.removedRoles.join('、')}，保留{participants(item.remainingParticipants)}。
          {!!info?.missingRoles.length&&<> {info.missingRoles.join('、')}需要补全。</>}
        </li>;
      })}</ul>
    </>}
    {!!preview.relatedNodes.length&&<p>保留其他参与者 {participants(preview.relatedNodes)}</p>}
  </>;
}

export function DisplayRemovalSummary({impact,config,names}:{
  impact:ProjectDisplayDeletionPreview;config?:AuthoredDisplayConfig;names:ReadonlyMap<string,string>;
}){
  const removed=new Set(impact.nodes.map(n=>n.id));
  const remaining=new Set(config?.nodeDisplays.filter(node=>!removed.has(node.id)).map(node=>node.entityId));
  const lastDisplays=config&&new Set(impact.nodes.filter(node=>!remaining.has(node.entityId)).map(node=>node.entityId)).size;
  const children=config?outsideChildren(config,removed):[];
  const changes=[
    [impact.displays.length,'处无剩余分支的关系显示'],
    [impact.branches.length,'条关系分支'],
    [impact.transitions.length,'组层间对应'],
    [impact.nodeStyles,'项节点局部样式'],
    [impact.edgeStyles,'项关系显示样式'],
    [impact.branchStyles,'项分支样式'],
  ] as const;
  const details=changes.filter(([count])=>count>0).map(([count,unit])=>count+' '+unit);
  return <>
    <p>项目保留记录和关系，其他位置的节点仍可使用。</p>
    {!!lastDisplays&&<p>移除后，{lastDisplays} 条记录在当前视图中将没有节点显示。可在搜索结果中重新引用。</p>}
    <DetachedTopics nodes={children} names={names}/>
    {!!details.length&&<p>同时移除{details.join('、')}。</p>}
  </>;
}
