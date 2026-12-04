import {useEffect,useId,useState} from 'react';
import {describeLayerNameParts,describeLayerNames,initialLayerListState,observeLayerCount,setLayerListExpanded} from './AuthoringLayerListState';
import './AuthoringLayerList.css';

export type AuthoringLayer={id:string;name:string;visible:boolean};
export type AuthoringLayerContent={nodes:readonly {id:string;label:string}[];relations:readonly {id:string;label:string}[]};
export type AuthoringLayerListProps={
  layers:readonly AuthoringLayer[];
  currentLayerId:string|null;
  onSelect:(id:string,options:{additive:boolean})=>void;
  onToggleVisibility:(id:string,visible:boolean)=>void;
  onEditLayer:(id:string)=>void;
  onCreateRecord?:(id:string)=>void;
  createRecordDisabled?:boolean;
  /** Focus layer currently revealed by navigation even though its persisted `visible` is false. */
  revealedLayerId?:string|null;
  /** index is the requested zero-based final position in layers. */
  onReorderLayer:(id:string,index:number)=>void;
  selectionCounts?:ReadonlyMap<string,number>;
  selectedNodeDisplayIds?:ReadonlySet<string>;
  selectedRelationDisplayId?:string;
  contents?:ReadonlyMap<string,AuthoringLayerContent>;
  disabled?:boolean;
  draftPending?:boolean;
  docked?:boolean;
  onNode?:(displayId:string,additive:boolean)=>void;
  onRelation?:(displayId:string)=>void;
};

