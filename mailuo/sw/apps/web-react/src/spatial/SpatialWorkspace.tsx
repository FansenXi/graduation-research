import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import type {SpatialWorkspaceProps, FrameStats, QualityTier, SpatialHandle} from './contracts.js';
import {buildSpatialAdapter} from './spatial-adapter.js';
import {SpatialCanvas} from './interaction/SpatialCanvas.js';
import {useMotionConfig,useReducedMotion} from './motion-config.js';
import {defaultQualityTier, qualitySettings, readForcedQuality, shouldDowngrade, webglSupport} from './quality.js';
import type {SpatialAdapterResult} from './contracts.js';
import {buildAuthoredCanvasEdgeStyles} from '../authored-edge-styles.js';
import {authoredNodeLabel,authoredNodeLabelStage} from '../authored-node-styles.js';

/** Layer label comes from view policy (`view.spatial.layers`), not from renderer copy. */
function layerLabel(adapter:SpatialAdapterResult,level:string):string{
  if(adapter.authoredLayers)return adapter.layers.filter(layer=>layer.weightTarget>0).map(layer=>layer.label??layer.id).join('、')||'图层已隐藏';
  const layer=adapter.spatialConfig.layers.find(candidate=>candidate.semanticLevel===level)??adapter.spatialConfig.layers[0];
  return layer?.label??level;
}

/**
 * Three-dimensional workspace shell: owns quality tiering, adapter composition and the 2D
 * fallback. Camera / gesture / WebGL details live in `interaction/` and `scene/`.
 */
export function SpatialWorkspace(props:SpatialWorkspaceProps){
  const motion=useMotionConfig();
  const reducedMotion=useReducedMotion();
  const webgl=useMemo(()=>webglSupport(),[]);
  const forcedTier=useMemo(()=>readForcedQuality(),[]);
  const [qualityTier,setQualityTier]=useState<QualityTier>(()=>defaultQualityTier({reducedMotion,forced:forcedTier,...webgl}));
  const [fallback,setFallback]=useState<string|null>(null);
  const [adapterError,setAdapterError]=useState<string|null>(null);
  const [stats,setStats]=useState<FrameStats|null>(null);
  const handleRef=useRef<SpatialHandle|null>(null);
  const relationIds=useMemo(()=>new Set(props.relations.map(relation=>relation.id)),[props.relations]);

  const quality=useMemo(()=>qualitySettings(qualityTier,typeof window==='undefined'?1:window.devicePixelRatio||1),[qualityTier]);

  // Styles can change independently of the prepared geometry; never re-run layout just to render them.
  const authoredStyles=useMemo(()=>{
    if(!props.authoredProjection)return undefined;
    try{return {value:buildAuthoredCanvasEdgeStyles(props.view,props.records,props.relations,props.roleName)};}
    catch(error){return {error:String(error)};}
  },[props.view,props.records,props.relations,props.roleName,!!props.authoredProjection]);

  const adapter=useMemo(()=>{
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
        level:props.level,
        semanticZoom:props.semanticZoom,
        presentation:props.presentation,
      });
      if(result.authoredLayers){
        if(!authoredStyles?.value)throw Error('作者图层缺少可解析的关系样式');
        result.authoredEdgeStyles=authoredStyles.value.styles;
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
            const stage=authoredNodeLabelStage(props.semanticZoom,node.renderId,props.selectedNodeRenderId,.8);
            result.labels.set(node.renderId,{...label,label:authoredNodeLabel(style,stage,name,layerName)});
          }
        }
        if(authoredStyles.value.status==='occupied')result.warnings.push('视图包含无法识别的作者样式，当前使用默认线条');
        if(authoredStyles.value.issues)result.warnings.push(`${authoredStyles.value.issues} 项作者样式目标需要检查`);
      }
      setAdapterError(null);
      return result;
    }catch(error){
      setAdapterError(String(error));
      return null;
    }
  },[props.view,props.presentation,props.organization,props.graph,props.authoredProjection,props.authoredNodeStyles,props.selectedNodeRenderId,props.records,props.relations,props.selectedId,props.level,props.semanticZoom,authoredStyles]);


  useEffect(()=>{
    if(!webgl.webgl)setFallback('当前浏览器没有可用的 WebGL 上下文');
  },[webgl]);

  const onFallback=useCallback((reason:string)=>{
    setFallback(reason);
    props.onFallback(reason);
  },[props]);

  const qualityWatchRef=useRef({startedAt:typeof performance!=='undefined'?performance.now():0,badWindows:0});
  const onStats=useCallback((next:FrameStats)=>{
    setStats(next);
    props.onStats?.(next);
    if(forcedTier||qualityTier==='2d')return;
    // A tier change is only justified by a *sustained* overload: the first seconds include shader
    // compilation, dof warm-up and label layout, which would otherwise demote good hardware.
    const watch=qualityWatchRef.current;
    const elapsed=performance.now()-watch.startedAt;
    if(elapsed<3000)return;
    const overloaded=next.frames>=60&&next.p95>26&&next.fps<52;
    watch.badWindows=overloaded?watch.badWindows+1:0;
    if(watch.badWindows<3)return;
    watch.badWindows=0;
    const downgrade=shouldDowngrade(qualityTier,next);
    if(downgrade)setQualityTier(downgrade);
  },[forcedTier,qualityTier,props]);

  if(adapterError){
    return <div className="spatial-fallback" data-spatial-fallback="adapter" role="alert">
      <p>三维视图无法装载：{adapterError}</p>
      <button type="button" className="primary" onClick={()=>props.onFallback(adapterError)}>切换到二维模式</button>
    </div>;
  }

  if(fallback||!webgl.webgl){
    return <div className="spatial-fallback" data-spatial-fallback="webgl" role="alert">
      <p>三维渲染不可用：{fallback??'WebGL 不可用'}。知识浏览、选择与编辑可继续在二维模式完成。</p>
      <button type="button" className="primary" onClick={()=>props.onFallback(fallback??'WebGL 不可用')}>切换到二维模式</button>
    </div>;
  }

  if(!adapter){
    return <div className="loading">正在构建三维知识空间…</div>;
  }

  return <div className="spatial-workspace" data-quality={qualityTier}>
    <SpatialCanvas
      viewScopeId={props.viewScopeId}
      temporaryNavigation={props.temporaryNavigation}
      adapter={adapter}
      selectedNodeRenderId={props.selectedNodeRenderId}
      selectedNodeRenderIds={props.selectedNodeRenderIds}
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
      onQualityChange={setQualityTier}
      onStats={onStats}
      onFallback={onFallback}
    />
    <div className="spatial-meta" aria-hidden="true">
      <span>{layerLabel(adapter,props.level)}</span>
      <span>{adapter.projection.nodes.filter(node=>node.entityId).length} {adapter.authoredLayers?'个节点':'个对象'}</span>
      {stats&&<span>{stats.fps.toFixed(0)} fps</span>}
      <span>{qualityTier==='lite'?'精简渲染':'二维'}</span>
    </div>
    {adapter.warnings.length>0&&<div className="spatial-warnings" role="status">{adapter.warnings.slice(0,3).join('；')}</div>}
  </div>;
}
