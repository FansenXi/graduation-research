import {useEffect,useId,useState} from 'react';
import {describeLayerNameParts,describeLayerNames,initialLayerListState,observeLayerCount,setLayerListExpanded} from './AuthoringLayerListState';
import './AuthoringLayerList.css';

export type AuthoringLayer={id:string;name:string;visible:boolean};
export type AuthoringLayerListProps={
  layers:readonly AuthoringLayer[];
  currentLayerId:string|null;
  onSelect:(id:string,options:{additive:boolean})=>void;
  onToggleVisibility:(id:string,visible:boolean)=>void;
  onEditLayer:(id:string)=>void;
  /** index is the requested zero-based final position in layers. */
  onReorderLayer:(id:string,index:number)=>void;
  selectionCounts?:ReadonlyMap<string,number>;
};

/** A controlled layer list. Remount it when switching to another view. */
export function AuthoringLayerList({layers,currentLayerId,onSelect,onToggleVisibility,onEditLayer,onReorderLayer,selectionCounts}:AuthoringLayerListProps){
  const [listState,setListState]=useState(()=>initialLayerListState(layers.length));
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
      {layers.length===0?<p className="authoring-layer-list__empty">还没有图层</p>:
        <ol className="authoring-layer-list__items">{layers.map((layer,index)=>{
          const name=names[index]!;
          const isCurrent=layer.id===currentLayerId;
          return <li key={layer.id} className={`authoring-layer-list__item${isCurrent?' is-current':''}`}>
            <div className="authoring-layer-list__row">
              <button type="button" className="authoring-layer-list__select" aria-label={`选择「${name}」`}
                aria-pressed={isCurrent} title={name} onClick={event=>{if(event.detail<2)onSelect(layer.id,{additive:event.ctrlKey||event.metaKey});}} onDoubleClick={()=>onEditLayer(layer.id)}>
                <span className="authoring-layer-list__name-row"><span className="authoring-layer-list__name">{parts[index]!.name}</span>
                  {parts[index]!.ordinal&&<span className="authoring-layer-list__ordinal">{parts[index]!.ordinal}</span>}</span>
                {isCurrent&&<span className="authoring-layer-list__current">当前编辑层</span>}
                {!!selectionCounts?.get(layer.id)&&<span className="authoring-layer-list__selected">已选 {selectionCounts.get(layer.id)} 个节点</span>}
              </button>
              <button type="button" className="authoring-layer-list__visibility"
                aria-label={`${layer.visible?'隐藏':'显示'}「${name}」`} title={`${layer.visible?'隐藏':'显示'}此图层`}
                onClick={()=>onToggleVisibility(layer.id,!layer.visible)}>
                <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/>
                  {!layer.visible&&<path d="M4 4 20 20"/>}
                </svg><span>{layer.visible?'隐藏':'显示'}</span>
              </button>
            </div>
            <div className="authoring-layer-list__actions">
              <button type="button" className="authoring-layer-list__edit" aria-label={`编辑「${name}」的名称和定义`}
                onClick={()=>onEditLayer(layer.id)}>编辑名称和定义</button>
              <div className="authoring-layer-list__order">
                <button type="button" aria-label={`上移「${name}」`} title="上移" disabled={index===0}
                  onClick={()=>onReorderLayer(layer.id,index-1)}>↑</button>
                <button type="button" aria-label={`下移「${name}」`} title="下移" disabled={index===layers.length-1}
                  onClick={()=>onReorderLayer(layer.id,index+1)}>↓</button>
              </div>
            </div>
          </li>;
        })}</ol>}
    </div>
  </aside>;
}