/** A controlled layer list. Remount it when switching to another view. */
export function AuthoringLayerList({layers,currentLayerId,onSelect,onToggleVisibility,onEditLayer,onCreateRecord,createRecordDisabled,revealedLayerId,onReorderLayer,selectionCounts,selectedNodeDisplayIds,selectedRelationDisplayId,contents,disabled,draftPending,docked=false,onNode,onRelation}:AuthoringLayerListProps){
  const [listState,setListState]=useState(()=>initialLayerListState(docked?Math.max(2,layers.length):layers.length));
  const [expandedContents,setExpandedContents]=useState(()=>new Set<string>());
  const panelId=useId();
  useEffect(()=>setListState(previous=>observeLayerCount(previous,layers.length)),[layers.length]);
  const names=describeLayerNames(layers);
  const parts=describeLayerNameParts(layers);

  return <aside className={`authoring-layer-list${listState.expanded?' is-expanded':''}`} aria-label="图层列表">
    <button type="button" className="authoring-layer-list__bookmark" aria-expanded={listState.expanded} aria-controls={panelId}
      aria-label={listState.expanded?'收起图层列表':`展开图层列表，共 ${layers.length} 层`}
      onClick={()=>setListState(previous=>setLayerListExpanded(previous,!previous.expanded))}>
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>
      </svg>
      <span>图层</span><span className="authoring-layer-list__count">{layers.length}</span>
      <span className="authoring-layer-list__chevron" aria-hidden="true">{listState.expanded?'‹':'›'}</span>
    </button>
    <div id={panelId} className="authoring-layer-list__panel" hidden={!listState.expanded}>
      {draftPending&&<p className="authoring-layer-list__draft-note" role="status">未生效输入会随图层切换保留，回到原层后可继续。</p>}
      {layers.length===0?<p className="authoring-layer-list__empty">还没有图层</p>:
        <ol className="authoring-layer-list__items">{layers.map((layer,index)=>{
          const name=names[index]!;
          const isCurrent=layer.id===currentLayerId;
          const creationVisible=layer.visible||layer.id===revealedLayerId;
          return <li key={layer.id} className={`authoring-layer-list__item${isCurrent?' is-current':''}`}>
            <div className="authoring-layer-list__heading">
            <div className="authoring-layer-list__row">
              <button type="button" className="authoring-layer-list__select" aria-label={`选择「${name}」`}
                aria-pressed={isCurrent} disabled={disabled} title={name} onClick={event=>{if(event.detail<2)onSelect(layer.id,{additive:event.ctrlKey||event.metaKey});}} onDoubleClick={()=>onEditLayer(layer.id)}>
                <span className="authoring-layer-list__name-row"><span className="authoring-layer-list__name">{parts[index]!.name}</span>
                  {parts[index]!.ordinal&&<span className="authoring-layer-list__ordinal">{parts[index]!.ordinal}</span>}</span>
                {isCurrent&&<span className="authoring-layer-list__current">当前编辑层</span>}
                {!!selectionCounts?.get(layer.id)&&<span className="authoring-layer-list__selected">已选 {selectionCounts.get(layer.id)} 个节点</span>}
              </button>
              <button type="button" className="authoring-layer-list__visibility"
                aria-label={`${layer.visible?'隐藏':'显示'}「${name}」`} aria-pressed={layer.visible} disabled={disabled} title={`${layer.visible?'隐藏':'显示'}此图层`}
                onClick={()=>onToggleVisibility(layer.id,!layer.visible)}>
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/>
                  {!layer.visible&&<path d="M4 4 20 20"/>}
                </svg><span>{layer.visible?'隐藏':'显示'}</span>
              </button>
            </div>
            <div className="authoring-layer-list__actions">
              <button type="button" className="authoring-layer-list__edit" aria-label={`编辑「${name}」的名称和定义`}
                disabled={disabled} onClick={()=>onEditLayer(layer.id)}>编辑名称和定义</button>
              <div className="authoring-layer-list__order">
                <button type="button" aria-label={`上移「${name}」`} title="上移" disabled={disabled||index===0}
                  onClick={()=>onReorderLayer(layer.id,index-1)}>↑</button>
                <button type="button" aria-label={`下移「${name}」`} title="下移" disabled={disabled||index===layers.length-1}
                  onClick={()=>onReorderLayer(layer.id,index+1)}>↓</button>
              </div>
            </div>
            {onCreateRecord&&<button type="button" className="authoring-layer-list__create-record" aria-label={`在「${name}」新建对象`}
              disabled={disabled||createRecordDisabled||!creationVisible} title={creationVisible?undefined:'请先显示此图层'}
              onClick={()=>onCreateRecord(layer.id)}>在此层新建对象</button>}
            {contents&&
              <button type="button" className="authoring-layer-list__contents-toggle"
                aria-label={`${expandedContents.has(layer.id)?'收起':'查看'}「${name}」的节点和关系`}
                aria-expanded={expandedContents.has(layer.id)} onClick={()=>setExpandedContents(previous=>{
                  const next=new Set(previous);if(next.has(layer.id))next.delete(layer.id);else next.add(layer.id);return next;
                })}>
                {expandedContents.has(layer.id)?'收起内容':'查看内容'} · {contents.get(layer.id)?.nodes.length??0} 个节点 · {contents.get(layer.id)?.relations.length??0} 条关系
              </button>
            }
            </div>
            {contents&&<>
              {expandedContents.has(layer.id)&&<section className="authoring-layer-list__contents" role="region" aria-label={`「${name}」的节点和关系`}>
                <strong>节点</strong>
                {contents.get(layer.id)?.nodes.length?<ul>{contents.get(layer.id)!.nodes.map(node=><li key={node.id}>{onNode?<button type="button" aria-pressed={!!selectedNodeDisplayIds?.has(node.id)} disabled={disabled} onClick={event=>onNode(node.id,event.ctrlKey||event.metaKey)}>{node.label}</button>:node.label}</li>)}</ul>:<p>没有节点</p>}
                <strong>关系</strong>
                {contents.get(layer.id)?.relations.length?<ul>{contents.get(layer.id)!.relations.map(relation=><li key={relation.id}>{onRelation?<button type="button" aria-pressed={selectedRelationDisplayId===relation.id} disabled={disabled} onClick={()=>onRelation(relation.id)}>{relation.label}</button>:relation.label}</li>)}</ul>:<p>没有关系</p>}
              </section>}
            </>}
          </li>;
        })}</ol>}
    </div>
  </aside>;
}
