import {semanticGeometry} from '../authored-edge-semantics.js';
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {SpatialWorkspaceProps, QualityTier, SpatialHandle} from './contracts.js';
import {buildSpatialAdapter} from './spatial-adapter.js';
import {SpatialCanvas} from './interaction/SpatialCanvas.js';
import {useMotionConfig,useReducedMotion} from './motion-config.js';
import type {SpatialAdapterResult} from './contracts.js';
import {buildAuthoredCanvasEdgeStyles,resolveAuthoredEdgePaint} from '../authored-edge-styles.js';
import {authoredNodeLabel,authoredNodeLabelStage} from '../authored-node-styles.js';

/**
 * Three-dimensional workspace shell: owns adapter composition and retryable rendering faults.
 * Camera / gesture / WebGL details live in `interaction/` and `scene/`.
 */
export function SpatialWorkspace(props:SpatialWorkspaceProps){
  // The first useful scene never waits for a scheduled task. When the
  // editor opens empty, let the project controls commit and paint first.
  const [mounted,setMounted]=useState(()=>!props.dormant);
  // Keep the committed scene and its camera alive while another view is laid out.
  // The parent blocks interaction and covers the old view during this handoff.
  const committedProps=useRef<SpatialWorkspaceProps|undefined>(undefined);
  useLayoutEffect(()=>{if(!props.projectionPending)committedProps.current=props;},[props]);
  useEffect(()=>{
    if(mounted)return;
    if(!props.dormant){setMounted(true);return;}
    if(!window.requestIdleCallback)return;
    const id=window.requestIdleCallback(()=>setMounted(true));
    return ()=>window.cancelIdleCallback(id);
  },[mounted,props.dormant]);
  if(!mounted&&props.dormant)return null;
  const previous=committedProps.current;
  const changingView=props.projectionPending&&previous&&previous.viewScopeId!==props.viewScopeId;
  return <WorkspaceScene {...(changingView?{...previous,projectionPending:true}:props)}/>;
}

