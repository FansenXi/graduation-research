import type {EditActivity} from './edit-activity';
import {EditButton,GuardedButton} from './EditButton';
import {useEffect,useId,useRef,useState} from 'react';
import {describeLayerNameParts,describeLayerNames,initialLayerListState,observeLayerCount,setLayerListExpanded} from './AuthoringLayerListState';
import {useDismissiblePopup} from './use-dismissible-popup';
import './AuthoringLayerList.css';

export type AuthoringLayer={id:string;name:string;visible:boolean};
export type AuthoringLayerContent={nodes:readonly {id:string;label:string}[];relations:readonly {id:string;label:string}[]};
export type AuthoringLayerListProps={
  layers:readonly AuthoringLayer[];
  currentLayerId:string|null;
  onSelect:(id:string,options:{additive:boolean})=>void;
  onToggleVisibility:(id:string,visible:boolean)=>void|Promise<void>;
  onEditLayer:(id:string)=>void;
  onCreateRecord?:(id:string)=>void;
  createRecordDisabled?:boolean;
  /** Focus layer currently revealed by navigation even though its persisted `visible` is false. */
  revealedLayerId?:string|null;
  temporaryLayers?:ReadonlySet<string>;
  focusedDisplayIdsByLayer?:ReadonlyMap<string,ReadonlySet<string>>;
  preview?:boolean;
  onReadLayer?:(id:string)=>void;
  onExitTemporary?:(id:string)=>void;
  /** index is the requested zero-based final position in layers. */
  onReorderLayer:(id:string,index:number)=>void;
  selectionCounts?:ReadonlyMap<string,number>;
  selectedNodeDisplayIds?:ReadonlySet<string>;
  selectedRelationDisplayId?:string;
  contents?:ReadonlyMap<string,AuthoringLayerContent>;
  blockedBy?:EditActivity;
  disabled?:boolean;
  /** A docked layer editor owns the selection, but does not own visibility. */
  lockSelection?:boolean;
  draftPending?:boolean;
  docked?:boolean;
  onNode?:(displayId:string,additive:boolean,center:boolean)=>void;
  onRelation?:(displayId:string)=>void;
};

