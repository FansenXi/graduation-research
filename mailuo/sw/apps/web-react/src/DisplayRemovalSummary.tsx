import type {AuthoredDisplayConfig} from '../../../packages/core-model/src/index.js';
import type {ProjectDisplayDeletionPreview} from './project-service';

export function DisplayRemovalSummary({impact,config}:{
  impact:ProjectDisplayDeletionPreview;config?:AuthoredDisplayConfig;
}){
  const removed=new Set(impact.nodes.map(n=>n.id));
  const remaining=new Set(config?.nodeDisplays.filter(node=>!removed.has(node.id)).map(node=>node.entityId));
  const lastDisplays=config&&new Set(impact.nodes.filter(node=>!remaining.has(node.entityId)).map(node=>node.entityId)).size;
  const children=config?.nodeDisplays.filter(n=>n.mailuoParentDisplayId&&removed.has(n.mailuoParentDisplayId)&&!removed.has(n.id)).length;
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
    {!!children&&<p>{children} 个子主题将成为独立主题。</p>}
    {!!details.length&&<p>同时移除{details.join('、')}。</p>}
  </>;
}