function WorkspaceScene(props:SpatialWorkspaceProps){
  const motion=useMotionConfig();
  const reducedMotion=useReducedMotion();
  const [attempt,setAttempt]=useState(0);
  const qualityTier:QualityTier='lite';
  const [fallback,setFallback]=useState<string|null>(null);
  const previousError=useRef<string|null>(null);
  const handleRef=useRef<SpatialHandle|null>(null);
  const previousAdapter=useRef<{scope:string|undefined;value:SpatialAdapterResult}|undefined>(undefined);
  const relationIds=useMemo(()=>new Set(props.relations.map(relation=>relation.id)),[props.relations]);

  // A registry owns all style targets, including temporarily hidden edges.
  // Without one, the unprepared view, records and relations are the inputs.
  const registry=props.authoredRegistry;
  const authoredStyles=useMemo(()=>{
    if(!props.authoredProjection)return undefined;
    try{return {value:registry?resolveAuthoredEdgePaint(registry,props.roleName):
      buildAuthoredCanvasEdgeStyles(props.view,props.records,props.relations,props.roleName)};}
    catch(error){return {error:String(error)};}
  },[registry?.projection??props.view,registry?.styles??props.records,registry?undefined:props.relations,props.roleName,!!props.authoredProjection]);

  // Authored geometry bypasses scale-based graph projection. Its adapter
  // only consumes zoom at the label threshold. The rig and overlays still
  // receive the exact value on every change.
  const detailAt=.8;
  const adapterZoom=props.authoredProjection?props.semanticZoom>=detailAt:props.semanticZoom;
  const outcome=useMemo<{adapter:SpatialAdapterResult|null;error:string|null}>(()=>{
    // Keep the same WebGL canvas mounted while a new projection is prepared. The parent
    // hides and disables it during this interval, and never reuses it for another scope.
    const previous=previousAdapter.current;
    if(props.projectionPending)return {
      adapter:previous&&previous.scope===props.viewScopeId?previous.value:null,
      error:previousError.current,
    };
    try{
      if(authoredStyles?.error)throw Error(`作者样式无法解析：${authoredStyles.error}`);
      const result=buildSpatialAdapter({
        view:props.view,
        organization:props.organization,
        graph:props.graph,
        authoredProjection:props.authoredProjection,
        records:props.records,
        relations:props.relations,
        selectedId:props.selectedId,
        focusLayerId:props.focusLayerId,
        level:props.level,
        semanticZoom:props.semanticZoom,
        presentation:props.presentation,
      });
      if(result.authoredLayers){
        result.editAttention=props.editAttention;
        if(!authoredStyles?.value)throw Error('作者图层缺少可解析的关系样式');
        result.semanticGeometry=semanticGeometry(result.projection.edges,authoredStyles.value.styles,props.relations,props.relationTypeName,
          props.readingContext?props.presentation?.fieldRoles.label:undefined);
        result.authoredEdgeStyles=result.semanticGeometry?.styles??authoredStyles.value.styles;
        result.authoredNodeStyles=props.authoredNodeStyles;
        if(props.authoredNodeStyles){
          const counts=new Map<string,number>();
          for(const node of result.projection.nodes)if(node.entityId)counts.set(node.entityId,(counts.get(node.entityId)??0)+1);
          for(const node of result.projection.nodes){
            const style=props.authoredNodeStyles.get(node.renderId),label=result.labels.get(node.renderId);
            if(!style||!label||!node.entityId)continue;
            const rawName=result.recordLabel(node.entityId),title=props.records.get(node.entityId)?.fields.title;
            const name=rawName&&rawName!==node.entityId?rawName:
              typeof title==='string'&&title.trim()?title.trim():'未命名记录';
            const layerName=(counts.get(node.entityId)??0)>1?result.layers.find(layer=>layer.id===node.layerId)?.label:undefined;
            // The 3D rig's overview is 0.52; its distance limit can keep a small scene below 1.35.
            const stage=authoredNodeLabelStage(props.semanticZoom,node.renderId,props.selectedNodeRenderId,detailAt);
            result.labels.set(node.renderId,{...label,label:authoredNodeLabel(style,stage,name,layerName)});
          }
        }
        if(authoredStyles.value.status==='occupied')result.warnings.push('视图包含无法识别的作者样式，当前使用默认线条');
        if(authoredStyles.value.warning)result.warnings.push(authoredStyles.value.warning);
      }
      return {adapter:result,error:null};
    }catch(error){
      return {adapter:null,error:String(error)};
    }
  },[props.viewScopeId,props.projectionPending,props.view,props.presentation,props.organization,props.graph,props.authoredProjection,props.authoredNodeStyles,props.selectedNodeRenderId,props.editAttention,props.records,props.relations,props.selectedId,props.focusLayerId,props.level,adapterZoom,props.relationTypeName,!!props.readingContext,authoredStyles,attempt]);

  const {adapter,error:adapterError}=outcome;
  // Only committed results may serve as the placeholder for a later pending
  // projection. Updating state during render caused an extra render even when
  // a successful build merely cleared an already-empty error.
  useLayoutEffect(()=>{
    if(props.projectionPending)return;
    previousError.current=adapterError;
    if(adapter)previousAdapter.current={scope:props.viewScopeId,value:adapter};
  },[adapter,adapterError,props.projectionPending,props.viewScopeId]);

  // The real renderer reports initialization failure through CanvasErrorBoundary.
  // A second context on a throwaway canvas cannot guarantee that this one works.
  const onFallback=useCallback((reason:string)=>{
    setFallback(reason);
    props.onFallback(reason);
  },[props]);

  const retry=()=>{setFallback(null);previousError.current=null;setAttempt(value=>value+1);};

  if(props.dormant&&(adapterError||fallback||!adapter))return null;
  if(adapterError){
    return <div className="spatial-fallback" data-spatial-fallback="adapter" role="alert">
      <p>三维画布暂不可用</p>
      <button type="button" className="primary" onClick={retry}>重试</button>
    </div>;
  }

  if(fallback){
    return <div className="spatial-fallback" data-spatial-fallback="webgl" role="alert">
      <p>三维画布暂不可用</p>
      <button type="button" className="primary" onClick={retry}>重试</button>
    </div>;
  }

  if(!adapter){
    return <div className="loading">正在构建三维知识空间…</div>;
  }

  return <div className="spatial-workspace" data-quality={qualityTier}>
    <SpatialCanvas key={attempt} dormant={props.dormant} preparingFirstRecord={props.preparingFirstRecord}
      projectionPending={props.projectionPending}
      viewId={props.view.id}
      viewScopeId={props.viewScopeId}
      dragPreview={props.dragPreview}
      authoredUnitScale={props.authoredUnitScale}
      temporaryNavigation={props.temporaryNavigation}
      adapter={adapter}
      showNodeContentAction={props.showNodeContentAction}
      contentRecordIds={props.contentRecordIds}
      recordAppearances={props.recordAppearances}
      onOpenNodeContent={props.projectionPending?undefined:props.onOpenNodeContent}
      selectedNodeRenderId={props.selectedNodeRenderId}
      selectedNodeRenderIds={props.selectedNodeRenderIds}
      searchMatchRenderIds={props.searchMatchRenderIds}
      focusLayerId={props.focusLayerId}
      focusContextRenderIds={props.focusContextRenderIds}
      readingContext={props.readingContext}
      highlightedRenderId={props.highlightedRenderId}
      onHighlightDisplay={props.projectionPending?undefined:props.onHighlightDisplay}
      onReadingLink={props.projectionPending?undefined:props.onReadingLink}
      selectedId={props.selectedId}
      hoveredId={null}
      level={props.level}
      semanticZoom={props.semanticZoom}
      inspectorOpen={props.inspectorOpen}
      inspectorSide={props.inspectorSide}
      qualityTier={qualityTier}
      reducedMotion={reducedMotion}
      motion={motion}
      handleRef={props.controls??handleRef}
      onReady={props.onReady}
      resolveMacroTarget={props.resolveMacroTarget}
      contextEntryId={props.contextEntryId}
      onSelect={props.onSelect}
      displayPick={props.displayPick}
      placement={props.placement}
      blankCreation={props.blankCreation}
      nodeDrag={props.nodeDrag}
      selectedRelationId={props.selectedRelationId}
      selectedRelationRenderId={props.selectedRelationRenderId}
      relationIds={relationIds}
      onSelectRelation={props.onSelectRelation}
      suppressDoubleSelectNavigation={props.suppressDoubleSelectNavigation}
      onSemanticZoom={props.onSemanticZoom}
      onLayerZoomInput={props.onLayerZoomInput}
      onLevelChange={props.onLevelChange}
      onStats={props.onStats}
      visibleCount={props.graph.nodes.filter(node=>node.entityId).length}
      hiddenCount={props.graph.hiddenCount??0}
      warningCount={authoredStyles?.value?.warningCount||adapter.warnings.length}
      onFallback={onFallback}
    />
  </div>;
}