/** A controlled layer list. Remount it when switching to another view. */
export function AuthoringLayerList({layers,currentLayerId,onSelect,onToggleVisibility,onEditLayer,onCreateRecord,createRecordDisabled,revealedLayerId,
  temporaryLayers,focusedDisplayIdsByLayer,preview,onReadLayer,onExitTemporary,onReorderLayer,selectionCounts,selectedNodeDisplayIds,selectedRelationDisplayId,contents,disabled:blocked,lockSelection,blockedBy,draftPending,docked=false,onNode,onRelation}:AuthoringLayerListProps){
  const disabled=blocked||lockSelection;
  const [listState,setListState]=useState(()=>initialLayerListState(docked?Math.max(2,layers.length):layers.length));
  const [expandedContents,setExpandedContents]=useState(()=>new Set<string>());
  const [openMenu,setOpenMenu]=useState<string>();
  const panelId=useId();
  const menuAnchor=useRef<HTMLButtonElement>(null);
  const menuRef=useDismissiblePopup<HTMLDivElement>(!!openMenu,()=>setOpenMenu(undefined),menuAnchor,'menu');
  useEffect(()=>setListState(previous=>observeLayerCount(previous,layers.length)),[layers.length]);
  useEffect(()=>{if(preview||!layers.some(layer=>layer.id===openMenu))setOpenMenu(undefined);},[preview,layers,openMenu]);
  function reorder(id:string,index:number){
    // The menu item will unmount. Its anchor stays visible and belongs to
    // this same layer after reordering or rejecting the operation.
    menuAnchor.current?.focus({preventScroll:true});
    setOpenMenu(undefined);
    onReorderLayer(id,index);
  }
  const names=describeLayerNames(layers);
  const parts=describeLayerNameParts(layers);

  return <aside className={`authoring-layer-list${listState.expanded?' is-expanded':''}`} aria-label="图层列表">
    <button type="button" className="authoring-layer-list__header" aria-expanded={listState.expanded} aria-controls={panelId}
      aria-label={listState.expanded?'收起图层列表':`展开图层列表，共 ${layers.length} 层`}
      onClick={()=>setListState(previous=>setLayerListExpanded(previous,!previous.expanded))}>
      <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>
      </svg>
      <span className="authoring-layer-list__title">图层</span>
      <span className="authoring-layer-list__count">{layers.length}</span>
      <span className="authoring-layer-list__chevron" aria-hidden="true">{listState.expanded?'‹':'›'}</span>
    </button>
    <div id={panelId} className="authoring-layer-list__panel" hidden={!listState.expanded}>
      {draftPending&&<p className="authoring-layer-list__draft-note" role="status">未生效输入会随图层切换保留。</p>}
      {layers.length===0?<p className="authoring-layer-list__empty">还没有图层</p>:
        <ol className="authoring-layer-list__items">{layers.map((layer,index)=>{
          const name=names[index]!;
          const isCurrent=layer.id===currentLayerId;
          const temporary=temporaryLayers?.has(layer.id);
          const focused=focusedDisplayIdsByLayer?.get(layer.id)?.size;
          const shown=preview&&focused!==undefined?focused>0:layer.visible||temporary;
          const eye=<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/>
            {!shown&&<path d="M4 4 20 20"/>}
          </svg>;
          const creationVisible=layer.visible||layer.id===revealedLayerId;
          const content=contents?.get(layer.id);
          const nodes=content?.nodes.length??0,relations=content?.relations.length??0;
          const visible=focused??(shown?nodes:0);
          const counts=`${nodes} 个节点 · ${relations} 条关系${focused===undefined?'':` · 当前显示 ${focused} 个节点`}`;
          const visibility=`共 ${nodes} 个节点，当前显示 ${visible} 个`;
          const selected=selectionCounts?.get(layer.id)??0;
          const open=expandedContents.has(layer.id);
          const menuOpen=!preview&&openMenu===layer.id;
          const nameRow=<span className="authoring-layer-list__name-row">
            <span className="authoring-layer-list__name">{parts[index]!.name}</span>
            {parts[index]!.ordinal&&<span className="authoring-layer-list__ordinal">{parts[index]!.ordinal}</span>}
          </span>;
          return <li key={layer.id} className={`authoring-layer-list__item${isCurrent?' is-current':''}`}>
            <div className={preview?'authoring-layer-list__preview-row':'authoring-layer-list__row'}>
              <button type="button" className="authoring-layer-list__disclosure"
                aria-label={contents?`${open?'收起':'展开'}「${name}」的内容`:`「${name}」没有可展开内容`}
                aria-expanded={contents?open:undefined} disabled={!contents}
                onClick={()=>setExpandedContents(previous=>{
                  const next=new Set(previous);if(next.has(layer.id))next.delete(layer.id);else next.add(layer.id);return next;
                })}>
                {contents?(open?'▾':'▸'):'·'}
              </button>
              {preview&&<button type="button" className="authoring-layer-list__preview"
                aria-label={`查看「${name}」图层`} aria-current={isCurrent?true:undefined}
                aria-description={contents?visibility:undefined} disabled={disabled||!onReadLayer||!nodes}
                onClick={()=>onReadLayer?.(layer.id)}>
                {nameRow}
                <span className="authoring-layer-list__shown" data-visible={!!shown} title={contents?visibility:undefined}>
                  {contents&&(visible===nodes?nodes:`${visible}/${nodes}`)}
                  <svg aria-hidden="true" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M2 8h11m-5-5 5 5-5 5"/>
                  </svg>
                </span>
              </button>}
              {!preview&&<>
                <button type="button" className="authoring-layer-list__select" aria-label={`选择「${name}」`}
                  aria-pressed={isCurrent} disabled={disabled} title={name} aria-description={[isCurrent?'当前工作图层':'选择为工作图层',contents?counts:undefined].filter(Boolean).join(' · ')}
                  onClick={event=>{if(event.detail<2)onSelect(layer.id,{additive:event.ctrlKey||event.metaKey});}} onDoubleClick={()=>onEditLayer(layer.id)}>
                  {nameRow}
                  {isCurrent&&<span className="authoring-layer-list__current">当前</span>}
                  {selected>0&&<span className="authoring-layer-list__selected">已选 {selected}</span>}
                  {contents&&nodes===0&&relations===0&&<span className="authoring-layer-list__empty-badge">空</span>}
                  {contents&&<span className="authoring-layer-list__size" title={counts}>
                    <svg aria-hidden="true" width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
                      <path d="M6 1 10.5 3.5v5L6 11 1.5 8.5v-5Z"/>
                    </svg>{nodes}
                  </span>}
                </button>
                {temporary?<span aria-hidden="true" className="authoring-layer-list__visibility is-temporary">{eye}</span>:
                <EditButton blockedBy={blockedBy} type="button" className="authoring-layer-list__visibility"
                  aria-label={`${layer.visible?'隐藏':'显示'}「${name}」`} aria-pressed={layer.visible} disabled={blocked} title={`编辑时${layer.visible?'隐藏':'显示'}此图层`}
                  onAction={()=>onToggleVisibility(layer.id,!layer.visible)}>{eye}</EditButton>}
                <GuardedButton blockedBy={blockedBy} control={layer} type="button" className="authoring-layer-list__more" aria-label={`「${name}」的更多操作`}
                  aria-haspopup="menu" aria-expanded={menuOpen} disabled={disabled} ref={menuOpen?menuAnchor:undefined}
                  onClick={()=>setOpenMenu(menuOpen?undefined:layer.id)}>···</GuardedButton>
              </>}
            </div>
            {!preview&&temporary&&<div className="authoring-layer-list__temporary">
              <span>临时显示</span>
              <EditButton blockedBy={blockedBy} type="button" disabled={disabled||!onExitTemporary} aria-label={`保留显示「${name}」`}
                onAction={()=>onToggleVisibility(layer.id,true)}>保留显示</EditButton>
              <GuardedButton blockedBy={blockedBy} type="button" disabled={!onExitTemporary} aria-label={`退出临时显示「${name}」`}
                onClick={()=>onExitTemporary?.(layer.id)}>退出</GuardedButton>
            </div>}
            {menuOpen&&<div className="authoring-layer-list__menu" role="menu" aria-label={`「${name}」的操作`} ref={menuRef}>
              <button type="button" role="menuitem" onClick={()=>{setOpenMenu(undefined);onEditLayer(layer.id);}}>编辑图层</button>
              <button type="button" role="menuitem" disabled={disabled||index===0} onClick={()=>reorder(layer.id,index-1)}>上移</button>
              <button type="button" role="menuitem" disabled={disabled||index===layers.length-1} onClick={()=>reorder(layer.id,index+1)}>下移</button>
              {onCreateRecord&&<button type="button" role="menuitem" disabled={disabled||createRecordDisabled||!creationVisible}
                title={creationVisible?undefined:'请先显示此图层'}
                onClick={()=>{setOpenMenu(undefined);onCreateRecord(layer.id);}}>在此层新建对象</button>}
            </div>}
            {contents&&open&&<section className="authoring-layer-list__contents" role="region" aria-label={`「${name}」的节点和关系`}>
              <strong>节点 · {nodes}</strong>
              {nodes?<ul>{content!.nodes.map(node=><li key={node.id}>{onNode?<button type="button" aria-pressed={!!selectedNodeDisplayIds?.has(node.id)} disabled={disabled} onClick={event=>{
                const additive=event.ctrlKey||event.metaKey;
                if(event.detail>1&&additive)return;
                // Activation from the keyboard or assistive technology has
                // no click count. Keep the direct way to reach this display.
                onNode(node.id,!preview&&additive,!additive&&(event.detail===0||event.detail===2));
              }}>{node.label}</button>:node.label}</li>)}</ul>:<p>没有节点</p>}
              <strong>关系 · {relations}</strong>
              {relations?<ul>{content!.relations.map(relation=><li key={relation.id}>{onRelation?<button type="button" aria-pressed={selectedRelationDisplayId===relation.id} disabled={disabled} onClick={()=>onRelation(relation.id)}>{relation.label}</button>:relation.label}</li>)}</ul>:<p>没有关系</p>}
            </section>}
          </li>;
        })}</ol>}
    </div>
  </aside>;
}
