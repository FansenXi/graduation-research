import {useEffect,useMemo,useRef,useState} from 'react';
import type {ChangeEvent,PointerEvent as ReactPointerEvent} from 'react';
import type {CameraState} from '../../../packages/camera-engine/src/index.js';
import {CameraController,GestureController} from '../../../packages/camera-engine/src/index.js';
import {SemanticProjector,type SemanticConfig} from '../../../packages/projection-engine/src/semantic.js';
import {IncrementalLayout} from '../../../packages/layout-engine/src/index.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,FieldDefinition,RelationEntity,RecordEntity,TypeDefinition,RelationTypeDefinition,GraphProjection,ProjectedAuthoredBranch,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {WorkspaceEditor,type EditOperation} from '../../../packages/command-engine/src/index.js';
import {defaultNodeOperations,defaultRelationOperations,executeGraphBatch,isDefaultLinkType,planCanvasLink,planRelationParticipantEdit,planWorkspaceSelectionCopy,prepareContextCommit,prepareRelationDraft,prepareWorkspaceBatch,previewNodeDeletionV3,stageLayerAuthoring,stageSelectedLayerCopy,verifyInstanceImportPlan,type CitationCopyIdFactory,type CitationPreservingCopyPlan,type CitationPreservingCopyRequest,type VersionedCopyWorkspace,type LayerCreationInput,type SelectedLayerCopyPreview,type GraphDeletion,type NodeDeletionPreview,type ParticipantEditPlan,type RelationDraftChoice,type RelationDraftPlan,type HistoryAction,type WorkspaceHistoryApi,type WorkspaceSession} from '../../../packages/workspace-commands/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import {assertCanvasNodeBaseline,captureCanvasNodeBaseline,planCanvasNodeCreation,type CanvasNodeBaseline,type CanvasNodeTarget} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import {contextReferences,loadInitial,restoreLocalWithBaseline,localWorkspaceKey,packName,downloadWorkspaceArchive,serializeWorkspace,materializeWorkspace,workspaceFromLocalSession,updateView,corpusSwitch,newWorkspaceEntry,newWorkspaceHref,selectWorkspaceView,stageWorkspaceGraphHistory,stageWorkspaceViewEdit,workspaceNameFromFile,type SavedWorkspace,type Workspace,type WorkspaceViewEdit} from './workspace';
import {formatYearLabel,legacyPresentation,resolveDateNumber,resolveEvidenceStatusLabel,resolvePresentation,resolveRecordLabel,type PresentationConfig} from './presentation';
import {SpatialWorkspace} from './spatial/SpatialWorkspace';
import {buildSpatialAdapter} from './spatial/spatial-adapter';
import {ResearchContextPanel} from './ResearchContextPanel';
import {InstanceImportPanel} from './InstanceImportPanel';
import {SchemaImportPanel} from './SchemaImportPanel';
import {RelationSchemaPanel} from './RelationSchemaPanel';
import {completeFields,FieldDefinitionEditor,type EditableField} from './FieldDefinitionEditor';
import {disambiguateOptions,ReferenceSelect,type ReferenceOption} from './ReferenceSelect';
import {RelationDetails,collectRelationEvidence} from './RelationDetails';
import {InspectPanel,type InspectSelection} from './InspectPanel';
import {CitationEvidence} from './CitationEvidence';
import {checkCitationReferencesAfterGraphEdit,createVersionedWorkspaceCopy,readWorkspaceCitations,stageWorkspaceCitationEdit,type CitationEdit} from './citation-workspace';
import {SourceVersionEditor} from './SourceVersionEditor';
import {RecordPositionPanel} from './RecordPositionPanel';
import {SharedRelationReview} from './SharedRelationReview';
import {SharedCheckpointMenu} from './SharedCheckpointMenu';
import {LocalCheckpointMenu} from './LocalCheckpointMenu';
import {ProjectFileControls} from './ProjectFileControls';
import {createImportedProjectCache,loadProjectRecoverySource,markProjectWorkspaceCache,prepareProjectOpenCache,readProjectCacheMarker,type ProjectOpenDetails,type ProjectOpenPreparation,type ProjectWorkspaceOrigin} from './project-file-adapter';
import {prepareWorkspaceFileImport} from './import-workspace-file';
import {captureWorkspaceCache,createWorkspaceCache,loadNewWorkspaceOrigin,saveWorkspaceCache,workspaceCacheMatches} from './app-project-cache';
import {createBrowserWorkspaceHistoryStore,createWorkspaceHistoryApi} from './workspace-history-store';
import {VisibleRelationFinder,type VisibleRelationChoice} from './VisibleRelationFinder';
import {useAuthoredCanvas,useVersionedAuthoredCanvas} from './useAuthoredCanvas';
import {resolveSelectedDisplay} from './canvas-selection-resolver';
import {advanceLayerZoomIntent,canUseLayerNavigation,captureLayerZoomAnchor,type LayerWorkspaceMode} from './layer-input-mode';
import {moveRelationEvidence} from './move-evidence-preview';
import {AuthoredLayerEditor,authoredNodeDisplayName} from './AuthoredLayerEditor';
import {AuthoringLayerList,type AuthoringLayerContent} from './AuthoringLayerList';
import {planAuthoringLayerFocus,type AuthoringLayerFocusPlan} from './authoring-layer-focus';
import {CanvasNodeNameEditor} from './CanvasNodeNameEditor';
import {screenToLayer2D} from './canvas-node-coordinates';
import {LayerCopyPanel} from './LayerCopyPanel';
import {AuthoredEdgeStylePanel,type EdgeStylePanelOperation,type EdgeStyleSaveContext} from './AuthoredEdgeStylePanel';
import {AuthoredNodeStylePanel,type NodeStyleOperation,type NodeStyleSaveContext} from './AuthoredNodeStylePanel';
import {buildAuthoredCanvasEdgeStyles} from './authored-edge-styles';
import {drawAuthoredCanvasEdge,drawAuthoredCanvasLabels,type AuthoredCanvasEdgeDrawn} from './authored-canvas-edges';
import {pickAuthoredEdgeGeometry} from './authored-edge-geometry';
import {authoredNodeLabel,authoredNodeLabelStage,buildAuthoredCanvasNodeStyles,type AuthoredCanvasNodeStyle} from './authored-node-styles';
import {drawAuthoredCanvasNode} from './authored-canvas-nodes';
import type {ResolvedAuthoredEdgeStyle} from './spatial/scene/AuthoredEdgeField';
import {readSharedWorkspace,saveSharedRelation,usesSharedWorkspace} from './shared-workspace';
import {closestRelationLines,relationWeight,segmentDistanceSquared,type RelationLineHit,type SelectRelationLine} from './network-display';
import {parseContextProjectionConfig,projectContextAtScale,resolveMacroRegion} from '../../../packages/context-engine/src/index.js';
import {adjacencyProjection} from '../../../packages/projection-engine/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,authoredLayerDestinations,createAuthoredLayerWithDepth,createInitialAuthoredLayer,inspectAuthoredDisplay,inspectAuthoredStyles,planNodeDisplayOffset,previewNodeDisplayOffset,updateCanvasSelection,type CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';
import {useReducedMotion} from './spatial/motion-config';
import {readForcedRenderer} from './spatial/quality';
import type {CanvasBlankCreation,CanvasNodeDrag,CanvasPlacement,RendererMode,SpatialHandle,CameraStateSnapshot as SpatialCameraSnapshot} from './spatial/contracts';
import './style.css';

type Mode='explore'|'record'|'relation'|'schema'|'source'|'context'|'position';
type Point={x:number;y:number};
type CanvasDragSession={start:Point;nodeDisplayIds:string[];renderIds:string[];baseByDisplay:Map<string,Point>;baseByRender:Map<string,Point>;
  workspaceToken:string;delta:Point};
type AtlasController={zoomTo:(scale:number)=>void;fit:()=>void;detail:()=>void;snapshot:()=>CameraStateSnapshot;restore:(state:CameraStateSnapshot)=>void;focus:(id:string,renderId?:string,scale?:number)=>void};
type LayerVisit={viewScope:string;recordId:string;renderId?:string;camera:
  {mode:'2d';state:CameraStateSnapshot}|{mode:'3d';state:SpatialCameraSnapshot};revealedLayerId?:string};
const LAYER_ZOOM_STEP=1.45;
type AtlasControls={current:AtlasController|null};
type CameraStateSnapshot={x:number;y:number;scale:number};
type LayerCamera={mode:'2d';state:CameraStateSnapshot}|{mode:'3d';state:SpatialCameraSnapshot};
type PendingAuthoringLayerFocus={viewScope:string;layerId:string;plan:AuthoringLayerFocusPlan;cached?:LayerCamera};
type CanvasCreateDraft={viewScope:string;anchor:Point;position:Point;target:CanvasNodeTarget;baseline:CanvasNodeBaseline};
type RelationChoiceState={workspace:Workspace;baseline:unknown;key:string;layerId:string;activeLayerId?:string;draftRevision:number;generation:number;candidates:RelationEntity[];
  canvas?:{sourceDisplayId:string;targetDisplayId:string;plan:LayerCreationInput};form?:{operations:EditOperation[];newTypeId?:string};
  selected:string;bindings:Record<string,string>;error?:string};
type ParticipantReviewState={workspace:Workspace;baseline:unknown;key:string;draftRevision:number;draft:RelationEntity;plan:ParticipantEditPlan;choices:Record<string,string>;error?:string};
type TemporaryReveal={
  recordId:string;layerId?:string;selected:string;selectedRelationId:string;selectedRelationRenderId?:string;relationPanelSide:'left'|'right';
  contextId:string;contextView?:{contextId:string;viewId:string};unitScope?:{contextId:string;sectionId:string};
  unitTrail:{sectionId:string;recordId:string}[];entryAnchor:string;returnPath?:{from:string;to:string};
  zoom:number;
  camera:{mode:'2d';state:CameraStateSnapshot}|{mode:'3d';state:SpatialCameraSnapshot};
};
const MIN_SCALE=.18,MAX_SCALE=3.2,MAX_FIT_SCALE=.95;
const clampScale=(value:number)=>Math.max(MIN_SCALE,Math.min(MAX_SCALE,value));
function getName(record:RecordEntity|undefined,presentation:PresentationConfig=legacyPresentation){
  if(!record)return '';
  const name=resolveRecordLabel(record,presentation);
  return name===record.id?referenceText(record.fields.title)||'未命名记录':name;
}
function roleLabel(role:string,label?:string){
  if(typeof label==='string'&&label.trim())return label;
  if(role==='source')return '起点';
  if(role==='target')return '终点';
  if(role==='sender')return '发件人';
  if(role==='recipient')return '收件人';
  if(role==='author')return '作者';
  return role.startsWith('role.')?'未命名角色':role;
}
function referenceText(value:unknown,maxLength=60){
  const text=typeof value==='string'?value.trim().replace(/\s+/g,' '):typeof value==='number'?String(value):'';
  return text.length>maxLength?text.slice(0,maxLength-1)+'…':text;
}
function deletionCitationLocation(value:unknown,versions:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))return '未提供定位';
  const locator=value as Record<string,unknown>,page=referenceText(locator.page,80),pageId=referenceText(locator.pageId,80);
  const matching=Array.isArray(versions)?versions.filter(item=>item&&typeof item==='object'&&!Array.isArray(item)&&item.sourceId===locator.sourceId):[];
  const index=matching.findIndex(item=>item.versionId===locator.versionId),version=index>=0?matching[index]:undefined;
  const versionLabel=version?referenceText(version.label):'';
  const pages=Array.isArray(version?.pages)?version.pages:[];
  const matchedPage=pages.find((item:unknown)=>item&&typeof item==='object'&&!Array.isArray(item)&&(item as Record<string,unknown>).pageId===locator.pageId);
  const pageLabel=matchedPage?referenceText(matchedPage.label,80):'';
  const pageNumber=/^(?:p\s*)?(\d+)$/i.exec(page||pageId)?.[1];
  const location=pageLabel&&pageLabel!==pageId?pageLabel:pageNumber?`第 ${pageNumber} 页`:page?`定位：${page}`:pageId?'原页':'未提供定位';
  const excerpt=referenceText(locator.excerpt,100);
  return [version?(versionLabel&&versionLabel!==locator.versionId?versionLabel:`第 ${index+1} 版`):'',location,excerpt?`摘录「${excerpt}」`:''].filter(Boolean).join(' · ');
}
const defaultRecordTypeFields=():EditableField[]=>[{key:0,id:'name',label:'名称',dataType:'string',required:true}];
function parseFieldValue(field:FieldDefinition,raw:string):unknown{
  if(raw.trim()==='')return field.required?'':undefined;
  switch(field.dataType){
    case 'number':{const n=Number(raw);if(!Number.isFinite(n))throw Error(`${field.id} 必须为数字`);return n;}
    case 'boolean':return raw==='true';
    case 'array':case 'object':case 'quantity':case 'date-range':return JSON.parse(raw);
    default:return raw;
  }
}
function fieldText(value:unknown):string{
  if(value===undefined||value===null)return '';
  return typeof value==='string'?value:JSON.stringify(value)??'';
}
function applyFieldDraft(definitions:FieldDefinition[],draft:Record<string,string>,original:Record<string,unknown>={}){
  const fields={...original};
  for(const field of definitions){
    const raw=draft[field.id];
    if(raw===undefined||raw===fieldText(original[field.id]))continue;
    const value=parseFieldValue(field,raw);
    if(value===undefined)delete fields[field.id];
    else fields[field.id]=value;
  }
  return fields;
}
function FieldInput({field,value,onChange,references}:{field:FieldDefinition;value:string;onChange:(value:string)=>void;
  references?:readonly ReferenceOption[]}){
  const id=`field-${field.id}`;
  if(references)return <ReferenceSelect id={id} label={`${field.label??field.id}${field.required?' *':''}`} value={value} options={references} onChange={onChange}/>;
  return <label className="field" htmlFor={id}><span>{field.label??field.id}{field.required?' *':''}</span>
    {field.dataType==='boolean'?<select id={id} value={value} onChange={e=>onChange(e.target.value)}><option value="">未设置</option><option value="true">是</option><option value="false">否</option></select>
    :field.validation?.choices?<select id={id} value={value} onChange={e=>onChange(e.target.value)}><option value="">未设置</option>{field.validation.choices.map(c=><option key={String(c)} value={String(c)}>{String(c)}</option>)}</select>
    :field.dataType==='text'?<textarea id={id} value={value} rows={3} onChange={e=>onChange(e.target.value)}/>
    :<input id={id} type={field.dataType==='number'?'number':'text'} value={value} onChange={e=>onChange(e.target.value)} placeholder={['array','object','quantity','date-range'].includes(field.dataType)?'JSON 格式':''}/>}
  </label>;
}
/** One extra line of reading detail, shown only when the camera is close enough. */
function detailLine(record:RecordEntity,presentation:PresentationConfig,typeLabel:string|undefined):string{
  const parts:string[]=[];
  const year=formatYearLabel(resolveDateNumber(record,presentation));
  if(year)parts.push(`${year} 年`);
  const statusLabel=resolveEvidenceStatusLabel(record,presentation);
  if(statusLabel)parts.push(statusLabel);
  else if(typeLabel)parts.push(typeLabel);
  return parts.join(' · ');
}
function nearest(x:number,y:number,positions:Iterable<[string,Point]>,visible:Set<string>,state:CameraStateSnapshot,radius:number):string|null{
  let id:string|null=null,dist=radius*radius;
  for(const [key,p] of positions){if(!visible.has(key))continue;
    const dx=p.x*state.scale+state.x-x,dy=p.y*state.scale+state.y-y,d=dx*dx+dy*dy;
    if(d<dist){dist=d;id=key;}}
  return id;
}
function frameBounds(projection:GraphProjection,positions:ViewDefinition['positions'],displayPositions?:ReadonlyMap<string,Point>){
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,seen=0;
  for(const node of projection.nodes){if(!node.entityId)continue;const p=displayPositions?displayPositions.get(node.renderId):positions[node.entityId];if(!p)continue;
    minX=Math.min(minX,p.x);minY=Math.min(minY,p.y);maxX=Math.max(maxX,p.x);maxY=Math.max(maxY,p.y);seen++;}
  return seen?{minX,minY,maxX,maxY,cx:(minX+maxX)/2,cy:(minY+maxY)/2}:null;
}
function fitCamera(width:number,height:number,bounds:{minX:number;minY:number;maxX:number;maxY:number;cx:number;cy:number}):CameraStateSnapshot{
  const scale=Math.max(MIN_SCALE,Math.min((width-140)/Math.max(1,bounds.maxX-bounds.minX),(height-190)/Math.max(1,bounds.maxY-bounds.minY),MAX_FIT_SCALE));
  return {scale,x:width/2-bounds.cx*scale,y:height/2-bounds.cy*scale};
}
function CanvasAtlas({ws,selected,selectedNodeRenderId,selectedNodeRenderIds,onSelect,placement,blankCreation,nodeDrag,positionEditorOpen,selectedRelationId,selectedRelationRenderId,onSelectRelation,zoom,onZoom,projection,view,displayPositions,displayLabels,authoredStyles,authoredNodeStyles,controls,dimContext}:{dimContext:boolean;ws:Workspace;selected:string;selectedNodeRenderId?:string;selectedNodeRenderIds?:ReadonlySet<string>;onSelect:(v:string|null,renderId?:string,additive?:boolean)=>void;placement?:CanvasPlacement;blankCreation?:CanvasBlankCreation;nodeDrag?:CanvasNodeDrag;positionEditorOpen?:boolean;selectedRelationId:string;selectedRelationRenderId?:string;onSelectRelation?:SelectRelationLine;zoom:number;onZoom:(v:number,inputMagnification?:boolean)=>void;projection:GraphProjection;view:ViewDefinition;displayPositions?:ReadonlyMap<string,Point>;displayLabels?:ReadonlyMap<string,string>;authoredStyles?:ReadonlyMap<string,ResolvedAuthoredEdgeStyle>;authoredNodeStyles?:ReadonlyMap<string,AuthoredCanvasNodeStyle>;controls:AtlasControls}){
  const canvas=useRef<HTMLCanvasElement>(null),camera=useRef<CameraController|null>(null),gesture=useRef<GestureController|null>(null);
  const drag=useRef<{pointerId:number;recordId:string;renderId:string;start:Point;active:boolean}|undefined>(undefined);
  const nodeDragRef=useRef(nodeDrag);nodeDragRef.current=nodeDrag;
  const stateRef=useRef({projection,ws,view,displayPositions,displayLabels,authoredStyles,authoredNodeStyles,selected,selectedNodeRenderId,selectedNodeRenderIds,selectedRelationId,selectedRelationRenderId,dimContext});
  stateRef.current={projection,ws,view,displayPositions,displayLabels,authoredStyles,authoredNodeStyles,selected,selectedNodeRenderId,selectedNodeRenderIds,selectedRelationId,selectedRelationRenderId,dimContext};
  const drawnRelations=useRef<{relationId:string;renderId:string;from:Point;to:Point}[]>([]);
  const drawnAuthored=useRef<AuthoredCanvasEdgeDrawn[]>([]);
  const onZoomRef=useRef(onZoom);onZoomRef.current=onZoom;
  const inputMagnification=useRef(false);
  const requestDraw=useRef<()=>void>(()=>{});
  useEffect(()=>{
    const el=canvas.current;if(!el)return;const ctx=el.getContext('2d');if(!ctx)return;
    let raf=0,disposed=false;
    const draw=()=>{if(disposed)return;const bounds=el.getBoundingClientRect(),dpr=Math.min(2,window.devicePixelRatio||1);
      const width=Math.round(bounds.width*dpr),height=Math.round(bounds.height*dpr);
      if(el.width!==width||el.height!==height){el.width=width;el.height=height;}
      const {projection:proj,ws:work,view:layout,displayPositions:points,displayLabels:names,authoredStyles:styles,authoredNodeStyles:nodeStyles,selected:focus,selectedNodeRenderId:focusRender,selectedNodeRenderIds:selection,selectedRelationId:relationId,selectedRelationRenderId:branchId,dimContext:dim}=stateRef.current,cam=camera.current?.getState()??{x:0,y:0,scale:1};
      const records=work.editor.snapshot.records;
      ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,bounds.width,bounds.height);ctx.fillStyle='#101820';ctx.fillRect(0,0,bounds.width,bounds.height);
      ctx.translate(cam.x,cam.y);ctx.scale(cam.scale,cam.scale);
      const visible=new Set(proj.nodes.map(n=>n.entityId).filter((v):v is string=>!!v));
      const semantic=(layout.semanticProjection??{}) as Partial<SemanticConfig>;
      const granularity=semantic.granularityField??work.presentation.fieldRoles.tier;
      const overviewTiers=semantic.overviewTiers??[];
      const detailTiers=new Set<string>((semantic.rules??[]).flatMap(r=>r.allowedTiers??[]).filter(tier=>!overviewTiers.includes(tier)));
      const isDetail=(id:string)=>detailTiers.has(String(records.get(id)?.fields[granularity]??''));
      const detailWeight=proj.level!==semantic.rules?.[0]?.id&&proj.nodes.some(node=>node.entityId&&isDetail(node.entityId))?1:0;
      const selectedParticipants=new Set(Object.values(work.editor.snapshot.relations.get(relationId)?.roles??{}).flat());
      const branch=branchId?proj.edges.find(edge=>edge.renderId===branchId):undefined;
      const drawn:typeof drawnRelations.current=[];
      const authored:AuthoredCanvasEdgeDrawn[]=[];
      // Virtual hubs are view-only. Their positions are computed from participants.
      const point=(renderId:string):Point|undefined=>{
        if(points)return points.get(renderId);
        if(renderId.startsWith('record:'))return layout.positions[renderId.slice(7)];
        if(renderId.startsWith('relation-hub:')){
          const rid=renderId.slice('relation-hub:'.length),rel=work.editor.snapshot.relations.get(rid);
          const pts=Object.values(rel?.roles??{}).flat().map(id=>layout.positions[id]).filter((p):p is Point=>!!p);
          if(!pts.length)return;return {x:pts.reduce((s,p)=>s+p.x,0)/pts.length,y:pts.reduce((s,p)=>s+p.y,0)/pts.length};
        }
        return;
      };
      const focusRenders=new Set(points?proj.nodes.filter(node=>node.entityId===focus).map(node=>node.renderId):[`record:${focus}`]);
      const neighbours=new Set(focusRenders);
      if(dim){
        for(const edge of proj.edges){
          if(focusRenders.has(edge.source))neighbours.add(edge.target);
          if(focusRenders.has(edge.target))neighbours.add(edge.source);
        }
        const hubs=new Set([...neighbours].filter(id=>id.startsWith('relation-hub:')));
        for(const edge of proj.edges){
          if(hubs.has(edge.source))neighbours.add(edge.target);
          if(hubs.has(edge.target))neighbours.add(edge.source);
        }
      }
      for(const edge of proj.edges){const a=point(edge.source),b=point(edge.target);if(!a||!b)continue;
        const active=branchId?edge.renderId===branchId:relationId===edge.relationId;
        if(points){
          const style=styles?.get(edge.renderId);
          if(style){const result=drawAuthoredCanvasEdge(ctx,edge,a,b,style,cam,1,active);if(result)authored.push(result);}
          continue;
        }
        const highlighted=active||focusRenders.has(edge.source)||focusRenders.has(edge.target);
        const isDetailEnd=(id:string)=>isDetail(id.slice(7))||id.startsWith('relation-hub:');
        const fromLevel=isDetailEnd(edge.source)?2:0,toLevel=isDetailEnd(edge.target)?2:0;
        const weight=relationWeight(detailWeight,fromLevel,toLevel,active);
        if(weight<.035)continue;
        const detailEdge=fromLevel>0||toLevel>0;
        ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);
        ctx.strokeStyle=highlighted?'#b49a6d':detailEdge?'#5c7d83':'#536678';
        ctx.globalAlpha=(highlighted?.85:dim?.24:detailEdge?.5:.55)*weight;ctx.lineWidth=(active?2.6:highlighted?1.7:1)/cam.scale;ctx.stroke();
        if(work.editor.snapshot.relations.has(edge.relationId))drawn.push({relationId:edge.relationId,renderId:edge.renderId,from:a,to:b});
      }
      drawnRelations.current=drawn;
      drawnAuthored.current=authored;
      ctx.globalAlpha=1;
      // Virtual drill-down portals are view configuration, not historical objects: never draw them as nodes.
const labels:{p:Point;record:RecordEntity;name?:string;active:boolean;detail:boolean;screenR:number;alpha:number}[]=[];
      for(const node of proj.nodes){const alpha=dim&&!neighbours.has(node.renderId)?.48:1;ctx.globalAlpha=alpha;if(node.kind==='aggregate'&&(points||node.renderId.startsWith('relation-hub:'))){const p=point(node.renderId);if(!p)continue;const size=6/cam.scale;ctx.fillStyle='#a99a82';ctx.fillRect(p.x-size/2,p.y-size/2,size,size);continue;}
        const id=node.entityId;if(!id)continue;const p=points?points.get(node.renderId):layout.positions[id];if(!p)continue;
        const selectedEndpoint=branch?branch.source===node.renderId||branch.target===node.renderId:selectedParticipants.has(id);
        const record=records.get(id),active=(selection?.size?selection.has(node.renderId):(points&&focusRender?node.renderId===focusRender:id===focus))||selectedEndpoint,detail=isDetail(id);
        if(active)ctx.globalAlpha=1;
        const grow=1+Math.max(0,Math.min(1,(cam.scale-1)/2))*.22,screenR=(active?8:detail?4.6:5)*grow,r=screenR/cam.scale;
        const style=nodeStyles?.get(node.renderId),fill=active?'#d5b87e':detail?'#8aa39a':'#77929e';
        if(style&&(style.shape!==undefined||style.fill!==undefined||style.stroke!==undefined))
          drawAuthoredCanvasNode(ctx,p.x,p.y,r,cam.scale,style,fill,active);
        else{
          ctx.beginPath();ctx.arc(p.x,p.y,r,0,Math.PI*2);ctx.fillStyle=fill;ctx.fill();
          if(active){ctx.beginPath();ctx.arc(p.x,p.y,r+4/cam.scale,0,Math.PI*2);ctx.strokeStyle='#e3cda2';ctx.lineWidth=1/cam.scale;ctx.stroke();}
        }
        if(record)labels.push({p,record,name:names?.get(node.renderId),active,detail,screenR,alpha:active?1:alpha});
      }
      const writeLabel=(text:string,x:number,y:number,px:number,color:string,weight:number)=>{
        ctx.font=`${weight} ${px/cam.scale}px system-ui`;ctx.textAlign='center';
        ctx.strokeStyle='rgba(13,19,26,.88)';ctx.lineWidth=3.2/cam.scale;ctx.strokeText(text,x,y);
        ctx.fillStyle=color;ctx.fillText(text,x,y);
      };
      for(const label of labels){ctx.globalAlpha=label.alpha;
        if(cam.scale<=.28&&!label.active)continue;
        const labelPx=label.active?13:11+Math.max(0,Math.min(1,(cam.scale-.8)/2.2))*3.5;
        const name=label.name??getName(label.record,work.presentation);
        let nameY:number;
        if(label.detail&&!label.active)nameY=label.p.y+(label.screenR+labelPx*.92)/cam.scale;
        else nameY=label.p.y-(label.screenR+7+labelPx*.2)/cam.scale;
        writeLabel(name,label.p.x,nameY,labelPx,label.active?'#f0e5d0':'#c2cdd3',label.active?600:400);
        if(cam.scale>=1.35){
          const text=detailLine(label.record,work.presentation,work.editor.schema.getRecordType(label.record.typeId)?.label);
          if(text){const detailPx=labelPx*.78,below=label.detail&&!label.active;
            const detailY=below?nameY+detailPx*1.05/cam.scale:nameY-detailPx*1.05/cam.scale;
            writeLabel(text,label.p.x,detailY,detailPx,label.active?'#cdb78f':label.detail?'#8fa9a2':'#8b9aa3',400);}
        }
      }
      drawAuthoredCanvasLabels(ctx,authored,cam);
      ctx.setTransform(1,0,0,1,0,0);
    };
    requestDraw.current=()=>{if(raf)cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{raf=0;draw();});};
    const rect=el.getBoundingClientRect();
    const initialFrame=frameBounds(stateRef.current.projection,stateRef.current.view.positions,stateRef.current.displayPositions);
    const initial=initialFrame?fitCamera(rect.width,rect.height,initialFrame):{x:rect.width/2,y:rect.height/2,scale:clampScale(zoom)};
    let lastScale=initial.scale;
    camera.current=new CameraController(initial,undefined,(next:CameraState)=>{
      requestDraw.current();
      if(next.scale===lastScale)return;
      lastScale=next.scale;
      onZoomRef.current(next.scale,inputMagnification.current);
    });
    gesture.current=new GestureController(camera.current,MIN_SCALE,MAX_SCALE);
    controls.current={
      zoomTo:(value:number)=>{const c=camera.current,el=canvas.current;if(!c||!el)return;
        const b=el.getBoundingClientRect(),target=clampScale(value),current=c.getState().scale;
        if(Math.abs(current-target)<1e-4)return;
        c.zoomAt(b.width/2,b.height/2,target/current,MIN_SCALE,MAX_SCALE);},
      snapshot:()=>camera.current?.getState()??initial,
      restore:(state)=>camera.current?.animateTo(state,0),
      focus:(id,renderId,scale)=>{const c=camera.current,el=canvas.current,state=stateRef.current;
        const display=state.displayPositions?state.projection.nodes.find(node=>node.entityId===id&&(!renderId||node.renderId===renderId)):undefined;
        const p=display?state.displayPositions?.get(display.renderId):state.view.positions[id];
        if(!c||!el||!p)return;
        const b=el.getBoundingClientRect();c.focus(p.x,p.y,b.width/2,b.height/2,scale??c.getState().scale,440);},
      fit:()=>{const c=camera.current,el=canvas.current;if(!c||!el)return;
        const b=el.getBoundingClientRect(),frame=frameBounds(stateRef.current.projection,stateRef.current.view.positions,stateRef.current.displayPositions);
        if(frame)c.animateTo(fitCamera(b.width,b.height,frame),480);},
      detail:()=>{const c=camera.current,el=canvas.current;if(!c||!el)return;
        const state=stateRef.current,positions=state.view.positions,records=state.ws.editor.snapshot.records;
        if(state.displayPositions){
          const node=state.projection.nodes.find(candidate=>candidate.entityId===state.selected);
          const point=node?state.displayPositions.get(node.renderId):undefined;
          const bounds=el.getBoundingClientRect();
          if(point)c.focus(point.x,point.y,bounds.width/2,bounds.height/2,Math.max(1.35,c.getState().scale),440);
          return;
        }
        const semantic=(state.view.semanticProjection??{}) as Partial<SemanticConfig>;
        const b=el.getBoundingClientRect(),enter=semantic.rules?.[1]?.enterZoom??1.65;
        const overviewTiers=semantic.overviewTiers??[],granularity=semantic.granularityField??state.ws.presentation.fieldRoles.tier;
        const detailTiers=new Set<string>((semantic.rules??[]).flatMap(rule=>rule.allowedTiers??[]).filter(tier=>!overviewTiers.includes(tier)));
        const scopeField=semantic.detailScopeField??(state.ws.presentation.fieldRoles.scope||undefined),scopeValue=scopeField?records.get(state.selected)?.fields[scopeField]:undefined;
        const detailPoints:Point[]=[];
        if(scopeField&&typeof scopeValue==='string'){
          for(const [id,record] of records){if(!detailTiers.has(String(record.fields[granularity])))continue;if(record.fields[scopeField]!==scopeValue)continue;const p=positions[id];if(p)detailPoints.push(p);}
        }
        const selectedPos=positions[state.selected];
        let center:Point|undefined=selectedPos;
        if(detailPoints.length&&selectedPos){
          // Frame the focused object together with its detail field, not just the macro node.
          const cx=detailPoints.reduce((s,p)=>s+p.x,0)/detailPoints.length,cy=detailPoints.reduce((s,p)=>s+p.y,0)/detailPoints.length;
          center={x:selectedPos.x*.45+cx*.55,y:selectedPos.y*.45+cy*.55};
        }else if(!center&&detailPoints.length){center={x:detailPoints.reduce((s,p)=>s+p.x,0)/detailPoints.length,y:detailPoints.reduce((s,p)=>s+p.y,0)/detailPoints.length};}
        if(!center)center={x:0,y:0};
        let target=enter+.05;
        if(detailPoints.length){
          const xs=detailPoints.map(p=>p.x),ys=detailPoints.map(p=>p.y),minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
          const fit=Math.min((b.width-120)/Math.max(1,maxX-minX),(b.height-170)/Math.max(1,maxY-minY));
          if(fit>=target)target=Math.min(fit,enter+1.2);
        }
        target=clampScale(target);
        c.animateTo({scale:target,x:b.width/2-center.x*target,y:b.height/2-center.y*target},560);}
    };
    onZoomRef.current(initial.scale);
    const observer=new ResizeObserver(()=>requestDraw.current());observer.observe(el);requestDraw.current();
    return ()=>{disposed=true;observer.disconnect();if(raf)cancelAnimationFrame(raf);camera.current?.cancel();camera.current=null;gesture.current?.reset();gesture.current=null;controls.current=null;};
  },[]);
  useEffect(()=>{
    const el=canvas.current;if(!el)return;
    const onWheel=(event:WheelEvent)=>{event.preventDefault();if(drag.current)return;const c=camera.current;if(!c)return;
      const b=el.getBoundingClientRect(),factor=Math.exp(-event.deltaY*(event.ctrlKey?.0022:.001));
      inputMagnification.current=true;
      try{c.zoomAt(event.clientX-b.left,event.clientY-b.top,factor,MIN_SCALE,MAX_SCALE);}
      finally{inputMagnification.current=false;}
    };
    el.addEventListener('wheel',onWheel,{passive:false});
    return ()=>el.removeEventListener('wheel',onWheel);
  },[]);
  const framed=useRef(true);
  const previousFocus=useRef(selected);
  useEffect(()=>{const c=camera.current,el=canvas.current;if(!c||!el)return;
    if(framed.current){framed.current=false;requestDraw.current();return;}
    const current=stateRef.current;
    const focusChanged=previousFocus.current!==selected;
    previousFocus.current=selected;
    if(positionEditorOpen||(current.selectedNodeRenderIds?.size??0)>1){requestDraw.current();return;}
    if(current.displayPositions&&!focusChanged){requestDraw.current();return;}
    const display=current.displayPositions?current.projection.nodes.find(node=>node.entityId===selected&&
      (!current.selectedNodeRenderId||node.renderId===current.selectedNodeRenderId)):undefined;
    const p=current.displayPositions?(display?current.displayPositions.get(display.renderId):undefined):view.positions[selected];
    if(!p){requestDraw.current();return;}
    const b=el.getBoundingClientRect();c.focus(p.x,p.y,b.width/2,b.height/2,Math.max(MIN_SCALE,c.getState().scale),440);
  },[selected,view,positionEditorOpen]);
  useEffect(()=>requestDraw.current(),[projection,ws,view,displayPositions,displayLabels,authoredStyles,authoredNodeStyles,selected,selectedNodeRenderId,selectedNodeRenderIds,selectedRelationId,selectedRelationRenderId]);
  useEffect(()=>{
    if(!nodeDrag)return;
    const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape'&&drag.current){drag.current=undefined;nodeDragRef.current?.end(false);}};
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[!!nodeDrag]);
  const relative=(e:{clientX:number;clientY:number}):Point=>{const b=canvas.current!.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};};
  const toLocal=(point:Point)=>{const cam=camera.current?.getState()??{x:0,y:0,scale:1};return {x:(point.x-cam.x)/cam.scale,y:(point.y-cam.y)/cam.scale};};
  const onDown=(e:ReactPointerEvent<HTMLCanvasElement>)=>{
    e.currentTarget.setPointerCapture(e.pointerId);const p=relative(e);
    if(drag.current){nodeDragRef.current?.end(false);drag.current=undefined;return;}
    if(nodeDrag&&displayPositions&&e.button===0&&!e.ctrlKey&&!e.metaKey){
      const cam=camera.current?.getState()??{x:0,y:0,scale:1};
      const visible=new Set(projection.nodes.filter(node=>node.entityId).map(node=>node.renderId));
      const hit=nearest(p.x,p.y,displayPositions,visible,cam,14),node=projection.nodes.find(item=>item.renderId===hit);
      if(hit&&node?.entityId){
        camera.current?.cancel();
        if(nodeDrag.begin(node.entityId,hit,toLocal(p))){
          drag.current={pointerId:e.pointerId,recordId:node.entityId,renderId:hit,start:p,active:false};return;
        }
      }
    }
    gesture.current?.pointerDown(e.pointerId,p.x,p.y);
  };
  const onMove=(e:ReactPointerEvent<HTMLCanvasElement>)=>{
    const p=relative(e);
    if(drag.current?.pointerId===e.pointerId){
      if(Math.hypot(p.x-drag.current.start.x,p.y-drag.current.start.y)>4){drag.current.active=true;nodeDragRef.current?.move(toLocal(p));}
      return;
    }
    inputMagnification.current=true;
    try{gesture.current?.pointerMove(e.pointerId,p.x,p.y);}
    finally{inputMagnification.current=false;}
  };
  const onUp=(e:ReactPointerEvent<HTMLCanvasElement>)=>{const p=relative(e),outcome=gesture.current?.pointerUp(e.pointerId);
    if(drag.current?.pointerId===e.pointerId){
      const item=drag.current;drag.current=undefined;
      const commit=item.active&&e.type!=='pointercancel';nodeDragRef.current?.end(commit);
      if(!item.active&&e.type!=='pointercancel')onSelect(item.recordId,item.renderId,e.ctrlKey||e.metaKey);
      return;
    }
    if(!outcome?.click||e.type==='pointercancel'||e.button!==0)return;
    const cam=camera.current?.getState()??{x:0,y:0,scale:1};
    const local={x:(p.x-cam.x)/cam.scale,y:(p.y-cam.y)/cam.scale};
    if(placement){placement.onPlace(local);return;}
    const visible=new Set(projection.nodes.flatMap(node=>node.entityId?[displayPositions?node.renderId:node.entityId]:[]));
    const key=nearest(p.x,p.y,displayPositions??Object.entries(view.positions),visible,cam,onSelectRelation?14:25);
    const id=displayPositions?projection.nodes.find(node=>node.renderId===key)?.entityId:key;
    if(id){onSelect(id,displayPositions?key??undefined:undefined,e.ctrlKey||e.metaKey);return;}
    const relations=ws.editor.snapshot.relations;
    const hits=displayPositions?pickAuthoredEdgeGeometry(p,drawnAuthored.current.map(item=>item.geometry),
      new Set(projection.edges.map(edge=>edge.renderId)),id=>relations.has(id)):
      closestRelationLines(drawnRelations.current.map(line=>({
        relationId:line.relationId,renderId:line.renderId,distanceSquared:segmentDistanceSquared(local,line.from,line.to)*cam.scale**2,
      })));
    if(!hits.length&&blankCreation){
      const rect=e.currentTarget.getBoundingClientRect();
      const position=screenToLayer2D({client:{x:e.clientX,y:e.clientY},rect,camera:cam,
        layer:{depth:blankCreation.depth,offset:{x:0,y:0}}});
      blankCreation.onPlace(position,p);return;
    }
    if(hits.length&&onSelectRelation)onSelectRelation(hits[0]!.relationId,p.x/Math.max(1,e.currentTarget.clientWidth),hits);
    else onSelect(null,undefined,e.ctrlKey||e.metaKey);
  };
  return <canvas className="atlas-canvas" data-atlas-canvas="1" ref={canvas} aria-label="知识网络，可拖动和缩放" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}/>;
}

function App(){
  const shared=usesSharedWorkspace();
  const [inspectOpen,setInspectOpen]=useState(false);
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[selected,setSelected]=useState(''),[zoom,setZoom]=useState(.62),[mode,setMode]=useState<Mode>('explore');
  const [canvasSelection,setCanvasSelection]=useState<CanvasSelectionItem[]>([]);
  const canvasSelectionRef=useRef<CanvasSelectionItem[]>([]);
  const canvasSelectionScope=useRef<string|undefined>(undefined);
  const [canvasLinkMode,setCanvasLinkMode]=useState(false);
  const [canvasLinkStart,setCanvasLinkStart]=useState<{nodeDisplayId:string;name:string}>();
  const [canvasMoveMode,setCanvasMoveMode]=useState(false);
  const [canvasCreateMode,setCanvasCreateMode]=useState(false);
  const [canvasCreateDraft,setCanvasCreateDraftValue]=useState<CanvasCreateDraft>();
  const [layerWorkspaceMode,setLayerWorkspaceMode]=useState<LayerWorkspaceMode>('edit');
  const canvasDragSession=useRef<CanvasDragSession|undefined>(undefined);
  const pendingDragPositions=useRef<{id:string;position:Point}[]|undefined>(undefined);
  const [canvasDragPreview,setCanvasDragPreview]=useState<{positions:Map<string,Point>}|undefined>();
  const [copyDisplayIds,setCopyDisplayIds]=useState<string[]>();
  const copyPlanRef=useRef<{key:string;plan:CitationPreservingCopyPlan;selection:CanvasSelectionItem[]}|undefined>(undefined);
  const copyPanelOpen=!!copyDisplayIds;
  const [revision,setRevisionValue]=useState(0),revisionClock=useRef(0);
  const setRevision=(advance:(value:number)=>number)=>{revisionClock.current=advance(revisionClock.current);setRevisionValue(revisionClock.current);};
  const setWs=(value:Workspace|null)=>{setWorkspace(value);setRevision(previous=>previous+1);};
  const [workspaceCacheKey,setWorkspaceCacheKey]=useState(localWorkspaceKey),cacheKeyRef=useRef(localWorkspaceKey);
  const cacheBaselines=useRef(new Map<string,unknown>()),cacheQueue=useRef<Promise<void>>(Promise.resolve());
  const unifiedHistory=useRef<{key:string;api:WorkspaceHistoryApi;session:WorkspaceSession}|undefined>(undefined);
  const [historyState,setHistoryState]=useState<{key:string;canUndo:boolean;canRedo:boolean}>();
  const projectCacheFlags=useRef(new Map<string,boolean>());
  const [projectSessionId,setProjectSessionId]=useState<string>(),[projectOrigin,setProjectOrigin]=useState<ProjectWorkspaceOrigin>();
  const [projectRecoverySha,setProjectRecoverySha]=useState<string>(),[projectReadOnly,setProjectReadOnly]=useState(false);
  const projectWriteContext=useRef({sessionId:projectSessionId,digest:projectRecoverySha,readOnly:projectReadOnly});
  projectWriteContext.current={sessionId:projectSessionId,digest:projectRecoverySha,readOnly:projectReadOnly};
  const [projectDirty,setProjectDirty]=useState(false),[projectPanelOpen,setProjectPanelOpen]=useState(false),[projectPreparing,setProjectPreparing]=useState(false);
  const projectDirtyRef=useRef(false);
  const [editorDraftDirty,setEditorDraftDirty]=useState(false),[editorDraftRevision,setEditorDraftRevision]=useState(0),draftClock=useRef(0);
  const canvasCreateDraftRef=useRef<CanvasCreateDraft|undefined>(undefined);
  function markEditorDraft(){draftClock.current++;setEditorDraftRevision(draftClock.current);setEditorDraftDirty(true);}
  function clearEditorDraft(){draftClock.current++;setEditorDraftRevision(draftClock.current);setEditorDraftDirty(false);}
  function setCanvasCreateDraft(value:CanvasCreateDraft|undefined){
    if(canvasCreateDraftRef.current!==value){canvasCreateDraftRef.current=value;draftClock.current++;setEditorDraftRevision(draftClock.current);}
    setCanvasCreateDraftValue(value);
  }
  const [pendingNavigation,setPendingNavigation]=useState<'home'|'new'|'import'|'versioned-copy'>();
  const [pendingImportFile,setPendingImportFile]=useState<File>();
  const [pendingEditorMode,setPendingEditorMode]=useState<Mode>();
  const cancelNavigation=useRef<HTMLButtonElement>(null),continueEditor=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(pendingNavigation)cancelNavigation.current?.focus();},[pendingNavigation]);
  useEffect(()=>{if(pendingEditorMode)continueEditor.current?.focus();},[pendingEditorMode]);
  const preparedProject=useRef<{key:string;baseline:SavedWorkspace;revision:number;draftRevision:number}|undefined>(undefined);
  const allowNavigation=useRef(false),importChoiceRevision=useRef<number|undefined>(undefined),importChoiceDraft=useRef<number|undefined>(undefined);
  const [savingCitation,setSavingCitation]=useState(false);
  const ws=useMemo(()=>workspace&&{
    ...workspace,presentation:resolvePresentation(workspace.editor.schema.toJSON(),workspace.view),
  },[workspace,revision]);
  const latestWorkspace=useRef(ws);latestWorkspace.current=ws;
  const [layerEditorOpen,setLayerEditorOpen]=useState(false);
  const [stylePanelOpen,setStylePanelOpen]=useState(false);
  const [nodeStyleOpen,setNodeStyleOpen]=useState(false);
  const [selectedNodeRenderId,setSelectedNodeRenderId]=useState<string>();
  const [layerVisits,setLayerVisits]=useState<LayerVisit[]>([]);
  const [routeReveal,setRouteReveal]=useState<{viewScope:string;layerId:string}>();
  const [editingReveal,setEditingReveal]=useState<{viewScope:string;layerId:string}>();
  const layerCameraCache=useRef(new Map<string,LayerCamera>());
  const pendingAuthoringLayerFocus=useRef<PendingAuthoringLayerFocus|undefined>(undefined);
  const pendingLayerFocus=useRef<{viewScope:string;layerId:string;nodeDisplayId:string;direction:'enter'|'exit';zoom?:number}|undefined>(undefined);
  const pendingLayerReturn=useRef<LayerVisit|undefined>(undefined);
  const layerZoomAnchor=useRef<{viewScope:string;renderId:string;scale:number}|undefined>(undefined);
  const layerZoomIntent=useRef<{viewScope:string;renderId:string;ratio:number}|undefined>(undefined);
  const latestNodeDisplay=useRef<string|undefined>(undefined);
  const [positionDisplayId,setPositionDisplayId]=useState<string>();
  const [placingPosition,setPlacingPosition]=useState(false);
  const [batchPositionOpen,setBatchPositionOpen]=useState(false);
  const [batchOffsetX,setBatchOffsetX]=useState('0'),[batchOffsetY,setBatchOffsetY]=useState('0');
  const [batchPositionBusy,setBatchPositionBusy]=useState(false);
  const [deletePrompt,setDeletePrompt]=useState<{operation:GraphDeletion;label:string;error?:string;detail?:string;pending?:boolean;
    preview?:NodeDeletionPreview;key?:string;revision?:number;blockingReasons?:string[];relationDetails?:Record<string,{label:string;removedRoles:string[];missingRoles:string[]}>;
    names?:{records:Record<string,string>;relations:Record<string,string>;sources:Record<string,string>;fields:Record<string,string>}}>();
  const [deleteBusy,setDeleteBusy]=useState(false);
  const [removingBranch,setRemovingBranch]=useState<string>();
  const reducedMotion=useReducedMotion();
  const [renderer,setRenderer]=useState<RendererMode>(()=>{
    const forced=readForcedRenderer();
    if(forced)return forced;
    try{const stored=window.localStorage.getItem('mailuo.renderer.v1');if(stored==='2d'||stored==='3d')return stored;}catch{/* storage unavailable */}
    return '3d';
  });
  const [narrow,setNarrow]=useState<boolean>(()=>typeof window!=='undefined'&&window.innerWidth<720);
  useEffect(()=>{const onResize=()=>setNarrow(window.innerWidth<720);window.addEventListener('resize',onResize);return()=>window.removeEventListener('resize',onResize);},[]);
  const switchRenderer=(next:RendererMode)=>{
    if(next===renderer)return;
    setSpatialReady(false);
    setRenderer(next);
    try{window.localStorage.setItem('mailuo.renderer.v1',next);}catch{/* ignore */}
    if(next==='3d')setZoom(.52);
    setNotice(next==='3d'?'已进入三维知识空间':'已切换到二维模式');
  };
  const [typeId,setTypeId]=useState(''),[values,setValues]=useState<Record<string,string>>({}),[relationType,setRelationType]=useState(''),[relRoles,setRelRoles]=useState<Record<string,string[]>>({}),[relationValues,setRelationValues]=useState<Record<string,string>>({});
  const [activeRelationRole,setActiveRelationRole]=useState<string|null>(null);
  const [authoringLayerId,setAuthoringLayerId]=useState('');
  const [relationDisplayChoices,setRelationDisplayChoices]=useState<Record<string,string>>({});
  const [relationChoice,setRelationChoice]=useState<RelationChoiceState>();
  const [relationChoiceBusy,setRelationChoiceBusy]=useState(false),relationChoiceBusyRef=useRef(false);
  const relationChoiceGeneration=useRef(0);
  function invalidateRelationChoice(){relationChoiceGeneration.current++;setRelationChoice(undefined);}
  const [editingRelation,setEditingRelation]=useState<RelationEntity>();
  const [participantReview,setParticipantReview]=useState<ParticipantReviewState>();
  const [sharedRevision,setSharedRevision]=useState<number>();
  const [sharedReview,setSharedReview]=useState<{revision:number;draft:RelationEntity;plan:RelationDraftPlan;external:Workspace}>();
  const [sharedChoices,setSharedChoices]=useState<RelationDraftChoice[]>([]);
  const [savingRelation,setSavingRelation]=useState(false);
  const [selectedRelationId,setSelectedRelationId]=useState('');
  const [selectedRelationRenderId,setSelectedRelationRenderId]=useState<string>();
  const [relationLineChoices,setRelationLineChoices]=useState<RelationLineHit[]>([]);
  const [relationPanelSide,setRelationPanelSide]=useState<'left'|'right'>('right');
  const relationFinderSelection=useRef<{trigger:HTMLButtonElement;focusPending:boolean}|undefined>(undefined);
  const relationInspector=useRef<HTMLDivElement>(null);
  function clearRelationSelection(){
    latestLine.current=undefined;
    setSelectedRelationId('');setSelectedRelationRenderId(undefined);setRelationLineChoices([]);
    setRemovingBranch(undefined);
    relationFinderSelection.current=undefined;
  }
  function openFinderRelation(choice:VisibleRelationChoice,trigger:HTMLButtonElement){
    relationFinderSelection.current={trigger,focusPending:true};
    setRelationPanelSide('right');
    openRelationLine(choice.relationId,choice.renderId);
  }
  function closeRelationDetails(){
    const trigger=relationFinderSelection.current?.trigger;
    clearRelationSelection();
    if(trigger?.isConnected)trigger.focus();
  }
  useEffect(()=>{
    const origin=relationFinderSelection.current;
    if(!origin?.focusPending||!selectedRelationId||!relationInspector.current)return;
    origin.focusPending=false;
    relationInspector.current.focus();
  },[selectedRelationId,selectedRelationRenderId]);
  function openRelationLine(id:string,renderId?:string){
    const branch=renderId?authoredBranchFor(renderId):undefined;
    latestLine.current=branch?{displayId:branch.displayId,branchId:branch.branchId}:undefined;
    setDeletePrompt(undefined);
    setSelectedRelationId(id);
    setSelectedRelationRenderId(renderId);
    setRelationLineChoices([]);
  }
  function authoredBranchFor(renderId:string):ProjectedAuthoredBranch|undefined{
    const edge=projection?.edges.find(candidate=>candidate.renderId===renderId);
    return edge&&'branchId' in edge?edge as ProjectedAuthoredBranch:undefined;
  }
  function selectCanvasRelation(id:string,screenRatio:number,lines:readonly RelationLineHit[]=[]){
    relationFinderSelection.current=undefined;
    setRelationPanelSide(screenRatio>.5?'left':'right');
    const byChoice=new Map<string,RelationLineHit>();
    for(const line of lines){
      const key=authoredBranchFor(line.renderId)?line.renderId:line.relationId;
      if(!byChoice.has(key))byChoice.set(key,line);
    }
    const choices=[...byChoice.values()];
    if(choices.length>1){
      clearRelationSelection();setRelationLineChoices(choices);
    }else{
      const branch=choices[0]?authoredBranchFor(choices[0].renderId):undefined;
      openRelationLine(id,branch?.renderId);
    }
  }
  function changeMode(next:Mode,discardDraft=false){
    if(relationChoiceBusyRef.current)return;
    if(!ws||projectPreparing||projectReadOnly&&next!=='explore'||canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||savingRelation||
      layerWorkspaceMode==='preview'&&next!=='explore'||shared&&next!=='explore'&&next!=='relation')return;
    invalidateRelationChoice();
    if(editorDraftDirty&&next!==mode&&!discardDraft){setPendingEditorMode(next);return;}
    if(discardDraft)discardEditorDraft();
    if(next!=='explore')setProjectPanelOpen(false);
    setCanvasLinkMode(false);setCanvasLinkStart(undefined);
    setCanvasMoveMode(false);canvasDragSession.current=undefined;pendingDragPositions.current=undefined;setCanvasDragPreview(undefined);
    setCanvasCreateMode(false);setCanvasCreateDraft(undefined);
    clearRelationSelection();
    setDeletePrompt(undefined);
    if(next!=='relation')setActiveRelationRole(null);
    if(next!=='position'){setPlacingPosition(false);setPositionDisplayId(undefined);}
    setMode(next);
  }
  const [schemaTargetId,setSchemaTargetId]=useState(''),[newLabel,setNewLabel]=useState('');
  const [recordTypeFields,setRecordTypeFields]=useState<EditableField[]>(defaultRecordTypeFields);
  const [migrationDefaults,setMigrationDefaults]=useState<Record<string,string>>({});
  const [confirmSchemaDrop,setConfirmSchemaDrop]=useState(false);
  const [sourceTitle,setSourceTitle]=useState(''),[sourceUri,setSourceUri]=useState('');
  const [editingSource,setEditingSource]=useState<{id:string;locator:'url'|'uri'|'archive_id'}>();
  const [notice,setNotice]=useState(''),[search,setSearch]=useState('');
  const [reveal,setReveal]=useState<TemporaryReveal>();
  const pendingRevealRestore=useRef<TemporaryReveal|undefined>(undefined);
  const pendingRevealFocus=useRef<string|undefined>(undefined);
  const sourceImport=useRef<HTMLTextAreaElement>(null);
  const fileInput=useRef<HTMLInputElement>(null),atlas=useRef<AtlasController|null>(null);
  const semanticTier=ws?.presentation.fieldRoles.tier,semanticScope=ws?.presentation.fieldRoles.scope;
  const projector=useMemo(()=>{
    const raw=(ws?.view.semanticProjection as SemanticConfig|undefined)??{granularityField:legacyPresentation.fieldRoles.tier,overviewTiers:['macro'],rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['macro']}],portalLinks:{}};
    return new SemanticProjector(semanticTier?{...raw,fieldRoles:{tier:semanticTier,scope:semanticScope||undefined}}:raw);
  },[ws?.view,semanticTier,semanticScope]);
  // SemanticProjector keeps hysteresis and bundle state. A temporary visit must not change the original.
  const previewProjector=useMemo(()=>new SemanticProjector(projector.config),[projector,!!reveal]);
  const importedDuringStartup=useRef(false);
  function saveScopedWorkspace(current:Workspace,key=cacheKeyRef.current):Promise<void>{
    const captured=captureWorkspaceCache(current),snapshot=projectCacheFlags.current.has(key)?markProjectWorkspaceCache(captured,projectCacheFlags.current.get(key)!):captured;
    const expectedRevision=revisionClock.current;
    const operation=cacheQueue.current.then(async()=>{
      if(!cacheBaselines.current.has(key))throw Error('当前工作区缓存尚未准备好');
      const saved=await saveWorkspaceCache(snapshot,key,cacheBaselines.current.get(key),
        ()=>cacheKeyRef.current===key&&revisionClock.current===expectedRevision);
      cacheBaselines.current.set(key,saved);
      if(key.startsWith('workspace:'))try{localStorage.setItem('mailuo.recent-workspace.v1',key);}catch{/* cache already committed */}
    });
    cacheQueue.current=operation.catch(()=>{});return operation;
  }
  useEffect(()=>{
    let active=true;
    async function initialize(){
      try{
        const initial=shared?await readSharedWorkspace():undefined;
        let restored=shared?null:await restoreLocalWithBaseline();
        let baseline:unknown=restored?.baseline,projectFlag:boolean|undefined;
        let data=initial?.workspace??restored?.workspace;
        if(!data){
          data=await loadInitial();
          if(!shared&&!packName){
            try{
              baseline=await createWorkspaceCache(captureWorkspaceCache(data),localWorkspaceKey,{newV3:true});
            }catch(error){
              restored=await restoreLocalWithBaseline();
              if(!restored)throw error;
              data=restored.workspace;baseline=restored.baseline;
            }
          }
        }
        let origin:ProjectWorkspaceOrigin|undefined,source:Awaited<ReturnType<typeof loadProjectRecoverySource>>=undefined,readOnly=false;
        if(!shared){
          try{source=await loadProjectRecoverySource(localWorkspaceKey);}catch{/* Keep the workspace and refuse to guess its origin. */}
          const marker=readProjectCacheMarker(restored?.baseline);
          const consistent=marker==='absent'||marker==='read-only'&&source?.readOnly===true||marker==='writable'&&source?.readOnly===false;
          if(source&&source.projectId===data.id&&consistent){
            origin=source.kind==='imported-current'?'imported-current-recovery':'project-v2-recovery';readOnly=source.readOnly;projectFlag=source.readOnly;
          }
          else if(marker!=='absent'){readOnly=true;projectFlag=true;}
          else try{origin=await loadNewWorkspaceOrigin(localWorkspaceKey,data);}catch{/* Keep the workspace with unknown origin. */}
        }
        if(!active||importedDuringStartup.current)return;
        if(!shared){cacheBaselines.current.set(localWorkspaceKey,baseline);if(projectFlag!==undefined)projectCacheFlags.current.set(localWorkspaceKey,projectFlag);}
        setProjectOrigin(origin);setProjectRecoverySha(origin==='project-v2-recovery'||origin==='imported-current-recovery'?source?.originalSha256:undefined);setProjectReadOnly(readOnly);
        setWs(data);
        setSharedRevision(initial?.revision);
        setSelected(data.editor.snapshot.records.has('telescope')?'telescope':'');
        setTypeId(data.editor.schema.listRecordTypes()[0]?.id??'');
        setRelationType(data.editor.schema.toJSON().relationTypes[0]?.id??'');
      }catch(error){
        if(active)setNotice(String(error));
      }
    }
    void initialize();
    return ()=>{active=false};
  },[shared]);
  const writingWorkspace=useRef(false);
  const autoSaveTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>{
    if(!ws||shared||projectReadOnly)return;
    const timer=setTimeout(()=>{
      if(writingWorkspace.current)return;
      void saveScopedWorkspace(ws)
      .catch(e=>{if(!String(e).includes('保存期间发生变化'))setNotice(`无法保存：${String(e)}`);});
    },350);
    autoSaveTimer.current=timer;
    return ()=>clearTimeout(timer);
  },[ws,revision,shared,projectReadOnly,workspaceCacheKey]);
  // Keep a minimal debug surface in 2D mode so acceptance scripts can observe the renderer mode.
  useEffect(()=>{
    if(renderer!=='2d')return;
    const to2d=()=>{setRenderer('2d');};
    const to3d=()=>{setRenderer('3d');};
    (window as unknown as {__spatialDebug?:unknown}).__spatialDebug={
      version:1,ready:true,mode:'2d',snapshot:()=>null,errors:[],
      actions:{
        fitMacro:()=>{},enterDetail:()=>{},zoomTo:()=>{},returnToEntry:()=>{},focus:()=>{},setQuality:()=>{},
        setRenderer:(mode:RendererMode)=>{if(mode==='2d')to2d();else to3d();},
        setMotion:()=>{},setViewOffset:()=>{},simulateContextLoss:()=>{},
      },
    };
  },[renderer]);
  const wsSnapshot=useMemo(()=>ws?.editor.snapshot,[ws,revision]);
  const authoredView=useMemo(()=>ws?inspectAuthoredDisplay(ws.view):undefined,[ws?.view]);
  const authoredConfig=authoredView?.status==='authored'?authoredView.config:undefined;
  const authoringLayer=authoredConfig?.layers.find(layer=>layer.id===authoringLayerId)??
    authoredConfig?.layers.find(layer=>layer.visible)??authoredConfig?.layers[0];
  const availableViews=useMemo(()=>ws?.viewEditors.map(editor=>editor.view)??[],[ws]);
  const viewScopeId=ws?JSON.stringify([ws.id,ws.view.id]):undefined;
  useEffect(()=>{invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);setCanvasMoveMode(false);setCanvasCreateMode(false);setCanvasCreateDraft(undefined);setLayerWorkspaceMode('edit');setAuthoringLayerId('');setEditingReveal(undefined);pendingAuthoringLayerFocus.current=undefined;canvasDragSession.current=undefined;pendingDragPositions.current=undefined;setCanvasDragPreview(undefined);},[viewScopeId]);
  const authoringLayerRef=useRef<string|undefined>(undefined);authoringLayerRef.current=authoringLayer?.id;
  useEffect(()=>{
    if(!canvasCreateMode||canvasCreateDraft)return;
    const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape'){setCanvasCreateMode(false);setNotice('已退出画布建点');}};
    window.addEventListener('keydown',cancel);return()=>window.removeEventListener('keydown',cancel);
  },[canvasCreateMode,canvasCreateDraft]);
  useEffect(()=>{
    if(!canvasLinkMode)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);setNotice('已退出连线工具');}
    };
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[canvasLinkMode]);
  useEffect(()=>{
    if(!relationChoice)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      event.preventDefault();event.stopImmediatePropagation();
      if(relationChoiceBusyRef.current)return;
      invalidateRelationChoice();
      if(relationChoice.canvas){setCanvasLinkMode(false);setCanvasLinkStart(undefined);setNotice('已退出连线工具');}
    };
    window.addEventListener('keydown',cancel,true);return()=>window.removeEventListener('keydown',cancel,true);
  },[relationChoice]);
  useEffect(()=>{
    if(!canvasMoveMode)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!canvasDragSession.current){setCanvasMoveMode(false);setNotice('已退出移动工具');}
    };
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[canvasMoveMode]);
  useEffect(()=>{
    const current=canvasSelectionRef.current.at(-1),scopeChanged=canvasSelectionScope.current!==viewScopeId;
    canvasSelectionScope.current=viewScopeId;
    if(!scopeChanged&&current?.recordId===selected&&current.renderId===selectedNodeRenderId||
      !scopeChanged&&!current&&!selected)return;
    const next=selected?[{recordId:selected,...(selectedNodeRenderId?{renderId:selectedNodeRenderId}:{})}]:[];
    canvasSelectionRef.current=next;setCanvasSelection(next);
  },[selected,selectedNodeRenderId,viewScopeId]);
  const revealedRouteLayer=routeReveal&&routeReveal.viewScope===viewScopeId?routeReveal.layerId:undefined;
  const revealedEditingLayer=editingReveal&&editingReveal.viewScope===viewScopeId?editingReveal.layerId:undefined;
  const versionedDepth=ws?.exchangeState?.raw.formatVersion==='0.5.3';
  const canvasReveal=reveal?.layerId??(layerWorkspaceMode==='edit'?revealedEditingLayer:revealedRouteLayer);
  const legacyCanvas=useAuthoredCanvas(authoredConfig&&!versionedDepth?viewScopeId:undefined,ws?.view,wsSnapshot,ws?.presentation,selected,canvasReveal);
  const versionedCanvas=useVersionedAuthoredCanvas(authoredConfig&&versionedDepth?viewScopeId:undefined,ws??undefined,revision,selected,canvasReveal);
  const authoredCanvas=versionedDepth?versionedCanvas:legacyCanvas;
  const spatialProjectionPending=renderer==='3d'&&!!(versionedDepth&&authoredConfig&&!versionedCanvas.scene);
  useEffect(()=>{
    const pending=pendingDragPositions.current,scene=authoredCanvas.scene;
    if(!pending)return;
    if(authoredCanvas.error){pendingDragPositions.current=undefined;setCanvasDragPreview(undefined);return;}
    if(!scene)return;
    if(pending.every(item=>{
      const position=scene.config.nodeDisplays.find(node=>node.id===item.id)?.position;
      return position?.x===item.position.x&&position.y===item.position.y;
    })){pendingDragPositions.current=undefined;setCanvasDragPreview(undefined);}
  },[authoredCanvas.scene,authoredCanvas.error]);
  const currentCanvasPositions=canvasDragPreview?.positions??authoredCanvas.scene?.positions;
  const currentSpatialProjection=useMemo(()=>{
    const scene=authoredCanvas.scene;
    if(!scene||!canvasDragPreview)return scene?.projection;
    return {...scene.projection,nodes:scene.projection.nodes.map(node=>{
      const point=canvasDragPreview.positions.get(node.renderId);
      if(!point)return node;
      const position:[number,number,number]=[point.x*scene.unitScale,-point.y*scene.unitScale,node.position[2]];
      return {...node,position,anchorPosition:[...position] as [number,number,number]};
    })};
  },[authoredCanvas.scene,canvasDragPreview]);
  const renderIdForSelection=(item:CanvasSelectionItem)=>item.renderId??
    authoredCanvas.scene?.graph.nodes.find(node=>node.entityId===item.recordId&&node.layerId===authoringLayer?.id)?.renderId??
    authoredCanvas.scene?.graph.nodes.find(node=>node.entityId===item.recordId)?.renderId??`record:${item.recordId}`;
  const selectedCanvasRenderIds=useMemo(()=>new Set(canvasSelection.map(renderIdForSelection)),[canvasSelection,authoredCanvas.scene,authoringLayer?.id]);
  const focusedNodeRenderId=authoredCanvas.scene?.graph.nodes.some(node=>node.renderId===selectedNodeRenderId&&node.entityId===selected)
    ?selectedNodeRenderId:undefined;
  const authoredNodeStyles=useMemo(()=>{
    if(!ws||!wsSnapshot||!authoredConfig)return undefined;
    try{return {value:buildAuthoredCanvasNodeStyles(ws.view,wsSnapshot,ws.editor.schema.toJSON(),{
      recordName:id=>getName(wsSnapshot.records.get(id),ws.presentation)||'找不到原记录',
      sourceName:id=>referenceText(wsSnapshot.sources.get(id)?.title)||'找不到原来源',
    })};}
    catch(error){return {error:String(error)};}
  },[ws?.view,wsSnapshot,ws?.editor,ws?.presentation,authoredConfig]);
  const authoredLabels=useMemo(()=>{
    const scene=authoredCanvas.scene;
    if(!scene||!wsSnapshot)return;
    const counts=new Map<string,number>();
    for(const node of scene.graph.nodes)if(node.entityId)counts.set(node.entityId,(counts.get(node.entityId)??0)+1);
    const names=new Map(scene.config.layers.map(layer=>[layer.id,layer.name]));
    return new Map(scene.graph.nodes.flatMap(node=>{
      if(!node.entityId)return [];
      const style=authoredNodeStyles?.value?.styles.get(node.renderId),multiple=(counts.get(node.entityId)??0)>1;
      if(!style&&!multiple)return [];
      const name=getName(wsSnapshot.records.get(node.entityId),ws?.presentation)||'未命名记录';
      const layer=multiple?names.get(node.layerId):undefined;
      const stage=authoredNodeLabelStage(zoom,node.renderId,focusedNodeRenderId);
      return [[node.renderId,style?authoredNodeLabel(style,stage,name,layer):[name,layer].filter(Boolean).join(' · ')] as const];
    }));
  },[authoredCanvas.scene,wsSnapshot,ws?.presentation,authoredNodeStyles,zoom,focusedNodeRenderId]);
  const snapshot=wsSnapshot;
  const workspaceCitations=useMemo(()=>snapshot?readWorkspaceCitations(ws?.exchangeState,snapshot):undefined,[ws?.exchangeState,snapshot]);
  const types=useMemo(()=>ws?.editor.schema.listRecordTypes()??[],[ws]);
  const relationTypes=useMemo(()=>ws?.editor.schema.toJSON().relationTypes??[],[ws]);
  const typeOptions=useMemo(()=>disambiguateOptions(types.map(type=>({id:type.id,label:type.label??'未命名类型',
    context:type.fields.map(field=>field.label??field.id).slice(0,4).join('、'),
  }))),[types]);
  const relationTypeOptions=useMemo(()=>disambiguateOptions(relationTypes.map(type=>({id:type.id,label:type.label??'未命名关系类型',
    context:Object.entries(type.roles).map(([role,definition])=>roleLabel(role,definition.label)).slice(0,4).join('、'),
  }))),[relationTypes]);
  const relationsList=useMemo(()=>wsSnapshot?[...wsSnapshot.relations.values()]:[],[wsSnapshot]);
  const canvasRoleName=useMemo(()=>(relationId:string,role:string)=>{
    const typeId=wsSnapshot?.relations.get(relationId)?.typeId;
    return roleLabel(role,relationTypes.find(type=>type.id===typeId)?.roles[role]?.label);
  },[wsSnapshot,relationTypes]);
  const canvasStyles=useMemo(()=>{
    if(renderer!=='2d'||!ws||!wsSnapshot||!authoredConfig)return undefined;
    try{return {value:buildAuthoredCanvasEdgeStyles(ws.view,wsSnapshot.records,relationsList,canvasRoleName)};}
    catch(error){return {error:String(error)};}
  },[renderer,ws?.view,wsSnapshot,authoredConfig,relationsList,canvasRoleName]);
  const selectedRelation=snapshot?.relations.get(selectedRelationId);
  useEffect(()=>clearRelationSelection(),[selected]);
  const [contextId,setContextId]=useState('');
  const [unitScope,setUnitScope]=useState<{contextId:string;sectionId:string}>();
  const [unitTrail,setUnitTrail]=useState<{sectionId:string;recordId:string}[]>([]);
  const [entryAnchor,setEntryAnchor]=useState('');
  const [returnPath,setReturnPath]=useState<{from:string;to:string}>();
  const previousAtlasScale=useRef<number|undefined>(undefined);
  const context=ws?.contexts?.find(item=>item.context.id===contextId);
  const scopedSection=unitScope&&unitScope.contextId===contextId?context?.sections.find(section=>section.id===unitScope.sectionId):undefined;
  const contextPolicy=useMemo(()=>ws?.view.contextProjection?parseContextProjectionConfig(ws.view.contextProjection):null,[ws?.view]);
  const spatialControls=useRef<SpatialHandle|null>(null);
  const pendingPanelFocus=useRef<string|undefined>(undefined);
  const [spatialReady,setSpatialReady]=useState(false);
  const overviewLevel=contextPolicy?.levels.find(level=>level.contextVisible&&level.sections==='headers');
  const entryContexts=overviewLevel?(ws?.contexts??[]).filter(item=>
    item.context.id!==contextId&&item.context.macroAnchorIds.includes(selected)):[];
  function openContextFromAnchor(id:string){
    if(!overviewLevel)return;
    const target=(overviewLevel.minScale+overviewLevel.maxScale)/2;
    setContextId(id);
    setUnitScope(undefined);setUnitTrail([]);
    setEntryAnchor(selected);
    setReturnPath(undefined);
    changeMode('context');
    if(renderer==='3d')spatialControls.current?.zoomTo(target);
    else {setZoom(target);atlas.current?.zoomTo(target);}
  }
  function focusContextRecord(recordId:string){
    setSelected(recordId);
    if(renderer==='3d'){
      if(recordId===selected)spatialControls.current?.focus(recordId);
      else pendingPanelFocus.current=recordId;
    }
  }
  function exploreContextMember(recordId:string,activity:boolean){
    setSelected(recordId);
    const level=contextPolicy?.levels.find(level=>level.memberships===(activity?'activities':'all'));
    if(!level||zoom>=level.minScale)return;
    const target=(level.minScale+Math.min(level.maxScale,level.minScale+.5))/2;
    if(renderer==='3d')spatialControls.current?.zoomTo(target);
    else {setZoom(target);atlas.current?.zoomTo(target);}
  }
  function exploreSection(sectionId:string){
    if(!context)return;
    const members=context.memberships.filter(member=>member.sectionId===sectionId&&
      member.status!=='rejected'&&member.subject.kind!=='claim');
    const activity=members.find(member=>member.subject.kind==='activity'||context.context.activityRecordIds.includes(member.subject.id));
    const target=activity??members[0];
    if(!target)return;
    setUnitTrail([]);
    setUnitScope({contextId,sectionId});
    exploreContextMember(target.subject.id,!!activity);
  }
  function followSectionRecord(sectionId:string,recordId=selected){
    if(!scopedSection)return;
    setUnitTrail(trail=>[...trail,{sectionId:scopedSection.id,recordId:selected}]);
    if(recordId!==selected){
      focusContextRecord(recordId);
      exploreContextMember(recordId,false);
    }
    setUnitScope({contextId,sectionId});
  }
  function returnToPreviousSection(){
    const previous=unitTrail.at(-1);
    if(!previous)return;
    setUnitScope({contextId,sectionId:previous.sectionId});
    focusContextRecord(previous.recordId);
    setUnitTrail(trail=>trail.slice(0,-1));
  }
  function contextMacroTarget(recordId:string){
    if(!context?.memberships.some(member=>member.subject.kind!=='claim'&&member.subject.id===recordId&&member.status!=='rejected'))return;
    return resolveMacroRegion(context,{kind:'record',id:recordId}).primaryMacroId;
  }
  function onAtlasZoom(scale:number,fromInput=false){
    const previous=previousAtlasScale.current;
    previousAtlasScale.current=scale;
    setZoom(scale);
    if(authoredConfig){onLayerScaleChange(scale,fromInput);return;}
    if(reveal||!context||!overviewLevel||previous===undefined||previous<overviewLevel.minScale||scale>=overviewLevel.minScale)return;
    const target=contextMacroTarget(selected);
    if(!target||!snapshot?.records.has(target)||target===selected)return;
    setReturnPath({from:selected,to:target});
    setSelected(target);
  }
  function onSpatialZoom(scale:number,fromInput=false){
    setZoom(scale);
    if(!authoredConfig||!fromInput)onLayerScaleChange(scale,fromInput);
  }
  function onLayerScaleChange(scale:number,fromInput:boolean){
    if(fromInput)handleLayerZoom(scale);
    else layerZoomAnchor.current=captureLayerZoomAnchor(viewScopeId,canvasSelectionRef.current.at(-1)?.renderId??selectedNodeRenderId,scale);
  }
  function returnToAtlasEntry(){
    if(!entryAnchor||!overviewLevel)return;
    previousAtlasScale.current=undefined;
    setSelected(entryAnchor);
    atlas.current?.zoomTo(Math.max(MIN_SCALE,overviewLevel.minScale*.8));
  }
  const [contextView,setContextView]=useState<{contextId:string;viewId:string}>();
  const activeContextView=contextView&&contextView.contextId===contextId&&context?.views.some(view=>view.id===contextView.viewId)
    ?contextView.viewId:undefined;
  const contextState=context&&contextPolicy?projectContextAtScale(context,contextPolicy,zoom,selected,activeContextView):undefined;
  const projection=useMemo(()=>{
    if(!snapshot)return null;
    if(authoredConfig&&authoredCanvas.scene)return {...authoredCanvas.scene.graph,level:'overview'};
    const options={zoom,focusIds:[selected],expandedIds:new Set<string>(),viewport:{width:1200,height:750},filters:{}};
    const activeProjector=reveal?previewProjector:projector;
    let graph:GraphProjection;
    if(ws?.view.semanticProjection===undefined){
      graph={...adjacencyProjection.project(snapshot.records,relationsList,{...options,expandedIds:new Set(snapshot.records.keys())}),level:'overview',hiddenCount:0};
    }else{
      graph=activeProjector.project(snapshot.records,relationsList,options);
      if(context&&contextPolicy){
        const state=projectContextAtScale(context,contextPolicy,zoom,selected,activeContextView);
        const members=new Set(state.visibleMembershipIds);
        const ids=new Set(graph.nodes.flatMap(node=>{
          const record=node.entityId?snapshot.records.get(node.entityId):undefined;
          return record&&activeProjector.config.overviewTiers.includes(String(record.fields[activeProjector.config.granularityField]))?[record.id]:[];
        }));
        for(const member of context.memberships)if(members.has(member.id)&&(!scopedSection||member.sectionId===scopedSection.id)&&member.subject.kind!=='claim')ids.add(member.subject.id);
        const organized=adjacencyProjection.project(snapshot.records,relationsList,{...options,focusIds:[],expandedIds:ids});
        graph={...organized,level:graph.level,hiddenCount:snapshot.records.size-ids.size};
      }
    }
    if(!reveal||!snapshot.records.has(reveal.recordId))return graph;
    const ids=new Set(graph.nodes.flatMap(node=>node.entityId?[node.entityId]:[]));
    ids.add(reveal.recordId);
    const expanded=adjacencyProjection.project(snapshot.records,relationsList,{...options,focusIds:[],expandedIds:ids});
    const nodes=new Map([...graph.nodes,...expanded.nodes].map(node=>[node.renderId,node]));
    return {...graph,nodes:[...nodes.values()],edges:expanded.edges,hiddenCount:Math.max(0,snapshot.records.size-ids.size)};
  },[snapshot,relationsList,zoom,selected,projector,previewProjector,reveal,context,contextPolicy,scopedSection,activeContextView,ws?.view.semanticProjection,authoredConfig,authoredCanvas.scene]);
  useEffect(()=>{
    const id=pendingPanelFocus.current;
    if(!id||id!==selected||!spatialReady||!projection?.nodes.some(node=>node.entityId===id))return;
    pendingPanelFocus.current=undefined;
    spatialControls.current?.focus(id);
  },[selected,projection,spatialReady]);
  const renderView=useMemo(()=>{
    if(!ws||!context||!contextPolicy||authoredConfig)return ws?.view;
    const spatial=ws.view.spatial as Record<string,unknown>|undefined;
    const isOverviewRecord=(id:string)=>projector.config.overviewTiers.includes(String(snapshot?.records.get(id)?.fields[projector.config.granularityField]));
    const crossScaleAnchors=context.anchors.flatMap(anchor=>{
      const ids=anchor.subject.kind==='section'
        ?context.memberships.filter(member=>member.sectionId===anchor.subject.id&&member.status!=='rejected'&&member.subject.kind!=='claim').map(member=>member.subject.id)
        :[anchor.subject.id];
      return ids.filter(id=>!isOverviewRecord(id)).map(recordId=>({recordId,macroRecordId:anchor.macroRecordId,weight:anchor.weight??1,mappingType:anchor.basis,basis:anchor.id}));
    });
    const memberIds=new Set(context.memberships.filter(member=>member.status!=='rejected'&&member.subject.kind!=='claim').map(member=>member.subject.id));
    const positions=Object.fromEntries(Object.entries(ws.view.positions).filter(([id])=>
      memberIds.has(id)||isOverviewRecord(id)||id===reveal?.recordId));
    const saved=(ws.view.contextLayouts as Record<string,{positions:ViewDefinition['positions']}>|undefined)?.[context.context.id]?.positions??{};
    const local=Object.fromEntries(Object.entries(saved).filter(([id,point])=>memberIds.has(id)
      && !isOverviewRecord(id)
      && Number.isFinite(point?.x)&&Number.isFinite(point?.y)));
    return {...ws.view,positions:{...positions,...local},contextPositionIds:Object.keys(local),
      contextMemberIds:[...memberIds],crossScaleAnchors,spatial:{...spatial,groups:[]}};
  },[ws?.view,context,contextPolicy,projector,snapshot,authoredConfig,reveal?.recordId]);
  const atlasView=useMemo(()=>{
    if(renderer!=='2d'||!renderView||!snapshot||authoredConfig)return renderView;
    const members=new Set(Array.isArray(renderView.contextMemberIds)?renderView.contextMemberIds:[]);
    const tier=projector.config.granularityField;
    const ids=[...snapshot.records.values()].filter(record=>!context||members.has(record.id)||record.id===reveal?.recordId||
      projector.config.overviewTiers.includes(String(record.fields[tier]))).map(record=>record.id);
    const graph:GraphProjection={nodes:ids.map(entityId=>({entityId,renderId:`record:${entityId}`,kind:'record'})),edges:[]};
    const anchorId=context?.context.macroAnchorIds[0];
    const fixed=context&&renderView.contextLayouts
      ?(renderView.contextLayouts as Record<string,{fixed?:Record<string,Point>}>)[context.context.id]?.fixed??{}
      :{};
    const pinned=Object.values(fixed);
    const positions=Object.fromEntries(Object.entries(renderView.positions).filter(([id,point])=>
      !members.has(id)||Object.hasOwn(fixed,id)||!pinned.some(pin=>Math.hypot(point.x-pin.x,point.y-pin.y)<54)));
    return new IncrementalLayout().compute(graph,{...renderView,positions},{anchorId});
  },[context,projector,renderer,renderView,snapshot,reveal?.recordId,authoredConfig]);
  // The 3D adapter can apply an organization view after the graph projection. Inspect that same adapter
  // while searching, so a node dropped by the renderer is never described as present on the canvas.
  const searchAdapters=useMemo(()=>{
    if(renderer!=='3d'||!search||!ws||!snapshot||!projection||authoredConfig)return undefined;
    const input={view:renderView??ws.view,graph:projection,records:snapshot.records,relations:relationsList,
      selectedId:selected,level:projection.level??'overview',semanticZoom:zoom,presentation:ws.presentation};
    try{
      const organization=reveal?undefined:ws.organization;
      return {current:buildSpatialAdapter({...input,organization}),
        unrestricted:organization?buildSpatialAdapter({...input,organization:undefined}):undefined};
    }catch{return undefined;}
  },[renderer,search,ws,snapshot,projection,renderView,relationsList,selected,zoom,reveal,authoredConfig]);
  function searchVisibility(record:RecordEntity):{visible:boolean;label:string;layerId?:string;locatable?:boolean}{
    const graphVisible=!!projection?.nodes.some(node=>node.entityId===record.id&&node.kind==='record');
    if(authoredConfig){
      if(!authoredCanvas.scene)return {visible:false,label:'画布状态尚未就绪',locatable:false};
      if(graphVisible){
        const savedVisible=authoredConfig.nodeDisplays.some(node=>node.entityId===record.id&&
          authoredConfig.layers.some(layer=>layer.id===node.layerId&&layer.visible));
        return {visible:true,label:'已在画布',layerId:savedVisible?undefined:reveal?.layerId};
      }
      const display=authoredConfig.nodeDisplays.find(node=>node.entityId===record.id);
      const layer=display&&authoredConfig.layers.find(item=>item.id===display.layerId&&!item.visible);
      return layer?{visible:false,label:`已隐藏在「${layer.name}」图层`,layerId:layer.id}
        : {visible:false,label:'当前视图没有此对象的显示',locatable:false};
    }
    const spatialNode=searchAdapters?.current.projection.nodes.find(node=>node.entityId===record.id&&node.kind==='record');
    const layer=spatialNode&&searchAdapters?.current.projection.layers.find(item=>item.id===spatialNode.layerId);
    if(renderer==='3d'&&!searchAdapters)return {visible:false,label:'画布状态尚未就绪'};
    const visible=renderer==='2d'?graphVisible:!!spatialNode&&!!layer&&layer.weightTarget>0;
    if(visible)return {visible:true,label:'已在画布'};
    if(context&&contextPolicy&&ws?.view.semanticProjection!==undefined){
      const tier=record.fields[projector.config.granularityField];
      if(!projector.config.overviewTiers.includes(String(tier))){
        const members=context.memberships.filter(member=>member.subject.kind!=='claim'&&member.subject.id===record.id&&member.status!=='rejected');
        if(!members.length)return {visible:false,label:'不在当前专题中'};
        const scoped=scopedSection?members.filter(member=>member.sectionId===scopedSection.id):members;
        if(!scoped.length)return {visible:false,label:'不在当前研究单元中'};
        const activeView=context.views.find(view=>view.id===activeContextView);
        const included=activeView?scoped.filter(member=>activeView.visibleSectionIds.includes(member.sectionId)&&
          (!activeView.visibleMembershipIds||activeView.visibleMembershipIds.includes(member.id))):scoped;
        if(!included.length)return {visible:false,label:'已被当前研究视角筛选'};
        const expands=contextPolicy.levels.some(level=>level.minScale>zoom&&
          projectContextAtScale(context,contextPolicy,level.minScale,selected,activeContextView).visibleMembershipIds.some(id=>included.some(member=>member.id===id)));
        if(expands)return {visible:false,label:'当前尺度尚未展开'};
      }
    }
    if(renderer==='3d'&&spatialNode&&layer?.weightTarget===0&&spatialNode.semanticLevel>=2)
      return {visible:false,label:'当前尺度尚未展开'};
    if(renderer==='3d'&&graphVisible&&!spatialNode&&searchAdapters?.unrestricted?.projection.nodes.some(node=>node.kind==='record'&&node.entityId===record.id))
      return {visible:false,label:'已被当前视角筛选'};
    return {visible:false,label:'当前未显示'};
  }
  function chooseSearchResult(record:RecordEntity){
    const status=searchVisibility(record);
    if(status.locatable===false)return;
    if(!reveal&&status.visible){
      // Preserve the existing search selection behavior for semantic views; topic entry owns its camera move.
      if(ws?.view.semanticProjection!==undefined)setSelected(record.id);
      else focusContextRecord(record.id);
      if(renderer==='2d'&&record.id===selected)atlas.current?.focus(record.id);
      setSearch('');return;
    }
    if(renderer==='3d'&&(!spatialReady||!spatialControls.current||!authoredCanvas.scene&&!searchAdapters)){setNotice('画布尚未就绪，请稍后重试');return;}
    if(renderer==='2d'&&!atlas.current){setNotice('画布尚未就绪，请稍后重试');return;}
    const camera=renderer==='2d'
      ?{mode:'2d' as const,state:atlas.current!.snapshot()}
      :{mode:'3d' as const,state:spatialControls.current!.snapshot().camera};
    const previous=reveal??{recordId:record.id,selected,selectedRelationId,selectedRelationRenderId,relationPanelSide,contextId,contextView,unitScope,zoom,
      unitTrail:[...unitTrail],entryAnchor,returnPath,camera};
    pendingRevealFocus.current=renderer==='3d'?record.id:undefined;
    setReveal({...previous,recordId:record.id,layerId:status.layerId});
    setSelected(record.id);clearRelationSelection();setSearch('');
    if(renderer==='2d'&&reveal?.recordId===record.id)atlas.current?.focus(record.id);
  }
  function endReveal(){
    if(!reveal)return;
    pendingRevealFocus.current=undefined;
    if(reveal.camera.mode==='3d')spatialControls.current?.restoreCamera(reveal.camera.state);
    pendingRevealRestore.current=reveal;
    setReveal(undefined);setSelected(reveal.selected);setContextId(reveal.contextId);setContextView(reveal.contextView);
    setUnitScope(reveal.unitScope);setUnitTrail(reveal.unitTrail);setEntryAnchor(reveal.entryAnchor);setReturnPath(reveal.returnPath);
    setRelationPanelSide(reveal.relationPanelSide);setZoom(reveal.zoom);
  }
  useEffect(()=>{
    const id=pendingRevealFocus.current;
    if(!id||!reveal||reveal.recordId!==id||selected!==id||renderer!=='3d'||!spatialReady)return;
    pendingRevealFocus.current=undefined;
    if(!spatialControls.current?.locate(id)){
      setNotice('无法在当前画布定位该对象，已返回原视图');
      endReveal();
    }
  },[reveal,selected,renderer,spatialReady,projection,renderView]);
  useEffect(()=>{
    const previous=pendingRevealRestore.current;
    if(!previous||reveal||selected!==previous.selected||contextId!==previous.contextId)return;
    pendingRevealRestore.current=undefined;
    // The selection effect in CanvasAtlas may have begun a focus animation; restore after that effect.
    if(previous.camera.mode==='2d'){
      previousAtlasScale.current=undefined;
      atlas.current?.restore(previous.camera.state);
    }else spatialControls.current?.restoreCamera(previous.camera.state);
    openRelationLine(previous.selectedRelationId,previous.selectedRelationRenderId);
  },[reveal,selected,contextId,atlasView]);
  async function saveWorkspaceState(next:Workspace){
    if(projectReadOnly)throw Error('当前项目为只读，无法修改');
    if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
    writingWorkspace.current=true;
    clearTimeout(autoSaveTimer.current);
    try{
      await saveScopedWorkspace(next);
      latestWorkspace.current=next;
      setWs(next);
    }finally{
      writingWorkspace.current=false;
    }
  }
  function usesUnifiedHistory(current:Workspace){return !shared&&current.exchangeState?.raw.formatVersion==='0.5.3';}
  function withNewLayerDepth(current:Workspace,config:AuthoredDisplayConfig):AuthoredDisplayConfig{
    const before=inspectAuthoredDisplay(current.view);
    if(before.status==='occupied')throw Error('图层字段已被其他数据占用');
    const oldIds=new Set(before.status==='authored'?before.config.layers.map(layer=>layer.id):[]);
    let working:AuthoredDisplayConfig={...config,layers:config.layers.filter(layer=>oldIds.has(layer.id))};
    for(const layer of config.layers){
      if(oldIds.has(layer.id))continue;
      working=Object.hasOwn(layer,'mailuoLayerDepth')?{...working,layers:[...working.layers,layer]}:
        createAuthoredLayerWithDepth(working,layer);
    }
    const byId=new Map(working.layers.map(layer=>[layer.id,layer]));
    return {...config,layers:config.layers.map(layer=>byId.get(layer.id)!)};
  }
  function historyApiFor(key:string){
    return createWorkspaceHistoryApi(createBrowserWorkspaceHistoryStore({key,
      expectedWorkspace:()=>cacheBaselines.current.get(key) as SavedWorkspace|undefined,
      stillCurrent:()=>cacheKeyRef.current===key,
      onPublish:saved=>{cacheBaselines.current.set(key,saved);},
    }));
  }
  async function bindHistory(current:Workspace){
    const key=cacheKeyRef.current,cached=unifiedHistory.current;
    if(cached?.key===key&&cached.session.workspaceId===current.id)return cached;
    await cacheQueue.current;
    const api=historyApiFor(key);
    let session:WorkspaceSession;
    try{session=await api.loadWorkspaceSession(current.id);}
    catch(error){
      if(!(error instanceof Error)||!error.message.includes('history workspace is unavailable'))throw error;
      await saveScopedWorkspace(current,key);
      session=await api.startWorkspaceSession(current.id,await materializeWorkspace(current));
    }
    if(key!==cacheKeyRef.current)throw Error('工作区已切换，请重新操作');
    const binding={key,api,session};unifiedHistory.current=binding;
    setHistoryState({key,canUndo:session.canUndo,canRedo:session.canRedo});
    return binding;
  }
  async function commitUnifiedHistory(current:Workspace,action:HistoryAction){
    if(!usesUnifiedHistory(current)||projectReadOnly)throw Error('当前工作区不能使用统一操作历史');
    if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
    writingWorkspace.current=true;clearTimeout(autoSaveTimer.current);
    try{
      const binding=await bindHistory(current);
      if(!sameValue(await materializeWorkspace(current),binding.session.workspace))
        throw Error('工作区包含尚未纳入统一历史的修改，请保留草稿并重新打开');
      const request={workspaceId:current.id,expectedRevision:binding.session.revision,requestId:crypto.randomUUID(),action};
      const plan=await binding.api.prepareHistoryAction(binding.session,request);
      const result=await binding.api.commitHistoryAction(binding.session,plan);
      binding.session=result.session;
      const saved=cacheBaselines.current.get(binding.key) as SavedWorkspace|undefined;
      if(!saved)throw Error('已提交的工作区缓存不可用，请重新打开');
      const next=workspaceFromLocalSession(saved);
      latestWorkspace.current=next;setWs(next);
      setHistoryState({key:binding.key,canUndo:result.session.canUndo,canRedo:result.session.canRedo});
    }finally{writingWorkspace.current=false;}
  }
  useEffect(()=>{
    unifiedHistory.current=undefined;setHistoryState(undefined);
    if(!ws||!usesUnifiedHistory(ws)||projectReadOnly)return;
    const key=workspaceCacheKey,id=ws.id,api=historyApiFor(key);let active=true;
    void api.loadWorkspaceSession(id).then(session=>{
      if(!active||cacheKeyRef.current!==key)return;
      unifiedHistory.current={key,api,session};setHistoryState({key,canUndo:session.canUndo,canRedo:session.canRedo});
    }).catch(error=>{
      if(active&&!(error instanceof Error&&error.message.includes('history workspace is unavailable')))
        setNotice(`无法恢复操作历史：${error instanceof Error?error.message:String(error)}`);
    });
    return ()=>{active=false;};
  },[workspaceCacheKey,workspace?.id,workspace?.exchangeState?.raw.formatVersion,projectReadOnly,shared]);
  async function commitLayerCreation(current:Workspace,input:LayerCreationInput){
    if(latestWorkspace.current!==current||writingWorkspace.current)throw Error('工作区已变化，请重新操作。');
    const staged=stageLayerAuthoring(current.editor,current.viewEditor,input);
    if(usesUnifiedHistory(current)){
      const display=inspectAuthoredDisplay(staged.viewEditor.view);
      if(display.status!=='authored')throw Error('新建的图层显示不可用');
      await commitUnifiedHistory(current,{kind:'edit',operations:[...input.graphOperations,{type:'view.edit',viewId:current.view.id,
        operations:[{type:'view.setting',key:AUTHORED_DISPLAY_KEY,value:withNewLayerDepth(current,display.config)}]}]});
      return;
    }
    const next:Workspace={...current,editor:staged.editor,view:staged.viewEditor.view,viewEditor:staged.viewEditor,
      presentation:resolvePresentation(staged.editor.schema.toJSON(),staged.viewEditor.view),
      viewEditors:current.viewEditors.map(view=>view===current.viewEditor?staged.viewEditor:view),implicitView:false,
      coordinatedLayerHistory:[...current.coordinatedLayerHistory??[],{...staged.historyEntry,beforeImplicitView:current.implicitView,afterImplicitView:false}]};
    await saveWorkspaceState(next);
  }
  function canvasCreationTarget(current:Workspace):CanvasNodeTarget{
    const inspected=inspectAuthoredDisplay(current.view);
    if(inspected.status==='absent'&&!current.editor.snapshot.records.size&&!current.editor.snapshot.relations.size)return {kind:'initial'};
    if(inspected.status!=='authored')throw Error('请先在当前视图创建图层。');
    const layer=inspected.config.layers.find(item=>item.id===authoringLayerRef.current);
    if(!layer)throw Error('请先选择当前编辑层。');
    if(!layer.visible)throw Error('目标图层已隐藏，请先显示图层。');
    return {kind:'existing',layerId:layer.id,visible:true};
  }
  const blankCreation:CanvasBlankCreation|undefined=canvasCreateMode&&!canvasCreateDraft&&!projectReadOnly?{
    depth:renderer==='3d'&&versionedDepth&&authoringLayer?authoredCanvas.scene?.projection.layers.find(layer=>layer.id===authoringLayer.id)?.depth??0:0,
    onPlace:(position,anchor)=>{
      const current=latestWorkspace.current;
      if(!current||!viewScopeId||writingWorkspace.current){setNotice('工作区尚未准备好，请稍后重试。');return;}
      if(renderer==='3d'&&versionedDepth&&authoringLayer&&!authoredCanvas.scene?.projection.layers.some(layer=>layer.id===authoringLayer.id)){
        setNotice('图层场景正在准备，请稍后重试。');return;
      }
      if(!position){setNotice('无法在当前图层确定位置，请调整视角后重试。');return;}
      try{
        const target=canvasCreationTarget(current);
        setCanvasCreateDraft({viewScope:viewScopeId,position,anchor,target,baseline:captureCanvasNodeBaseline(current.editor,current.viewEditor,target)});
      }catch(error){setNotice(error instanceof Error?error.message:String(error));}
    },
  }:undefined;
  async function commitCanvasNode(name:string){
    const draft=canvasCreateDraft,current=latestWorkspace.current;
    if(!draft||!current||projectReadOnly||draft.viewScope!==viewScopeId||writingWorkspace.current)throw Error('工作区已变化，请重新选择位置。');
    const target=canvasCreationTarget(current);
    assertCanvasNodeBaseline(current.editor,current.viewEditor,draft.baseline,target);
    const plan=planCanvasNodeCreation(current.editor,current.viewEditor,{target,position:draft.position,name});
    await commitLayerCreation(current,plan.input);
    setAuthoringLayerId(plan.layerId);setTypeId(plan.typeId);
    setSelected(plan.recordId);setSelectedNodeRenderId(JSON.stringify(['node-display',current.view.id,plan.displayId]));
    setNotice('已创建节点');
  }
  function layerForCreation(){
    if(!authoringLayer)throw Error('请先创建一个图层。');
    if(!authoringLayer.visible)throw Error('请先显示目标图层，或选择一个可见图层。');
    return authoringLayer.id;
  }
  async function persistViewChange(edit:WorkspaceViewEdit){
    if(!ws)return;
    if(usesUnifiedHistory(ws)){
      await commitUnifiedHistory(ws,edit==='undo'||edit==='redo'?{kind:edit}:
        {kind:'edit',operations:[{type:'view.edit',viewId:ws.view.id,operations:[edit]}]});
      if(mode==='position')clearEditorDraft();
      setNotice(edit==='undo'?'已撤销':edit==='redo'?'已重做':'已保存布局');return;
    }
    const next=stageWorkspaceViewEdit(ws,edit);
    if(next===ws)return;
    await saveWorkspaceState(next);
    if(mode==='position')clearEditorDraft();
    setNotice('已保存布局');
  }
  async function commitCitation(edit:CitationEdit){
    if(!ws||shared||projectReadOnly||writingWorkspace.current)throw Error('当前工作区暂时不能保存引文，请稍后重试。');
    writingWorkspace.current=true;
    clearTimeout(autoSaveTimer.current);
    setSavingCitation(true);
    try{
      const next=await stageWorkspaceCitationEdit(ws,edit);
      await saveScopedWorkspace(next);
      setWs(next);
      clearEditorDraft();
      setNotice(edit.type==='source.version.upsert'?'已保存正文版本':'已保存引文');
    }finally{
      writingWorkspace.current=false;
      setSavingCitation(false);
    }
  }
  async function openVersionedCopy(){
    if(!ws||shared||projectReadOnly||ws.exchangeState||writingWorkspace.current)return;
    writingWorkspace.current=true;
    clearTimeout(autoSaveTimer.current);
    setSavingCitation(true);
    try{
      const expectedRevision=revisionClock.current;
      const entry=newWorkspaceEntry();
      const copy=await createVersionedWorkspaceCopy(ws,entry.id);
      await saveScopedWorkspace(ws);
      await createWorkspaceCache(captureWorkspaceCache(copy),entry.id,{name:'工作区副本 · 来源正文与引文'});
      if(expectedRevision!==revisionClock.current)throw Error('工作区在准备副本时发生变化，请重试');
      allowNavigation.current=true;window.location.assign(entry.href);
    }catch(error){
      setNotice(`未能创建工作区副本：${error instanceof Error?error.message:String(error)}`);
    }finally{
      writingWorkspace.current=false;
      setSavingCitation(false);
    }
  }
  const transact=(fn:(ed:WorkspaceEditor)=>EditOperation[],after?:(operations:EditOperation[])=>void)=>{
    if(!ws||projectReadOnly)return;
    if(writingWorkspace.current){setNotice('请等待当前工作区操作完成');return;}
    try{
      const operations=fn(ws.editor);
      if(usesUnifiedHistory(ws)){
        void commitUnifiedHistory(ws,{kind:'edit',operations}).then(()=>{
          after?.(operations);clearEditorDraft();setNotice('已更新工作区');
        }).catch(error=>setNotice(`操作未执行：${String(error)}`));
        return;
      }
      executeGraphBatch(ws.editor,operations);setRevision(x=>x+1);after?.(operations);clearEditorDraft();setNotice('已更新工作区');
    }
    catch(error){setNotice(`操作未执行：${String(error)}`);}
  };
  const selectedRecord=snapshot?.records.get(selected),selectedName=getName(selectedRecord,ws?.presentation),chosenType=types.find(x=>x.id===typeId),chosenRelation=relationTypes.find(x=>x.id===relationType);
  const defaultRelation:RelationTypeDefinition={id:'relation.default.pending',version:1,label:'待分类关系',
    roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields:[]};
  const relationDraftType=chosenRelation??(!relationType&&!editingRelation?defaultRelation:undefined);
  const fieldReferences=useMemo(()=>{
    const recordTypes=new Map(types.map(type=>[type.id,type]));
    const layerNames=new Map(authoredConfig?.layers.map(layer=>[layer.id,layer.name]));
    const recordLayers=new Map<string,Set<string>>();
    for(const display of authoredConfig?.nodeDisplays??[]){
      const name=layerNames.get(display.layerId);
      if(!name)continue;
      const names=recordLayers.get(display.entityId)??new Set<string>();
      names.add(name);
      recordLayers.set(display.entityId,names);
    }
    return {
      'source-reference':disambiguateOptions([...snapshot?.sources.values()??[]].map(source=>{
        const locator=[source.archive_id,source.uri,source.url].find(value=>typeof value==='string'&&value.trim());
        return {id:source.id,label:referenceText(source.title)||'未命名来源',
          context:[referenceText(source.date),referenceText(locator,96)].filter(Boolean).join(' · ')};
      })),
      'record-reference':disambiguateOptions([...snapshot?.records.values()??[]].map(record=>{
        const name=getName(record,ws?.presentation);
        const label=name||'未命名记录';
        const type=recordTypes.get(record.typeId);
        const details=(type?.fields??[]).flatMap(field=>{
          if(field.dataType==='record-reference'||field.dataType==='source-reference')return [];
          const value=referenceText(record.fields[field.id],48);
          return value&&value!==label?[value]:[];
        });
        const layers=[...recordLayers.get(record.id)??[]].slice(0,2);
        return {id:record.id,label,context:[type?.label,...layers,...new Set(details)].filter(Boolean).slice(0,5).join(' · ')};
      })),
    };
  },[snapshot,ws?.presentation,types,authoredConfig]);
  const referenceRecordNames=useMemo(()=>new Map(fieldReferences['record-reference'].map(option=>[option.id,option.label])),[fieldReferences]);
  const referenceSourceNames=useMemo(()=>new Map(fieldReferences['source-reference'].map(option=>[option.id,option.label])),[fieldReferences]);
  function referencesFor(field:FieldDefinition){
    if(field.dataType==='source-reference'||field.dataType==='record-reference')return fieldReferences[field.dataType];
  }
  const relationRolePick=mode==='relation'&&activeRelationRole!==null
    ?relationDraftType?.roles[activeRelationRole]
    :undefined;
  const pickingRelationRole=!!relationRolePick;
  useEffect(()=>{
    if(!pickingRelationRole)return;
    const cancelPick=(event:KeyboardEvent)=>{
      if(event.key==='Escape')setActiveRelationRole(null);
    };
    window.addEventListener('keydown',cancelPick);
    return ()=>window.removeEventListener('keydown',cancelPick);
  },[pickingRelationRole]);
  function selectCanvasRecord(id:string|null,renderId?:string,additive=false){
    if(canvasLinkMode){
      if(!id||!renderId||!ws||writingWorkspace.current)return;
      const node=authoredCanvas.scene?.graph.nodes.find(candidate=>candidate.renderId===renderId&&'nodeDisplayId' in candidate);
      if(!node||!('nodeDisplayId' in node)){setNotice('请点选图层中的节点。');return;}
      if(!canvasLinkStart){
        setCanvasLinkStart({nodeDisplayId:node.nodeDisplayId,name:referenceRecordNames.get(id)??'未命名节点'});
        const next=[{recordId:id,renderId,nodeDisplayId:node.nodeDisplayId}];canvasSelectionRef.current=next;setCanvasSelection(next);
        setSelected(id);setSelectedNodeRenderId(renderId);setNotice('请选择同一图层中的终点。');
      }else void finishCanvasLink(ws,canvasLinkStart.nodeDisplayId,node.nodeDisplayId);
      return;
    }
    if(!relationRolePick||activeRelationRole===null){
      const current=canvasSelectionRef.current.length?canvasSelectionRef.current:selected?[{recordId:selected,...(selectedNodeRenderId?{renderId:selectedNodeRenderId}:{})}]:[];
      const previous=current.map(item=>item.renderId||(!authoredConfig&&renderer==='2d')?item:{...item,renderId:renderIdForSelection(item)});
      const selectedDisplay=renderId?authoredCanvas.scene?.graph.nodes.find(node=>node.renderId===renderId&&'nodeDisplayId' in node):undefined;
      const next=updateCanvasSelection(previous,id?{recordId:id,...(renderId?{renderId}:{}),
        ...(selectedDisplay&&'nodeDisplayId' in selectedDisplay?{nodeDisplayId:selectedDisplay.nodeDisplayId}:{})}:null,additive?'toggle':'replace');
      canvasSelectionRef.current=next;setCanvasSelection(next);
      const lead=next.at(-1),leadId=lead?.recordId??null,leadRenderId=lead?.renderId;
      const display=leadRenderId?authoredCanvas.scene?.graph.nodes.find(node=>node.renderId===leadRenderId):undefined;
      const actualZoom=renderer==='3d'?spatialControls.current?.snapshot().zoom:atlas.current?.snapshot().scale;
      layerZoomAnchor.current=captureLayerZoomAnchor(viewScopeId,leadRenderId,actualZoom??zoom);
      layerZoomIntent.current=undefined;
      latestNodeDisplay.current=display&&'nodeDisplayId' in display?display.nodeDisplayId:undefined;
      clearRelationSelection();
      setDeletePrompt(undefined);
      if(mode==='position'&&leadId!==selected){setPlacingPosition(false);setPositionDisplayId(undefined);setMode('explore');}
      setSelected(leadId??'');
      setSelectedNodeRenderId(leadRenderId);
      return;
    }
    if(!id)return;
    addRelationParticipant(activeRelationRole,id);
  }
  function matchingRelations(current:Workspace,participants:string[],canvas:boolean){
    const wanted=[...participants].sort();
    if(canvas&&(wanted.length!==2||wanted[0]===wanted[1]))return [];
    return [...current.editor.snapshot.relations.values()].filter(relation=>{
      const entries=Object.values(relation.roles).flat();
      return (!canvas||entries.length===2)&&sameValue([...entries].sort(),wanted);
    });
  }
  async function offerRelationChoice(current:Workspace,layerId:string,candidates:RelationEntity[],detail:Pick<RelationChoiceState,'canvas'|'form'>){
    const key=cacheKeyRef.current,draftRevision=draftClock.current,activeLayerId=authoringLayerRef.current,generation=relationChoiceGeneration.current,baseline=await materializeWorkspace(current);
    if(latestWorkspace.current!==current||key!==cacheKeyRef.current||draftClock.current!==draftRevision||authoringLayerRef.current!==activeLayerId||relationChoiceGeneration.current!==generation||writingWorkspace.current)throw Error('工作区或输入已变化，请重新操作。');
    setRelationChoice({workspace:current,baseline,key,layerId,activeLayerId,draftRevision,generation,candidates:structuredClone(candidates),selected:candidates.length===1?candidates[0]!.id:'',bindings:{},...detail});
  }
  async function checkRelationChoice(choice:RelationChoiceState){
    const current=latestWorkspace.current;
    if(!current||current!==choice.workspace||cacheKeyRef.current!==choice.key||draftClock.current!==choice.draftRevision||authoringLayerRef.current!==choice.activeLayerId||relationChoiceGeneration.current!==choice.generation||projectReadOnly||layerWorkspaceMode!=='edit'||
      !sameValue(await materializeWorkspace(current),choice.baseline))throw Error('工作区或候选关系已变化，请取消后重新选择；输入仍然保留。');
    if(latestWorkspace.current!==current||draftClock.current!==choice.draftRevision||authoringLayerRef.current!==choice.activeLayerId||relationChoiceGeneration.current!==choice.generation||cacheKeyRef.current!==choice.key)throw Error('工作区或输入已变化，请取消后重新选择；输入仍然保留。');
    return current;
  }
  async function acceptRelationChoice(kind:'reference'|'new'){
    const choice=relationChoice;if(!choice||writingWorkspace.current||relationChoiceBusyRef.current)return;
    relationChoiceBusyRef.current=true;setRelationChoiceBusy(true);
    try{
      const current=await checkRelationChoice(choice);
      if(kind==='new'){
        if(choice.canvas){await commitLayerCreation(current,choice.canvas.plan);setCanvasLinkStart(undefined);}
        else if(choice.form){await commitNewRelation(current,choice.form.operations,choice.form.newTypeId);}
      }else{
        const relation=choice.candidates.find(item=>item.id===choice.selected),live=relation&&current.editor.snapshot.relations.get(relation.id);
        if(!relation||!live||!sameValue(live,relation))throw Error('候选关系已变化，请重新选择。');
        const inspected=inspectAuthoredDisplay(current.view);
        if(inspected.status!=='authored'||!inspected.config.layers.some(layer=>layer.id===choice.layerId&&layer.visible))throw Error('目标图层已变化，请重新选择。');
        const config=inspected.config;
        const branches=Object.entries(relation.roles).flatMap(([role,ids])=>ids.map((participantId,index)=>{
          const matches=config.nodeDisplays.filter(node=>node.layerId===choice.layerId&&node.entityId===participantId);
          const chosen=choice.canvas?[choice.canvas.sourceDisplayId,choice.canvas.targetDisplayId].find(id=>matches.some(node=>node.id===id)):
            matches.length===1?matches[0]!.id:choice.bindings[JSON.stringify([role,index])];
          if(!chosen||!matches.some(node=>node.id===chosen))throw Error(`请选择「${referenceRecordNames.get(participantId)??'所选节点'}」的具体显示。`);
          return {id:`branch:${crypto.randomUUID()}`,role,participantId,nodeDisplayId:chosen};
        }));
        await saveAuthoredLayers({...config,relationDisplays:[...config.relationDisplays,{id:`relation-display:${crypto.randomUUID()}`,relationId:relation.id,layerId:choice.layerId,branches}]});
        if(choice.canvas)setCanvasLinkStart(undefined);
        else{setRelationDisplayChoices({});showRelation('');clearEditorDraft();}
      }
      invalidateRelationChoice();setNotice(kind==='reference'?'已引用已有关系':'已建立关系');
    }catch(error){const message=error instanceof Error?error.message:String(error);
      setRelationChoice({...choice,error:/stale|baseline changed|其他标签页|缓存已变化/i.test(message)?'工作区已变化，请取消后重新选择；输入仍然保留。':message});}
    finally{relationChoiceBusyRef.current=false;setRelationChoiceBusy(false);}
  }
  async function finishCanvasLink(current:Workspace,sourceDisplayId:string,targetDisplayId:string){
    try{
      const defaults=relationTypes.filter(isDefaultLinkType);
      const existing=isDefaultLinkType(chosenRelation)?chosenRelation:defaults.length===1?defaults[0]:undefined;
      const typeId=existing?.id??`relation.default.${crypto.randomUUID()}`;
      const planned=planCanvasLink(current.editor,current.view,{sourceDisplayId,targetDisplayId,typeId,
        relationId:`user-relation:${crypto.randomUUID()}`,displayId:`relation-display:${crypto.randomUUID()}`,
        sourceBranchId:`branch:${crypto.randomUUID()}`,targetBranchId:`branch:${crypto.randomUUID()}`});
      const config=inspectAuthoredDisplay(current.view);
      if(config.status!=='authored')throw Error('当前图层不可用');
      const source=config.config.nodeDisplays.find(node=>node.id===sourceDisplayId),target=config.config.nodeDisplays.find(node=>node.id===targetDisplayId);
      if(!source||!target)throw Error('节点显示已变化，请重新选择。');
      const candidates=matchingRelations(current,[source.entityId,target.entityId],true);
      if(candidates.length){await offerRelationChoice(current,source.layerId,candidates,{canvas:{sourceDisplayId,targetDisplayId,plan:planned}});return;}
      await commitLayerCreation(current,planned);
      setRelationType(typeId);setCanvasLinkStart(undefined);setNotice('已建立关系，可继续选择下一条线的起点。');
    }catch(error){setNotice(`关系未建立：${error instanceof Error?error.message:String(error)}`);}
  }
  function openLayerCopy(){
    if(!ws||!authoredConfig||writingWorkspace.current)return;
    try{
      const resources=readWorkspaceCitations(ws.exchangeState,ws.editor.snapshot);
      if(resources?.error)throw Error('无法读取当前引文，不能安全复制。');
      const selected=canvasSelectionRef.current;
      if(!selected.length)throw Error('请先选择节点。');
      const ids=selected.map(item=>{
        const matches=authoredConfig.nodeDisplays.filter(node=>node.entityId===item.recordId);
        if(!item.nodeDisplayId&&!item.renderId&&matches.length!==1)
          throw Error('这个对象有多处显示，请先在画布中选择具体的一处。');
        const projection=item.renderId?authoredCanvas.scene?.graph.nodes.find(node=>node.renderId===item.renderId&&node.entityId===item.recordId&&'nodeDisplayId' in node):undefined;
        const displayId=item.nodeDisplayId??(projection&&'nodeDisplayId' in projection?projection.nodeDisplayId:!item.renderId?matches[0]?.id:undefined);
        if(!displayId||!authoredConfig.nodeDisplays.some(node=>node.id===displayId&&node.entityId===item.recordId))
          throw Error('无法确定某个节点的具体显示，请在图层中重新选择。');
        return displayId;
      });
      if(new Set(ids).size!==ids.length)throw Error('存在重复的节点显示，请重新选择。');
      setCanvasLinkMode(false);setCanvasLinkStart(undefined);setCanvasMoveMode(false);
      canvasDragSession.current=undefined;setCanvasDragPreview(undefined);setCopyDisplayIds(ids);
    }catch(error){setNotice(`无法复制：${error instanceof Error?error.message:String(error)}`);}
  }
  async function previewLayerCopy(request:CitationPreservingCopyRequest,allocate:CitationCopyIdFactory){
    const current=latestWorkspace.current,key=cacheKeyRef.current,selection=structuredClone(canvasSelectionRef.current);
    copyPlanRef.current=undefined;
    if(!current||!usesUnifiedHistory(current)||writingWorkspace.current)throw Error('工作区已变化，请重新预览。');
    const baseline=await materializeWorkspace(current);
    if(latestWorkspace.current!==current||key!==cacheKeyRef.current||!await workspaceCacheMatches(key,cacheBaselines.current.get(key)))throw Error('工作区已变化，请重新预览。');
    const inspected=inspectAuthoredDisplay(current.view);if(inspected.status!=='authored')throw Error('当前图层不可用。');
    let config=inspected.config;
    const targets=request.targets.map(target=>{
      if(!target.newLayer)return target;
      config=createAuthoredLayerWithDepth(config,target.newLayer);
      return {...target,newLayer:config.layers.find(layer=>layer.id===target.newLayer!.id)!};
    });
    const plan=await planWorkspaceSelectionCopy(baseline as VersionedCopyWorkspace,{...request,targets},allocate);
    if(latestWorkspace.current!==current||key!==cacheKeyRef.current||!sameValue(await materializeWorkspace(current),baseline)||
      !await workspaceCacheMatches(key,cacheBaselines.current.get(key))||!sameValue(canvasSelectionRef.current,selection))throw Error('工作区已变化，请重新预览。');
    copyPlanRef.current={key,plan,selection};
    return plan;
  }
  async function applyLayerCopy(plan:SelectedLayerCopyPreview|CitationPreservingCopyPlan){
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current)throw Error('工作区正在更新，请稍后重试。');
    if('format' in plan&&plan.format==='mailuo-citation-preserving-copy'){
      const prepared=copyPlanRef.current;
      if(!prepared||prepared.plan!==plan||prepared.key!==cacheKeyRef.current||!sameValue(prepared.selection,canvasSelectionRef.current)||
        !sameValue(await materializeWorkspace(current),plan.baseline)||!await workspaceCacheMatches(prepared.key,cacheBaselines.current.get(prepared.key))||
        latestWorkspace.current!==current||prepared.key!==cacheKeyRef.current||!sameValue(prepared.selection,canvasSelectionRef.current))
        throw Error('工作区已变化，请重新预览。');
      await commitUnifiedHistory(current,{kind:'copy-selection',plan});setNotice(`已复制 ${plan.nodes.length} 个节点显示和 ${plan.relations.length} 条关系`);return;
    }
    const resources=readWorkspaceCitations(current.exchangeState,current.editor.snapshot);
    if(resources?.error)throw Error('无法读取当前引文，不能安全复制。');
    const citations=[...resources?.evidence?.citations.values()??[]];
    const staged=stageSelectedLayerCopy(current.editor,current.viewEditor,plan as SelectedLayerCopyPreview,citations);
    const next:Workspace={...current,editor:staged.editor,view:staged.viewEditor.view,viewEditor:staged.viewEditor,
      viewEditors:current.viewEditors.map(view=>view===current.viewEditor?staged.viewEditor:view),implicitView:false,
      presentation:resolvePresentation(staged.editor.schema.toJSON(),staged.viewEditor.view),
      ...(staged.historyEntry?{coordinatedLayerHistory:[...current.coordinatedLayerHistory??[],staged.historyEntry]}:{})};
    await saveWorkspaceState(next);setNotice(`已复制 ${plan.nodes.length} 个节点显示和 ${plan.relations.length} 条关系`);
  }
  function addRelationParticipant(role:string,id:string){
    const rule=relationDraftType?.roles[role];
    const record=snapshot?.records.get(id);
    if(!record||!rule){
      setNotice('请选择一个知识记录作为关系端点');
      return;
    }
    const label=getName(record,ws?.presentation)||id;
    if(rule.allowedTypes?.length&&!rule.allowedTypes.includes(record.typeId)){
      setNotice(`「${label}」的类型不符合「${roleLabel(role,rule.label)}」角色要求`);
      return;
    }
    const ids=relRoles[role]??[];
    if(ids.includes(id))return;
    if(rule.max!==undefined&&ids.length>=rule.max&&rule.max!==1){
      setNotice(`「${roleLabel(role,rule.label)}」角色最多可选 ${rule.max} 个记录`);
      return;
    }
    setRelRoles(previous=>({...previous,[role]:rule.max===1?[id]:[...ids,id]}));
    setSharedReview(undefined);
    setNotice(`已为「${roleLabel(role,rule.label)}」选择「${label}」`);
  }
  const alternatePack=corpusSwitch();
  const semanticConfig=authoredConfig?undefined:ws?.view.semanticProjection as SemanticConfig|undefined;
  const authoredSelection=authoredCanvas.scene?.graph.nodes.flatMap(node=>
    'nodeDisplayId' in node&&node.entityId===selected?[node]:[])??[];
  const selectedNodeDisplay=authoredSelection.find(node=>node.renderId===selectedNodeRenderId)??
    (authoredSelection.length===1?authoredSelection[0]:undefined);
  const routes=authoredConfig&&selectedNodeDisplay&&!reveal?(['enter','exit'] as const).flatMap(direction=>
    authoredLayerDestinations(authoredConfig,selectedNodeDisplay.nodeDisplayId,direction)
      .flatMap(destination=>snapshot?.records.has(destination.node.entityId)?[{...destination,direction}]:[])):[];
  const routeOptions=disambiguateOptions(routes.map(item=>{
    const name=authoredNodeDisplayName(item.node,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名记录');
    return {...item,id:JSON.stringify([item.route.id,item.direction]),label:`${item.direction==='enter'?'进入':'缩回到'} ${item.layer.name} · ${name}`};
  }));
  const previousLayerVisit=layerVisits.at(-1);
  const showLayerReturn=!!previousLayerVisit&&previousLayerVisit.viewScope===viewScopeId&&!reveal;
  const layerNavigationAllowed=canUseLayerNavigation({mode:layerWorkspaceMode,
    tool:canvasLinkMode?'link':canvasMoveMode?'move':'select',
    dialogOpen:mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!selectedRelation,
    temporaryReveal:!!reveal});

  function handleLayerZoom(scale:number){
    if(!layerNavigationAllowed||!viewScopeId||!selectedNodeDisplay||!routes.length||
        pendingLayerFocus.current||pendingLayerReturn.current)return;
    const renderId=selectedNodeDisplay.renderId;
    let anchor=layerZoomAnchor.current;
    if(!anchor||anchor.viewScope!==viewScopeId||anchor.renderId!==renderId){
      anchor={viewScope:viewScopeId,renderId,scale:zoom};
      layerZoomAnchor.current=anchor;
    }
    const ratio=scale/anchor.scale;
    const direction=ratio>=LAYER_ZOOM_STEP?'enter':ratio<=1/LAYER_ZOOM_STEP?'exit':undefined;
    if(!direction)return;
    const candidates=routes.filter(route=>route.direction===direction);
    if(candidates.length===1)followLayerRoute(candidates[0]!.node,direction,scale);
  }
  function handleSpatialLayerZoomInput(factor:number){
    if(!authoredConfig||!layerNavigationAllowed||!viewScopeId||!selectedNodeDisplay||!routes.length||
      pendingLayerFocus.current||pendingLayerReturn.current)return;
    const renderId=selectedNodeDisplay.renderId;
    const previous=layerZoomIntent.current;
    const ratio=previous?.viewScope===viewScopeId&&previous.renderId===renderId?previous.ratio:1;
    const next=advanceLayerZoomIntent(ratio,factor,LAYER_ZOOM_STEP);
    layerZoomIntent.current={viewScope:viewScopeId,renderId,ratio:next.direction?1:next.ratio};
    if(!next.direction)return;
    const candidates=routes.filter(route=>route.direction===next.direction);
    if(candidates.length===1)followLayerRoute(candidates[0]!.node,next.direction,spatialControls.current?.snapshot().zoom);
  }
  function followLayerRoute(node:AuthoredViewNodeDisplay,direction:'enter'|'exit',requestedZoom?:number){
    if(!layerNavigationAllowed||!viewScopeId||!snapshot?.records.has(node.entityId))return;
    const spatial=spatialControls.current,flat=atlas.current;
    const camera=renderer==='3d'&&spatial?{mode:'3d' as const,state:spatial.snapshot().camera}:
      renderer==='2d'&&flat?{mode:'2d' as const,state:flat.snapshot()}:undefined;
    if(!camera){setNotice('画布正在准备，请稍后继续。');return;}
    const current:LayerVisit={viewScope:viewScopeId,recordId:selected,renderId:selectedNodeDisplay?.renderId,camera,
      revealedLayerId:revealedRouteLayer};
    layerZoomIntent.current=undefined;
    setLayerVisits(previous=>[...previous.filter(visit=>visit.viewScope===viewScopeId),current]);
    pendingLayerFocus.current={viewScope:viewScopeId,layerId:node.layerId,nodeDisplayId:node.id,direction,zoom:requestedZoom};
    setRouteReveal({viewScope:viewScopeId,layerId:node.layerId});
    clearRelationSelection();setDeletePrompt(undefined);
  }
  function returnToPreviousLayerVisit(){
    if(!previousLayerVisit||previousLayerVisit.viewScope!==viewScopeId)return;
    pendingLayerFocus.current=undefined;
    pendingLayerReturn.current=previousLayerVisit;
    setLayerVisits(previous=>previous.slice(0,-1));
    setRouteReveal(previousLayerVisit.revealedLayerId?{viewScope:viewScopeId,layerId:previousLayerVisit.revealedLayerId}:undefined);
    setSelected(previousLayerVisit.recordId);setSelectedNodeRenderId(previousLayerVisit.renderId);
    clearRelationSelection();setDeletePrompt(undefined);
  }
  useEffect(()=>{
    const pending=pendingLayerFocus.current,previous=pendingLayerReturn.current;
    if(previous&&previous.viewScope!==viewScopeId)pendingLayerReturn.current=undefined;
    if(pending&&pending.viewScope!==viewScopeId){pendingLayerFocus.current=undefined;return;}
    if(previous&&previous.viewScope===viewScopeId&&!pending){
      if(previous.camera.mode===renderer){
        if(previous.camera.mode==='3d'){
          if(!spatialReady||!spatialControls.current)return;
          spatialControls.current.restoreCamera(previous.camera.state);
        }else{
          if(!atlas.current)return;
          atlas.current.restore(previous.camera.state);
        }
      }else if(previous.recordId){
        if(renderer==='3d'){
          if(!spatialReady||!spatialControls.current?.locate(previous.recordId,previous.renderId))return;
        }else atlas.current?.focus(previous.recordId,previous.renderId);
      }
      pendingLayerReturn.current=undefined;
      layerZoomAnchor.current=previous.renderId?{viewScope:previous.viewScope,renderId:previous.renderId,
        scale:previous.camera.mode==='3d'?previous.camera.state.zoom:previous.camera.state.scale}:undefined;
      return;
    }
    if(!pending||routeReveal?.layerId!==pending.layerId)return;
    const target=authoredCanvas.scene?.graph.nodes.find(node=>'nodeDisplayId' in node&&node.nodeDisplayId===pending.nodeDisplayId);
    if(!target?.entityId)return;
    const requested=pending.zoom??zoom*(pending.direction==='enter'?LAYER_ZOOM_STEP:1/LAYER_ZOOM_STEP);
    const nextZoom=renderer==='3d'?Math.max(.02,Math.min(40,requested)):clampScale(requested);
    if(renderer==='3d'){
      if(!spatialReady||!spatialControls.current?.locate(target.entityId,target.renderId,nextZoom))return;
    }else{
      if(!atlas.current)return;
      atlas.current.focus(target.entityId,target.renderId,nextZoom);
    }
    pendingLayerFocus.current=undefined;
    layerZoomAnchor.current={viewScope:pending.viewScope,renderId:target.renderId,scale:nextZoom};
    setSelected(target.entityId);setSelectedNodeRenderId(target.renderId);
  },[authoredCanvas.scene,renderer,routeReveal,spatialReady,viewScopeId,zoom,selected]);
  const selectedStyleNode=authoredSelection.find(node=>node.renderId===selectedNodeRenderId);
  latestNodeDisplay.current=selectedStyleNode?.nodeDisplayId;
  const selectionStyle=selectedStyleNode?authoredNodeStyles?.value?.styles.get(selectedStyleNode.renderId):undefined;
  const selectionTitle=selectionStyle?authoredNodeLabel(selectionStyle,'selected',selectedName):selectedName;
  const positionDisplay=positionDisplayId?authoredConfig?.nodeDisplays.find(node=>node.id===positionDisplayId&&node.entityId===selected):undefined;
  const positionRenderId=positionDisplay?authoredSelection.find(node=>node.nodeDisplayId===positionDisplay.id)?.renderId:undefined;
  const placement:CanvasPlacement|undefined=mode==='position'&&placingPosition&&selectedRecord&&(!positionDisplayId||positionRenderId)
    ?{recordId:selectedRecord.id,renderId:positionRenderId,onPlace:point=>{
      if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y)){
        setNotice('无法从当前角度确定位置。可以调整角度或输入坐标。');
        return;
      }
      setPlacingPosition(false);
      void changeNodePosition({type:'position.set',id:selectedRecord.id,x:Number(point.x.toFixed(2)),y:Number(point.y.toFixed(2))})
        .catch(error=>setNotice(`位置未保存。${String(error)}`));
    }}:undefined;
  useEffect(()=>{
    if(!placingPosition)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){setPlacingPosition(false);setNotice('已取消画布放置');}
    };
    window.addEventListener('keydown',cancel);
    return ()=>window.removeEventListener('keydown',cancel);
  },[placingPosition]);

  async function changeNodePosition(edit:WorkspaceViewEdit){
    if(!positionDisplayId||edit==='undo'||edit==='redo'){await persistViewChange(edit);return;}
    if(!authoredConfig||!positionDisplay)throw Error('当前节点显示已不可用');
    if(edit.type!=='position.set'&&edit.type!=='position.remove')throw Error('当前操作只能调整节点的显示位置');
    await persistViewChange({type:'node-displays.position',layerId:positionDisplay.layerId,items:[{
      id:positionDisplay.id,position:edit.type==='position.set'?{x:edit.x,y:edit.y}:null,
    }]});
  }
  async function moveSelectedDisplays(){
    if(!ws||!authoredCanvas.scene||batchPositionBusy)return;
    setBatchPositionBusy(true);
    try{
      if(!batchOffsetX.trim()||!batchOffsetY.trim())throw Error('请输入水平和垂直位移。');
      const chosen=canvasSelection.map(item=>{
        const node=resolveSelectedDisplay(authoredCanvas.scene!.graph.nodes,item);
        if(!node)throw Error('部分选中节点当前不可见，请先显示其所在图层。');
        return node;
      });
      const positions=new Map(chosen.map(node=>[node.nodeDisplayId,authoredCanvas.scene!.positions.get(node.renderId)] as const));
      if([...positions.values()].some(position=>!position))throw Error('选中节点的位置尚未计算完成。');
      const current=new Map([...positions].map(([id,position])=>[id,position!] as const));
      const operation=planNodeDisplayOffset(ws.view,chosen.map(node=>node.nodeDisplayId),current,{x:Number(batchOffsetX),y:Number(batchOffsetY)});
      await persistViewChange(operation);setBatchPositionOpen(false);setNotice(`已移动 ${chosen.length} 个节点显示`);
    }catch(error){setNotice(`节点未移动：${error instanceof Error?error.message:String(error)}`);}
    finally{setBatchPositionBusy(false);}
  }
  function beginCanvasNodeDrag(recordId:string,renderId:string,point:Point):boolean{
    if(!canvasMoveMode||!ws||!authoredCanvas.scene||writingWorkspace.current)return false;
    if(pendingDragPositions.current){setNotice('请等待上一次布局更新完成。');return true;}
    try{
      const selectedItems=canvasSelectionRef.current;
      const selectedDisplay=resolveSelectedDisplay(authoredCanvas.scene.graph.nodes,{recordId,renderId});
      if(!selectedDisplay)throw Error('按下的节点显示当前不可用。');
      const hitIndex=selectedItems.findIndex(item=>item.recordId===recordId&&renderIdForSelection(item)===renderId&&
        (!item.nodeDisplayId||item.nodeDisplayId===selectedDisplay.nodeDisplayId));
      const selectedHit=hitIndex!==-1;
      const hit={recordId,renderId,nodeDisplayId:selectedDisplay.nodeDisplayId};
      const chosenItems=selectedHit?selectedItems.map((item,index)=>index===hitIndex?hit:item):[hit];
      const chosen=chosenItems.map(item=>{
        const node=resolveSelectedDisplay(authoredCanvas.scene!.graph.nodes,item);
        if(!node)throw Error('部分选中节点当前不可见，请先显示其所在图层。');
        return node;
      });
      const baseByDisplay=new Map<string,Point>();
      for(const node of chosen){
        const position=authoredCanvas.scene.positions.get(node.renderId);
        if(!position)throw Error('选中节点的位置尚未计算完成。');
        baseByDisplay.set(node.nodeDisplayId,{...position});
      }
      const ids=chosen.map(node=>node.nodeDisplayId);
      planNodeDisplayOffset(ws.view,ids,baseByDisplay,{x:0,y:0});
      canvasSelectionRef.current=chosenItems;setCanvasSelection(chosenItems);
      const lead=chosenItems.at(-1)!;setSelected(lead.recordId);setSelectedNodeRenderId(lead.renderId);
      canvasDragSession.current={start:{...point},nodeDisplayIds:ids,renderIds:chosen.map(node=>node.renderId),
        baseByDisplay,baseByRender:new Map(authoredCanvas.scene.positions),
        workspaceToken:JSON.stringify([ws.editor.exportSession(),ws.viewEditor.exportSession()]),delta:{x:0,y:0}};
      return true;
    }catch(error){setNotice(`不能移动：${error instanceof Error?error.message:String(error)}`);return true;}
  }
  function previewCanvasNodeDrag(point:Point){
    const session=canvasDragSession.current;
    if(!session)return;
    const delta={x:point.x-session.start.x,y:point.y-session.start.y};
    if(!Number.isFinite(delta.x)||!Number.isFinite(delta.y))return;
    session.delta=delta;
    try{setCanvasDragPreview({positions:previewNodeDisplayOffset(session.baseByRender,session.renderIds,delta)});}
    catch(error){setNotice(`无法预览移动：${error instanceof Error?error.message:String(error)}`);}
  }
  function endCanvasNodeDrag(commit:boolean){
    const session=canvasDragSession.current;canvasDragSession.current=undefined;
    if(!session||!commit||session.delta.x===0&&session.delta.y===0){setCanvasDragPreview(undefined);return;}
    void (async()=>{
      try{
        const current=latestWorkspace.current;
        if(!current||writingWorkspace.current||JSON.stringify([current.editor.exportSession(),current.viewEditor.exportSession()])!==session.workspaceToken)
          throw Error('工作区已变化，请重新移动。');
        const operation=planNodeDisplayOffset(current.view,session.nodeDisplayIds,session.baseByDisplay,session.delta);
        pendingDragPositions.current=operation.items.map(item=>({id:item.id,position:item.position!}));
        if(usesUnifiedHistory(current))await commitUnifiedHistory(current,{kind:'edit',operations:[{
          type:'view.edit',viewId:current.view.id,operations:[operation]}]});
        else await saveWorkspaceState(stageWorkspaceViewEdit(current,operation));
        setNotice(`已移动 ${operation.items.length} 个节点显示`);
      }catch(error){pendingDragPositions.current=undefined;setCanvasDragPreview(undefined);
        setNotice(`节点未移动：${error instanceof Error?error.message:String(error)}`);}
    })();
  }
  const canvasNodeDrag:CanvasNodeDrag|undefined=canvasMoveMode?{begin:beginCanvasNodeDrag,move:previewCanvasNodeDrag,end:endCanvasNodeDrag}:undefined;
  const semanticRules=semanticConfig?.rules??[];
  const levelRule=semanticRules.find(rule=>rule.id===projection?.level);
  const nextLevelRule=semanticRules[1];
  const visibleCount=projection?.nodes.filter(node=>node.entityId).length??0;
  const activeLine=selectedRelationRenderId?authoredBranchFor(selectedRelationRenderId):undefined;
  const latestLine=useRef<{displayId:string;branchId?:string}|undefined>(undefined);
  latestLine.current=activeLine?{displayId:activeLine.displayId,branchId:activeLine.branchId}:undefined;
  const hiddenCount=projection?.hiddenCount??0;
  const empty=!!snapshot&&!snapshot.records.size;
  function layerName(id:string){
    return authoredConfig?.layers.find(layer=>layer.id===id)?.name??id;
  }
  async function setLayerVisibility(id:string,visible:boolean){
    if(!ws||!authoredConfig)return;
    try{
      const next={...authoredConfig,layers:authoredConfig.layers.map(layer=>layer.id===id?{...layer,visible}:layer)};
      const operation={type:'view.setting' as const,key:AUTHORED_DISPLAY_KEY,value:next};
      if(usesUnifiedHistory(ws))await commitUnifiedHistory(ws,{kind:'edit',operations:[{type:'view.edit',viewId:ws.view.id,operations:[operation]}]});
      else await saveWorkspaceState(stageWorkspaceViewEdit(ws,operation));
      if(!visible&&revealedEditingLayer===id)setEditingReveal(undefined);
      if(activeLine?.layerId===id&&!visible)clearRelationSelection();
      setNotice(`已${visible?'显示':'隐藏'}「${layerName(id)}」`);
    }catch(error){setNotice(`图层未更新：${String(error)}`);}
  }
  function selectAuthoringLayer(id:string,options:{additive:boolean}){
    if(!viewScopeId||!authoredConfig||layerWorkspaceMode!=='edit'||shared||relationChoiceBusyRef.current)return;
    const target=authoredConfig.layers.find(layer=>layer.id===id);
    if(!target)return;
    if(authoringLayer?.id===id){
      if(!target.visible)setEditingReveal({viewScope:viewScopeId,layerId:id});
      return;
    }
    invalidateRelationChoice();
    const camera:LayerCamera|undefined=renderer==='3d'&&spatialControls.current&&spatialReady
      ?{mode:'3d',state:spatialControls.current.snapshot().camera}
      :renderer==='2d'&&atlas.current?{mode:'2d',state:atlas.current.snapshot()}:undefined;
    const cacheKey=(layerId:string)=>JSON.stringify([viewScopeId,renderer,layerId]);
    if(camera&&authoringLayer)layerCameraCache.current.set(cacheKey(authoringLayer.id),camera);
    const cached=layerCameraCache.current.get(cacheKey(id));
    const plan=planAuthoringLayerFocus(authoredConfig,id,latestNodeDisplay.current,!!cached);
    pendingAuthoringLayerFocus.current={viewScope:viewScopeId,layerId:id,plan,cached};
    setAuthoringLayerId(id);setEditingReveal({viewScope:viewScopeId,layerId:id});setRouteReveal(undefined);
    setCanvasLinkMode(false);setCanvasLinkStart(undefined);setCanvasMoveMode(false);layerZoomIntent.current=undefined;
    setCanvasCreateMode(false);setCanvasCreateDraft(undefined);
    if(!options.additive){
      const next=canvasSelectionRef.current.filter(item=>item.nodeDisplayId&&
        authoredConfig.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.layerId===id));
      canvasSelectionRef.current=next;setCanvasSelection(next);
      const lead=next.at(-1);setSelected(lead?.recordId??'');setSelectedNodeRenderId(lead?.renderId);
      clearRelationSelection();setDeletePrompt(undefined);
    }
    setNotice(`当前编辑层：${target.name}${target.visible?'':'（临时显示；使用显示按钮可保留可见状态）'}`);
  }
  useEffect(()=>{
    const pending=pendingAuthoringLayerFocus.current;
    if(!pending)return;
    if(pending.viewScope!==viewScopeId){pendingAuthoringLayerFocus.current=undefined;return;}
    if(authoringLayer?.id!==pending.layerId)return;
    const camera=pending.cached;
    if(renderer==='3d'){
      const spatial=spatialControls.current;if(!spatialReady||!spatial)return;
      if(pending.plan.kind==='cached-camera'&&camera?.mode==='3d')spatial.restoreCamera(camera.state);
      else if(pending.plan.kind==='node'){
        const nodeDisplayId=pending.plan.nodeDisplayId;
        const node=authoredCanvas.scene?.graph.nodes.find(item=>'nodeDisplayId' in item&&item.nodeDisplayId===nodeDisplayId);
        if(!node?.entityId||!spatial.locate(node.entityId,node.renderId))return;
      }else{
        const depth=authoredCanvas.scene?.projection.layers.find(layer=>layer.id===pending.layerId)?.depth;
        if(versionedDepth&&depth===undefined)return;
        const targetDepth=depth??0;
        const state=spatial.snapshot().camera,[x,y,z]=state.target;
        spatial.restoreCamera({...state,target:[0,0,targetDepth],position:[state.position[0]-x,state.position[1]-y,state.position[2]-z+targetDepth]});
      }
    }else{
      const flat=atlas.current;if(!flat)return;
      if(pending.plan.kind==='cached-camera'&&camera?.mode==='2d')flat.restore(camera.state);
      else if(pending.plan.kind==='node'){
        const nodeDisplayId=pending.plan.nodeDisplayId;
        const node=authoredCanvas.scene?.graph.nodes.find(item=>'nodeDisplayId' in item&&item.nodeDisplayId===nodeDisplayId);
        if(!node?.entityId)return;
        flat.focus(node.entityId,node.renderId);
      }else{
        const canvas=document.querySelector<HTMLCanvasElement>('canvas.atlas-canvas'),state=flat.snapshot();
        if(!canvas)return;
        const bounds=canvas.getBoundingClientRect();flat.restore({x:bounds.width/2,y:bounds.height/2,scale:state.scale});
      }
    }
    pendingAuthoringLayerFocus.current=undefined;
  },[viewScopeId,authoringLayer?.id,authoredCanvas.scene,renderer,spatialReady,versionedDepth]);
  async function reorderAuthoringLayer(id:string,index:number){
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current)return;
    try{
      const operation={type:'layer.move' as const,id,index};
      if(usesUnifiedHistory(current))await commitUnifiedHistory(current,{kind:'edit',operations:[{type:'view.edit',viewId:current.view.id,operations:[operation]}]});
      else await saveWorkspaceState(stageWorkspaceViewEdit(current,operation));
      setNotice(`已调整「${layerName(id)}」的顺序，可撤销。`);
    }catch(error){setNotice(`未能调整图层顺序：${String(error)}`);}
  }
  function relationName(id:string){
    const relation=snapshot?.relations.get(id);
    return typeof relation?.fields.alias==='string'
      ? relation.fields.alias
      : relationTypes.find(type=>type.id===relation?.typeId)?.label??'未命名关系';
  }
  function inspectSelection():InspectSelection|undefined{
    if(!ws||!snapshot||!projection||!selectedRecord&&!selectedRelation)return;
    const record=selectedRelation?undefined:selectedRecord;
    const display=record&&selectedNodeDisplay?authoredConfig?.nodeDisplays.find(node=>node.id===selectedNodeDisplay.nodeDisplayId):undefined;
    const renderId=activeLine?.renderId??(record?selectedNodeRenderId??`record:${record.id}`:undefined);
    const layerId=activeLine?.layerId??display?.layerId;
    const position=renderId?authoredCanvas.scene?.positions.get(renderId)??(record?atlasView?.positions[record.id]:undefined):undefined;
    const related=selectedRelation?[selectedRelation]:relationsList.filter(relation=>
      Object.values(relation.roles).some(ids=>ids.includes(record!.id)));
    function relatedUnits(document:NonNullable<Workspace['contexts']>[number]){
      const memberships=document.memberships.filter(member=>record?member.subject.id===record.id:
        member.provenance.some(ref=>ref.kind==='relation'&&ref.id===selectedRelation?.id));
      return new Set(memberships.map(member=>member.sectionId));
    }
    const contextUnits=context&&relatedUnits(context);
    const contextAnchors=context?.anchors.filter(anchor=>anchor.subject.id===record?.id||
      anchor.relationIds?.includes(selectedRelation?.id??'')||contextUnits?.has(anchor.subject.id));
    const anchorIds=contextAnchors?.length?[...new Set(contextAnchors.map(anchor=>anchor.macroRecordId))]:
      context?.context.macroAnchorIds??[];
    const versionedCitations=[...workspaceCitations?.evidence?.citations.values()??[]];
    return {
      name:record?selectedName:relationName(selectedRelation!.id),
      recordId:record?.id,relationId:selectedRelation?.id,nodeDisplayId:display?.id,displayId:activeLine?.displayId,branchId:activeLine?.branchId,
      workspaceId:ws.id,viewId:ws.view.id,viewLabel:typeof ws.view.label==='string'&&ws.view.label?ws.view.label:'当前视图',
      graphRevision:snapshot.revision,viewRevision:ws.viewEditor.history.at(-1)?.revision??0,
      projection:{level:projection.level??'当前尺度',contractVersion:authoredConfig?.version,visibleNodes:projection.nodes.length,
        visibleRelations:new Set(projection.edges.map(edge=>edge.relationId)).size,renderId},
      layout:{source:display?.position?'作者位置覆盖':authoredCanvas.scene?'ELK':record&&ws.view.positions[record.id]?'视图坐标':
        renderer==='3d'?'空间投影布局':'自动布局',layer:layerId?layerName(layerId):undefined,position,fixed:display?.fixed,
        warnings:authoredCanvas.scene?.issues},
      context:context?{id:context.context.id,name:context.context.label,version:context.context.version,
        units:context.sections.filter(section=>contextUnits?.has(section.id)).map(section=>section.label),
        anchors:anchorIds.map(id=>({id,name:referenceRecordNames.get(id)??'未命名锚点'}))}:undefined,
      relatedContexts:ws.contexts?.filter(document=>document.context.id!==contextId&&relatedUnits(document).size>0).map(document=>document.context.label),
      relations:related.map(relation=>{
        const evidence=collectRelationEvidence(relation,relationTypes.find(type=>type.id===relation.typeId),ws.contexts??[]);
        for(const citation of versionedCitations)if(citation.target.kind==='relation'&&citation.target.id===relation.id)evidence.sourceIds.add(citation.locator.sourceId);
        const status=relation.fields[ws.presentation.evidencePolicy.relationStatusField];
        return {id:relation.id,title:relationName(relation.id),status:typeof status==='string'?status:undefined,
          statusLabel:typeof status==='string'?ws.presentation.evidencePolicy.statusLabels[status]??status:undefined,
          sourceIds:[...evidence.sourceIds].filter(id=>snapshot.sources.has(id))};
      }),renderer,zoom,
    };
  }
  function nameOfRole(relationId:string,role:string){
    return canvasRoleName(relationId,role);
  }
  const relationReferences=disambiguateOptions(relationsList.map(relation=>({id:relation.id,
    label:[relationName(relation.id),...new Set(Object.values(relation.roles).flat().map(id=>referenceRecordNames.get(id)??'未命名记录'))].join(' · '),
    context:referenceText(relation.fields.description),
  })));
  const relationChoices=relationLineChoices.map(line=>{
    const branch=authoredBranchFor(line.renderId);
    const relation=relationName(line.relationId);
    const label=branch?[relation,layerName(branch.layerId),nameOfRole(line.relationId,branch.role)].join(' · '):relation;
    return {id:line.renderId,line,branch,label,context:branch?referenceRecordNames.get(branch.participantId):
      relationReferences.find(option=>option.id===line.relationId)?.label};
  });
  const describedChoices=disambiguateOptions(relationChoices);
  function visibleRelationChoices():VisibleRelationChoice[]{
    const result=new Map<string,VisibleRelationChoice>();
    const details=new Map(relationReferences.map(item=>[item.id,item.label]));
    const authoredBranches=new Map((projection?.edges??[]).flatMap(edge=>'branchId' in edge?[[edge.renderId,edge as ProjectedAuthoredBranch]]:[]));
    const shown=renderer==='3d'?spatialControls.current?.listVisibleRelations():projection?.edges;
    for(const edge of shown??[]){
      if(!snapshot?.relations.has(edge.relationId))continue;
      const branch=authoredBranches.get(edge.renderId);
      const id=branch?.renderId??edge.relationId;
      if(result.has(id))continue;
      const relation=relationName(edge.relationId);
      const label=branch?[relation,layerName(branch.layerId),nameOfRole(edge.relationId,branch.role),
        referenceRecordNames.get(branch.participantId)].filter(Boolean).join(' · '):details.get(edge.relationId)??relation;
      result.set(id,{id,label,relationId:edge.relationId,renderId:branch?.renderId,
        searchTerms:[label,details.get(edge.relationId)].filter(Boolean).join(' ')});
    }
    return disambiguateOptions([...result.values()]);
  }
  async function saveAuthoredLayers(config:AuthoredDisplayConfig){
    if(!ws)return;
    const operation={type:'view.setting' as const,key:AUTHORED_DISPLAY_KEY,value:usesUnifiedHistory(ws)?withNewLayerDepth(ws,config):config};
    if(usesUnifiedHistory(ws)){
      const previous=inspectAuthoredDisplay(ws.view),styles=inspectAuthoredStyles(ws.view);
      const removals=new Map<string,Set<string>|null>();
      if(previous.status==='authored')for(const display of previous.config.relationDisplays){
        const retained=config.relationDisplays.find(item=>item.id===display.id);
        const safeKeys=(item:object,keys:string[])=>Object.keys(item).every(key=>keys.includes(key));
        if(!retained&&(!safeKeys(display,['id','relationId','layerId','branches'])||display.branches.some(branch=>!safeKeys(branch,['id','role','participantId','nodeDisplayId']))))
          throw Error('关系显示包含未知扩展，无法安全移除。');
        if(retained&&display.branches.some(branch=>!retained.branches.some(item=>item.id===branch.id)&&!safeKeys(branch,['id','role','participantId','nodeDisplayId'])))
          throw Error('关系分支包含未知扩展，无法安全移除。');
        if(!retained)removals.set(display.id,null);
        else{const removed=new Set(display.branches.filter(branch=>!retained.branches.some(item=>item.id===branch.id)).map(branch=>branch.id));if(removed.size)removals.set(display.id,removed);}
      }
      const viewOperations:{type:'view.setting';key:string;value:unknown}[]=[];
      if(removals.size&&styles.status==='occupied')throw Error('线条样式包含无法识别的数据，无法安全移除显示。');
      if(removals.size&&styles.status==='authored'&&styles.config.edge?.displays){
        const next=structuredClone(styles.config);
        const known=(value:object,allowed:string[])=>Object.keys(value).every(key=>allowed.includes(key));
        const safeStyle=(input:object)=>{const style=input as Record<string,unknown>;return known(style,['line','widthPx','color','lightness','opacity','name','roleLabels','direction'])&&
          (!style.direction||typeof style.direction!=='object'||known(style.direction as object,['fromRole','toRole']))&&
          (!style.widthPx||typeof style.widthPx!=='object'||known(style.widthPx as object,['fieldId','domain','rangePx','fallback']));};
        next.edge!.displays=next.edge!.displays!.flatMap(display=>{
          if(!removals.has(display.displayId))return [display];
          const removed=removals.get(display.displayId);
          if(removed===null&&(!known(display,['displayId','style','branches'])||display.style&&!safeStyle(display.style))||
            display.branches?.some(branch=>(removed===null||removed?.has(branch.branchId))&&(!known(branch,['branchId','style'])||!safeStyle(branch.style))))
            throw Error('要移除的线条样式包含未知扩展，无法安全删除。');
          if(removed===null)return [];
          return [{...display,...(display.branches?{branches:display.branches.filter(branch=>!removed?.has(branch.branchId))}:{})}];
        });
        viewOperations.push({type:'view.setting',key:AUTHORED_STYLES_KEY,value:next});
      }
      viewOperations.push(operation);
      await commitUnifiedHistory(ws,{kind:'edit',operations:[{type:'view.edit',viewId:ws.view.id,operations:viewOperations}]});
    }
    else await saveWorkspaceState(stageWorkspaceViewEdit(ws,operation));
    if(!authoredConfig){
      setContextId('');setContextView(undefined);setEntryAnchor('');setUnitScope(undefined);setUnitTrail([]);setReturnPath(undefined);
    }
    setNotice('已保存图层');
  }
  async function applyStyleBatch(current:Workspace,operations:readonly (EdgeStylePanelOperation|NodeStyleOperation)[]){
    const prepared=prepareWorkspaceBatch(serializeWorkspace(current),operations);
    const change=prepared.changes.find(item=>item.kind==='view'&&item.id===current.view.id);
    if(!change)return false;
    if(change.kind!=='view'||!change.after.value.authoredStyles)throw Error('样式结果不可用');
    const next=stageWorkspaceViewEdit(current,{type:'view.setting',key:AUTHORED_STYLES_KEY,value:change.after.value.authoredStyles});
    await saveWorkspaceState(next);return true;
  }
  async function saveAuthoredEdgeStyles(operations:readonly EdgeStylePanelOperation[],expected:EdgeStyleSaveContext){
    const current=latestWorkspace.current,line=latestLine.current;
    if(!current||writingWorkspace.current)throw Error('工作区正在更新，请稍后重试');
    if(current.editor!==expected.expectedWorkspaceToken||current.editor.snapshot.revision!==expected.expectedGraphRevision||
      JSON.stringify(current.view)!==JSON.stringify(expected.expectedView)||
      line?.displayId!==expected.expectedSelection.displayId||line?.branchId!==expected.expectedSelection.branchId)
      throw Error('视图、数据或选中关系已变化，请重新加载草稿');
    if(usesUnifiedHistory(current)){
      await commitUnifiedHistory(current,{kind:'edit',operations:[...operations]});setNotice('已保存线条样式');
    }else setNotice(await applyStyleBatch(current,operations)?'已保存线条样式':'样式没有变化');
  }
  async function saveAuthoredNodeStyles(operations:readonly NodeStyleOperation[],expected:NodeStyleSaveContext){
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current)throw Error('工作区正在更新，请稍后重试');
    if(current.editor!==expected.expectedWorkspaceToken||current.editor.snapshot.revision!==expected.expectedGraphRevision||
      JSON.stringify(current.view)!==JSON.stringify(expected.expectedView)||latestNodeDisplay.current!==expected.expectedNodeDisplayId)
      throw Error('视图、数据或选中节点已变化，请重新加载草稿');
    setNotice(await applyStyleBatch(current,operations)?'已保存节点样式':'样式没有变化');
  }
  async function optionallyDelete(operation:GraphDeletion,label:string){
    if(!ws||shared||writingWorkspace.current||deleteBusy)return;
    const request={operation,label:operation.type==='record.delete'&&usesUnifiedHistory(ws)&&label===operation.id?'未命名节点':label};
    if(operation.type==='record.delete'&&usesUnifiedHistory(ws)){
      const current=ws,key=cacheKeyRef.current,revision=revisionClock.current;
      setDeleteBusy(true);setDeletePrompt({...request,pending:true});
      try{
        const baseline=await materializeWorkspace(current);
        const preview=await previewNodeDeletionV3(baseline,{type:'record.delete-linked',id:operation.id,expectedRevision:operation.expectedRevision});
        const fresh=await materializeWorkspace(current);
        if(latestWorkspace.current!==current||cacheKeyRef.current!==key||revisionClock.current!==revision||
          !sameValue(fresh,preview.baseline))throw Error('工作区已变化，请重新预览。');
        const recordName=(id:string)=>{const name=referenceRecordNames.get(id);return !name?'找不到原节点':name===id?'未命名节点':name;};
        const relationLabel=(id:string)=>{if(!current.editor.snapshot.relations.has(id))return '找不到原关系';
          const name=relationName(id);return name===id?'未命名关系':name;};
        const fieldName=(kind:'record'|'relation',id:string,fieldId:string)=>{
          const owner=kind==='record'?current.editor.snapshot.records.get(id):current.editor.snapshot.relations.get(id);
          const type=owner&&(kind==='record'?current.editor.schema.getRecordType(owner.typeId):current.editor.schema.getRelationType(owner.typeId));
          const name=referenceText(type?.fields.find(field=>field.id===fieldId)?.label);
          return name&&name!==fieldId?name:'未命名字段';
        };
        const refs=[...preview.fieldReferences,...preview.blockers.filter(item=>item.kind==='field-reference')];
        const names={
          records:Object.fromEntries([...current.editor.snapshot.records.keys()].map(id=>[id,recordName(id)])),
          relations:Object.fromEntries([...current.editor.snapshot.relations.keys()].map(id=>[id,relationLabel(id)])),
          sources:Object.fromEntries([...current.editor.snapshot.sources.values()].map(source=>{const name=referenceText(source.title);return [source.id,name&&name!==source.id?name:'未命名来源'];})),
          fields:Object.fromEntries(refs.map(item=>[JSON.stringify([item.ownerKind,item.ownerId,item.fieldId]),fieldName(item.ownerKind,item.ownerId,item.fieldId)])),
        };
        const describeRole=(relationId:string,role:string)=>{
          const relation=current.editor.snapshot.relations.get(relationId);
          const definition=relation&&current.editor.schema.getRelationType(relation.typeId)?.roles[role];
          const label=referenceText(definition?.label);
          return label&&label!==role?label:['source','target','sender','recipient','author'].includes(role)?roleLabel(role):'未命名角色';
        };
        const relationDetails=Object.fromEntries(preview.relations.map(effect=>{
          const relation=current.editor.snapshot.relations.get(effect.relationId);
          const type=relation&&current.editor.schema.getRelationType(relation.typeId);
          const describe=(role:string)=>describeRole(effect.relationId,role);
          const missingRoles=relation&&type?Object.entries(type.roles).filter(([role,rule])=>
            (relation.roles[role]??[]).filter(id=>id!==operation.id).length<rule.min).map(([role])=>describe(role)):[];
          return [effect.relationId,{label:relationLabel(effect.relationId),removedRoles:effect.removedRoles.map(describe),missingRoles}];
        }));
        const blockingReasons=preview.blockers.map(blocker=>{
          switch(blocker.kind){
            case 'role-cardinality':return `关系「${relationLabel(blocker.relationId)}」的「${describeRole(blocker.relationId,blocker.role)}」角色需要更多参与者。`;
            case 'ambiguous-relation-shape':return `关系「${relationLabel(blocker.relationId)}」的参与方式无法安全判断。`;
            case 'field-reference':return `${blocker.ownerKind==='record'?'节点':'关系'}「${blocker.ownerKind==='record'?recordName(blocker.ownerId):relationLabel(blocker.ownerId)}」的必填字段「${fieldName(blocker.ownerKind,blocker.ownerId,blocker.fieldId)}」仍引用该节点。`;
            case 'citation-target':return '一条引文仍引用受影响的内容。';
            case 'citation-identity':return '一条引文的身份无法安全确认。';
            case 'opaque-resource':return '扩展数据中存在无法安全处理的引用。';
            case 'resource-reference':return '工作区中的关联数据无法安全处理，请查看技术信息。';
          }
        });
        setDeletePrompt({...request,preview,key,revision,relationDetails,blockingReasons,names,
          ...(!preview.canCommit?{error:'现有数据阻止删除，请先处理下列影响。',detail:JSON.stringify(preview.blockers,null,2)}:{})});
      }catch(error){const detail=error instanceof Error?error.message:String(error);
        setDeletePrompt({...request,error:detail.includes('工作区已变化')?detail:'无法生成删除预览，请检查工作区后重试。',detail});}
      finally{setDeleteBusy(false);}
      return;
    }
    try{
      validateDeletion(ws,operation);
      setDeletePrompt(request);
    }catch(error){setDeletePrompt({...request,error:error instanceof Error?error.message:String(error)});}
  }
  function validateDeletion(workspace:Workspace,operation:GraphDeletion){
    if(operation.type==='record.delete'){
      const incoming=[...workspace.editor.snapshot.relations.values()].filter(relation=>Object.values(relation.roles).some(ids=>ids.includes(operation.id)));
      if(incoming.length)throw Error(`这个记录仍用于 ${incoming.length} 条关系（${incoming.slice(0,3).map(relation=>relationName(relation.id)).join('、')}${incoming.length>3?'等':''}）。请先移除相关角色引用。`);
    }
    prepareWorkspaceBatch({...serializeWorkspace(workspace),citations:workspace.exchangeState?.raw.citations},[operation]);
  }
  async function confirmDeletion(){
    if(!ws||!deletePrompt||writingWorkspace.current)return;
    const {operation,label}=deletePrompt;
    setDeleteBusy(true);
    try{
      if(operation.type==='record.delete'&&deletePrompt.preview){
        const current=latestWorkspace.current;
        if(!current)throw Error('工作区已变化，请重新预览。');
        const fresh=await materializeWorkspace(current);
        if(cacheKeyRef.current!==deletePrompt.key||revisionClock.current!==deletePrompt.revision||
          !sameValue(fresh,deletePrompt.preview.baseline)||latestWorkspace.current!==current)
          throw Error('工作区已变化，请重新预览。');
        await commitUnifiedHistory(current,{kind:'edit',operations:[deletePrompt.preview.operation]});
        setDeletePrompt(undefined);
        if(selected===operation.id){setSelected('');setSelectedNodeRenderId(undefined);}
        setNotice(`已删除「${label}」，可撤销。`);
        return;
      }
      validateDeletion(ws,operation);
      const editor=WorkspaceEditor.restoreSession(ws.editor.exportSession());
      executeGraphBatch(editor,[operation]);
      await saveWorkspaceState({...ws,editor});
      setDeletePrompt(undefined);
      if(operation.type==='record.delete'&&selected===operation.id){setSelected('');setSelectedNodeRenderId(undefined);}
      if(operation.type==='relation.delete'&&selectedRelationId===operation.id)clearRelationSelection();
      setNotice(`已删除「${label}」，可撤销。`);
    }catch(error){setDeletePrompt({...deletePrompt,error:deletePrompt.preview?'工作区已变化或删除未能完成，请重新预览。':error instanceof Error?error.message:String(error),
      ...(deletePrompt.preview?{detail:error instanceof Error?error.message:String(error)}:{})});}
    finally{setDeleteBusy(false);}
  }
  async function removeSelectedBranch(){
    if(!authoredConfig||!activeLine||removingBranch!==activeLine.renderId)return;
    const relationDisplays=authoredConfig.relationDisplays.flatMap(display=>{
      if(display.id!==activeLine.displayId)return [display];
      const branches=display.branches.filter(branch=>branch.id!==activeLine.branchId);
      return branches.length?[{...display,branches}]:[];
    });
    try{
      await saveAuthoredLayers({...authoredConfig,relationDisplays});
      clearRelationSelection();
      setNotice('已移除此关系分支，可在图层编辑中撤销。');
    }catch(error){setNotice(`分支未移除。${String(error)}`);}
  }
  const createRecord=async()=>{
    if(!ws||writingWorkspace.current)return;
    try{
      const id=`user:${crypto.randomUUID()}`;
      if(ws.editor.snapshot.records.has(id))throw Error('记录 ID 已存在');
      let operations:EditOperation[],newTypeId:string|undefined;
      if(!chosenType){
        if(typeId)throw Error('所选类型已不存在，请重新选择。');
        newTypeId=`record.default.${crypto.randomUUID()}`;
        operations=defaultNodeOperations(ws.editor,{recordId:id,typeId:newTypeId,name:values.name??''});
      }else{
        const fields:Record<string,unknown>={};
        for(const field of chosenType.fields){const val=values[field.id]===undefined&&field.defaultValue!==undefined?field.defaultValue:parseFieldValue(field,values[field.id]??'');if(val!==undefined)fields[field.id]=val;}
        operations=[{type:'record.upsert',value:{id,typeId:chosenType.id,schemaVersion:chosenType.version,fields}}];
      }
      const graph=ws.editor.snapshot;
      const initialize=authoredView?.status==='absent'&&graph.records.size===0&&graph.relations.size===0;
      const initialConfig=initialize?createInitialAuthoredLayer(ws.view,graph,{nodes:[],edges:[]},kind=>`${kind}:${crypto.randomUUID()}`):undefined;
      if(authoredConfig||initialConfig){
        const layerId=initialConfig?.layers[0]?.id??layerForCreation();
        if(!layerId)throw Error('请先创建一个图层。');
        await commitLayerCreation(ws,{graphOperations:operations,initialConfig,
          display:{kind:'node',id:`node-display:${crypto.randomUUID()}`,recordId:id,layerId}});
        setAuthoringLayerId(layerId);
      }else{
        executeGraphBatch(ws.editor,operations);
        if(ws.view.semanticProjection!==undefined&&!ws.implicitView){
          const projection={nodes:[{renderId:`record:${id}`,entityId:id,kind:'record' as const}],edges:[]};
          const updated=new IncrementalLayout().compute(projection,ws.view,{anchorId:selected});
          updateView(ws,[{type:'position.set',id,x:updated.positions[id]!.x,y:updated.positions[id]!.y}]);
        }
        setRevision(x=>x+1);
      }
      if(newTypeId)setTypeId(newTypeId);
      setSelected(id);setValues({});clearEditorDraft();setNotice('已创建节点');
    }catch(error){setNotice(`节点未创建：${error instanceof Error?error.message:String(error)}`);}
  };
  function loadRelationDraft(relation:RelationEntity|undefined){
    setEditingRelation(relation);
    setParticipantReview(undefined);
    setSharedReview(undefined);
    setSharedChoices([]);
    setActiveRelationRole(null);
    setRelRoles(relation?.roles??{});
    setRelationValues(Object.fromEntries(Object.entries(relation?.fields??{}).map(([key,value])=>[key,fieldText(value)])));
    if(relation)setRelationType(relation.typeId);
  }
  function showRelation(id:string){
    loadRelationDraft(snapshot?.relations.get(id));
  }
  function buildRelationDraft(original?:RelationEntity):RelationEntity{
    if(!chosenRelation)throw Error('先选择关系类型');
    const roles:Record<string,string[]>={};
    for(const [role,rule] of Object.entries(chosenRelation.roles)){
      const refs=relRoles[role]??[];
      if(refs.length<rule.min||rule.max!==undefined&&refs.length>rule.max)throw Error(`${roleLabel(role,rule.label)}的参与者数量不符合要求`);
      if(!original||refs.length||Object.hasOwn(original.roles,role))roles[role]=refs;
    }
    const fields=applyFieldDraft(chosenRelation.fields??[],relationValues,original?.fields);
    return {...original,id:original?.id??`user-relation:${crypto.randomUUID()}`,
      typeId:chosenRelation.id,schemaVersion:chosenRelation.version,roles,fields};
  }
  async function commitSharedRelation(confirm:boolean){
    if(!editingRelation||writingWorkspace.current)return;
    writingWorkspace.current=true;
    setSavingRelation(true);
    try{
      const draft=buildRelationDraft(editingRelation);
      const latest=await readSharedWorkspace();
      const relation=latest.workspace.editor.snapshot.relations.get(draft.id);
      const reviewed=confirm&&sharedReview?.revision===latest.revision&&JSON.stringify(sharedReview.draft)===JSON.stringify(draft);
      const planned=prepareRelationDraft(editingRelation,relation,draft,reviewed?sharedChoices:[]);
      if(planned.status!=='ready'||!reviewed&&planned.differences.some(item=>item.externalChanged)){
        setSharedReview({revision:latest.revision,draft,plan:planned,external:latest.workspace});
        setSharedChoices([]);
        return;
      }
      const revision=planned.operation?await saveSharedRelation(latest.revision,planned.operation):latest.revision;
      const updated=planned.operation?await readSharedWorkspace():latest;
      const next=ws?selectWorkspaceView(updated.workspace,ws.view.id):updated.workspace;
      setWs(next);
      setSharedRevision(updated.revision);
      loadRelationDraft(next.editor.snapshot.relations.get(draft.id));
      setNotice(`关系已保存 · 版本 ${revision}`);
    }catch(error){
      setNotice(`关系未提交：${String(error)}`);
    }finally{
      writingWorkspace.current=false;
      setSavingRelation(false);
    }
  }
  async function commitNewRelation(current:Workspace,operations:EditOperation[],newTypeId?:string){
    if(authoredConfig){
      const layerId=layerForCreation(),created=operations.find(op=>op.type==='relation.upsert');
      if(!created||created.type!=='relation.upsert')throw Error('无法生成关系记录。');
      const branches=Object.entries(created.value.roles).flatMap(([role,ids])=>ids.map((participantId,index)=>{
        const matches=authoredConfig.nodeDisplays.filter(node=>node.layerId===layerId&&node.entityId===participantId);
        if(!matches.length)throw Error(`「${referenceRecordNames.get(participantId)??'所选节点'}」不在目标图层，请先将其加入。`);
        const chosen=relationDisplayChoices[JSON.stringify([role,index])];
        const node=matches.length===1?matches[0]:matches.find(item=>item.id===chosen);
        if(!node)throw Error(`请选择「${referenceRecordNames.get(participantId)??'所选节点'}」在该图层中的具体显示。`);
        return {id:`branch:${crypto.randomUUID()}`,role,participantId,nodeDisplayId:node.id};
      }));
      await commitLayerCreation(current,{graphOperations:operations,display:{kind:'relation',id:`relation-display:${crypto.randomUUID()}`,
        relationId:created.value.id,layerId,branches}});
    }else{executeGraphBatch(current.editor,operations);setRevision(value=>value+1);}
    if(newTypeId)setRelationType(newTypeId);
    setRelationDisplayChoices({});showRelation('');clearEditorDraft();setNotice('已建立关系');
  }
  async function confirmParticipantEdit(){
    const review=participantReview;if(!review||writingWorkspace.current)return;
    try{
      const current=latestWorkspace.current;
      if(!current||current!==review.workspace||cacheKeyRef.current!==review.key||draftClock.current!==review.draftRevision||
        !sameValue(buildRelationDraft(editingRelation),review.draft)||!sameValue(await materializeWorkspace(current),review.baseline)||
        !await workspaceCacheMatches(review.key,cacheBaselines.current.get(review.key)))throw Error('工作区已变化，请取消后重新操作；输入仍然保留。');
      if(latestWorkspace.current!==current||cacheKeyRef.current!==review.key||draftClock.current!==review.draftRevision||
        !sameValue(buildRelationDraft(editingRelation),review.draft))throw Error('工作区已变化，请取消后重新操作；输入仍然保留。');
      const plan=planRelationParticipantEdit(review.baseline,review.draft,review.choices);
      if(!plan.ready)throw Error('请为每一处受影响的分支选择显示位置或暂不显示。');
      await commitUnifiedHistory(current,{kind:'edit',operations:plan.operations});
      setParticipantReview(undefined);showRelation('');clearEditorDraft();setNotice('已保存关系');
    }catch(error){const message=error instanceof Error?error.message:String(error);
      setParticipantReview({...review,error:/stale|baseline changed|其他标签页|缓存已变化/i.test(message)?'工作区已变化，请取消后重新操作；输入仍然保留。':message});}
  }
  const createRelation=async()=>{
    if(!ws||writingWorkspace.current)return;
    try{
      const original=editingRelation&&snapshot?.relations.get(editingRelation.id);
      if(editingRelation&&!original)throw Error('此关系已被撤销或移除，请重新选择');
      let operations:EditOperation[],newTypeId:string|undefined;
      if(!chosenRelation&&!editingRelation){
        if(relationType)throw Error('所选关系类型已不存在，请重新选择。');
        const sourceId=relRoles.source?.[0],targetId=relRoles.target?.[0];
        if(!sourceId||!targetId)throw Error('请选择关系的起点和终点。');
        newTypeId=`relation.default.${crypto.randomUUID()}`;
        operations=defaultRelationOperations(ws.editor,{relationId:`user-relation:${crypto.randomUUID()}`,typeId:newTypeId,sourceId,targetId});
      }else operations=[{type:'relation.upsert',value:buildRelationDraft(original),...(editingRelation?{expectedRevision:editingRelation.revision??0}:{})}];
      if(editingRelation){
        if(usesUnifiedHistory(ws)){
          const op=operations[0];if(!op||op.type!=='relation.upsert')throw Error('关系修改不可用');
          if((op.value.revision??0)!==(editingRelation.revision??0))throw Error('关系已变化，请保留输入并重新选择。');
          const key=cacheKeyRef.current,draftRevision=draftClock.current,baseline=await materializeWorkspace(ws);
          if(latestWorkspace.current!==ws||cacheKeyRef.current!==key||draftClock.current!==draftRevision)throw Error('工作区已变化，请重新操作；输入仍然保留。');
          const plan=planRelationParticipantEdit(baseline,op.value);
          if(plan.impacts.length){setParticipantReview({workspace:ws,baseline,key,draftRevision,draft:op.value,plan,choices:{}});return;}
          await commitUnifiedHistory(ws,{kind:'edit',operations:plan.operations});
        }else{executeGraphBatch(ws.editor,operations);setRevision(value=>value+1);}
        showRelation('');clearEditorDraft();setNotice('已保存关系');return;
      }
      if(authoredConfig){
        const created=operations.find(op=>op.type==='relation.upsert');
        if(!created||created.type!=='relation.upsert')throw Error('无法生成关系记录。');
        const candidates=matchingRelations(ws,Object.values(created.value.roles).flat(),false);
        if(candidates.length){await offerRelationChoice(ws,layerForCreation(),candidates,{form:{operations,newTypeId}});return;}
      }
      await commitNewRelation(ws,operations,newTypeId);
    }catch(error){setNotice(`关系未建立：${error instanceof Error?error.message:String(error)}`);}
  };
  const existingDraftType=types.find(type=>type.id===schemaTargetId);
  const retainedFieldIds=new Set(recordTypeFields.map(field=>field.id));
  const originalFieldIds=new Set(existingDraftType?.fields.map(field=>field.id));
  const removedSchemaFields=existingDraftType?.fields.filter(field=>!retainedFieldIds.has(field.id))??[];
  const addedSchemaFields=existingDraftType?recordTypeFields.filter(field=>!originalFieldIds.has(field.id)):[];
  function chooseSchemaTarget(id:string){
    const existing=types.find(type=>type.id===id);
    setSchemaTargetId(existing?.id??'');
    setNewLabel(existing?.label??'');
    setRecordTypeFields(existing?existing.fields.map((field,key)=>({...field,key,label:field.label??field.id})):defaultRecordTypeFields());
    setMigrationDefaults({});
    setConfirmSchemaDrop(false);
  }
  const publishSchema=()=>transact(ed=>{
    const label=newLabel.trim();
    if(!label)throw Error('请填写记录类型名称。');
    const fields=completeFields(recordTypeFields);
    const id=schemaTargetId||`record.${crypto.randomUUID()}`;
    const existing=ed.schema.getRecordType(id);
    if(schemaTargetId&&!existing)throw Error('该类型已不存在，请重新选择。');
    const entry:TypeDefinition={...existing,id,label,version:existing?existing.version+1:1,fields};
    if(existing){
      if(removedSchemaFields.length&&!confirmSchemaDrop)throw Error('请确认移除字段及其值。');
      const defaults=Object.fromEntries(addedSchemaFields.filter(field=>migrationDefaults[field.id]?.trim())
        .map(field=>[field.id,parseFieldValue(field,migrationDefaults[field.id]!) ]));
      return [{type:'schema.migrate',value:{next:entry,drop:removedSchemaFields.map(field=>field.id),defaults}}];
    }
    return [{type:'schema.publish',value:entry}];
  },operations=>{
    const operation=operations[0];
    if(operation?.type==='schema.migrate')setTypeId(operation.value.next.id);
    else if(operation?.type==='schema.publish')setTypeId(operation.value.id);
    setMode('record');
  });
  const modifySelectedRecord=()=>{
    if(ws&&usesUnifiedHistory(ws)){
      void (async()=>{try{
        if(!selectedRecord)throw Error('请先选择一条记录');
        const type=ws.editor.schema.getRecordType(selectedRecord.typeId)!;
        const fields=applyFieldDraft(type.fields,values,selectedRecord.fields);
        await commitUnifiedHistory(ws,{kind:'edit',operations:[{type:'record.upsert',
          expectedRevision:selectedRecord.revision??0,value:{...selectedRecord,fields}}]});
        clearEditorDraft();setNotice('已更新工作区');
      }catch(error){
        if(error instanceof Error&&error.message==='history preview is stale: revision or baseline changed')
          setNotice('其他标签页已修改工作区，当前输入仍保留。请先复制或妥善保存输入，再重新打开工作区。');
        else setNotice(`操作未执行：${String(error)}`);
      }})();
      return;
    }
    transact(ed=>{
      if(!selectedRecord)throw Error('请先选择一条记录');
      const type=ed.schema.getRecordType(selectedRecord.typeId)!;
      const fields=applyFieldDraft(type.fields,values,selectedRecord.fields);
      return [{type:'record.upsert',expectedRevision:selectedRecord.revision??0,value:{...selectedRecord,fields}}];
    });
  };
  const editSelected=()=>{if(!selectedRecord)return;setTypeId(selectedRecord.typeId);setValues(Object.fromEntries(Object.entries(selectedRecord.fields).map(([k,v])=>[k,fieldText(v)])));setMode('record');};
  function loadSource(id:string){
    const source=snapshot?.sources.get(id);
    const locator=typeof source?.url==='string'?'url':typeof source?.uri==='string'?'uri':
      typeof source?.archive_id==='string'?'archive_id':'uri';
    setEditingSource(source?{id:source.id,locator}:undefined);
    setSourceTitle(typeof source?.title==='string'?source.title:'');
    setSourceUri(typeof source?.[locator]==='string'?source[locator]:'');
  }
  const saveSource=()=>transact(ed=>{
    const id=editingSource?.id??`source:${crypto.randomUUID()}`,title=sourceTitle.trim(),uri=sourceUri.trim();
    if(!title||!uri)throw Error('请填写来源标题和出处');
    const original=ed.snapshot.sources.get(id);
    if(original&&editingSource?.id!==id)throw Error('来源 ID 已存在，请从来源目录载入');
    if(editingSource&&!original)throw Error('该来源已被撤销或移除');
    const locator=editingSource?.locator??'uri';
    return [{type:'source.upsert',value:{...(original??{reviewStatus:'unverified'}),id,title,[locator]:uri}}];
  },()=>loadSource(''));
  async function updateUndo(direction:'undo'|'redo'){
    if(!ws||projectReadOnly||writingWorkspace.current)return;
    try{
      if(usesUnifiedHistory(ws)){
        await commitUnifiedHistory(ws,{kind:direction});
        setNotice(direction==='undo'?'已撤销':'已重做');return;
      }
      const next=stageWorkspaceGraphHistory(ws,direction);
      if(next===ws)return;
      if(ws.exchangeState)checkCitationReferencesAfterGraphEdit(ws.exchangeState,next.editor.snapshot);
      await saveWorkspaceState(next);
      setNotice(direction==='undo'?'已撤销':'已重做');
    }catch(error){
      setNotice(`无法${direction==='undo'?'撤销':'重做'}：${error instanceof Error?error.message:String(error)}`);
    }
  }
  function importSources(){
    const input=sourceImport.current;
    if(!input)return;
    transact(editor=>{
      const seen=new Set(editor.snapshot.sources.keys());
      const operations=input.value.split(/\r?\n/).flatMap((line,index)=>{
        if(!line.trim())return [];
        const prefix='第 '+(index+1)+' 行';
        let value;
        try{value=JSON.parse(line);}catch{throw Error(prefix+'无法解析为 JSON');}
        if(!value||typeof value.id!=='string'||!value.id.trim()||
          typeof value.title!=='string'||!value.title.trim()||
          ![value.uri,value.url,value.archive_id].some(locator=>typeof locator==='string'&&locator.trim())){
          throw Error(prefix+'需要来源 ID、标题和链接或档案定位');
        }
        const id=value.id.trim();
        if(seen.has(id))throw Error(prefix+'来源 ID 已存在：'+id);
        seen.add(id);
        return [{type:'source.upsert' as const,value:{...value,id,reviewStatus:'unverified'}}];
      });
      if(!operations.length)throw Error('请粘贴来源 JSONL');
      return operations;
    },()=>{input.value='';});
  }

  function chooseImport(_newWorkspace:boolean){
    if(projectDirtyRef.current){setPendingNavigation('import');return;}
    pickImportedWorkspace();
  }
  function pickImportedWorkspace(){
    importChoiceRevision.current=revisionClock.current;importChoiceDraft.current=draftClock.current;
    fileInput.current?.click();
  }
  function selectImportFile(event:ChangeEvent<HTMLInputElement>){
    const input=event.currentTarget;
    const file=input.files?.[0];
    input.value='';
    if(!file||writingWorkspace.current)return;
    setPendingImportFile(file);
  }
  async function importFile(){
    const file=pendingImportFile;if(!file||writingWorkspace.current)return;
    setPendingImportFile(undefined);
    if(importChoiceRevision.current!==revisionClock.current||importChoiceDraft.current!==draftClock.current){setNotice('选择文件期间工作区发生变化，请重新导入。');return;}
    writingWorkspace.current=true;
    setProjectPreparing(true);
    try{
      const entry=newWorkspaceEntry();
      const {workspace:next,projectBytes}=await prepareWorkspaceFileImport(file,entry.id);
      clearTimeout(autoSaveTimer.current);
      if(importChoiceRevision.current!==revisionClock.current||importChoiceDraft.current!==draftClock.current)throw Error('选择文件期间工作区发生变化，请重新导入');
      const oldKey=cacheKeyRef.current;
      if(ws&&!projectReadOnly)await saveScopedWorkspace(ws);
      else await cacheQueue.current;
      if(importChoiceRevision.current!==revisionClock.current||importChoiceDraft.current!==draftClock.current)throw Error('准备导入时工作区发生变化，请重新导入');
      if(cacheBaselines.current.has(oldKey)&&!await workspaceCacheMatches(oldKey,cacheBaselines.current.get(oldKey)))throw Error('本地工作区已被其他标签页修改');
      if(projectBytes)await createImportedProjectCache(entry.id,next,projectBytes);
      else await createWorkspaceCache(captureWorkspaceCache(next),entry.id,{name:workspaceNameFromFile(file.name)});
      if(importChoiceRevision.current!==revisionClock.current||importChoiceDraft.current!==draftClock.current)throw Error('准备导入时工作区发生变化，请重新导入');
      if(cacheBaselines.current.has(oldKey)&&!await workspaceCacheMatches(oldKey,cacheBaselines.current.get(oldKey)))throw Error('本地工作区已被其他标签页修改');
      allowNavigation.current=true;window.location.assign(entry.href);
    }catch(error){
      setNotice(`导入未完成：${String(error)}`);
    }finally{
      writingWorkspace.current=false;setProjectPreparing(false);
    }
  }
  async function saveCurrentWorkspace(){
    if(!ws||projectReadOnly||writingWorkspace.current)return;
    setNotice('正在保存到本地缓存');
    try{
      await saveScopedWorkspace(ws);
      setNotice(projectSessionId||projectOrigin==='project-v2-recovery'||projectOrigin==='imported-current-recovery'?'已保存到本地缓存；项目文件请在“项目文件”面板保存或下载副本。':'已保存到本地缓存');
    }catch(error){
      setNotice(`无法保存：${String(error)}`);
    }
  }
  async function prepareProject(preparation:ProjectOpenPreparation){
    if(writingWorkspace.current)throw Error('工作区正在更新');
    const key=cacheKeyRef.current,expectedRevision=revisionClock.current,expectedDraftRevision=draftClock.current;
    if(!cacheBaselines.current.has(key)||preparation.currentWorkspaceRevision!==expectedRevision||preparation.currentEditorDraftRevision!==expectedDraftRevision||preparation.currentWorkspaceCacheKey!==key)
      throw Error('工作区已变化');
    writingWorkspace.current=true;setProjectPreparing(true);clearTimeout(autoSaveTimer.current);
    try{
      if(preparation.currentWorkspace&&!projectReadOnly)await saveScopedWorkspace(preparation.currentWorkspace,key);
      else await cacheQueue.current;
      if(expectedRevision!==revisionClock.current||expectedDraftRevision!==draftClock.current||cacheKeyRef.current!==key||
        !await workspaceCacheMatches(key,cacheBaselines.current.get(key)))throw Error('当前工作区缓存发生变化');
      await prepareProjectOpenCache({...preparation,currentWorkspace:null,currentWorkspaceCacheKey:key});
      if(expectedRevision!==revisionClock.current||expectedDraftRevision!==draftClock.current||cacheKeyRef.current!==key||
        !await workspaceCacheMatches(key,cacheBaselines.current.get(key)))throw Error('当前工作区缓存发生变化');
      preparedProject.current={key:preparation.details.workspaceCacheKey,baseline:markProjectWorkspaceCache(structuredClone(preparation.nextWorkspace),preparation.details.readOnly),revision:expectedRevision,draftRevision:expectedDraftRevision};
    }finally{writingWorkspace.current=false;setProjectPreparing(false);}
  }
  async function prepareProjectWrite(preparation:{workspace:Workspace;revision:number;draftRevision:number;cacheKey:string;sessionId?:string;digest:string}){
    const current=()=>cacheKeyRef.current===preparation.cacheKey&&revisionClock.current===preparation.revision&&
      draftClock.current===preparation.draftRevision&&projectWriteContext.current.sessionId===preparation.sessionId&&
      projectWriteContext.current.digest===preparation.digest&&!projectWriteContext.current.readOnly;
    if(writingWorkspace.current||!current()||preparation.workspace!==workspace)throw Error('工作区已变化，请重新操作');
    writingWorkspace.current=true;clearTimeout(autoSaveTimer.current);
    try{
      await saveScopedWorkspace(preparation.workspace,preparation.cacheKey);
      if(!current()||!await workspaceCacheMatches(preparation.cacheKey,cacheBaselines.current.get(preparation.cacheKey))||!current())
        throw Error('工作区或缓存发生变化，请重新操作');
    }finally{writingWorkspace.current=false;}
  }
  function adoptProject(next:Workspace,details:ProjectOpenDetails){
    const prepared=preparedProject.current;
    if(!prepared||prepared.key!==details.workspaceCacheKey||prepared.revision!==revisionClock.current||prepared.draftRevision!==draftClock.current)
      throw Error('工作区在准备项目时发生变化');
    preparedProject.current=undefined;
    cacheBaselines.current.set(prepared.key,prepared.baseline);
    projectCacheFlags.current.set(prepared.key,details.readOnly);
    cacheKeyRef.current=prepared.key;setWorkspaceCacheKey(prepared.key);
    setProjectSessionId(details.sessionId);setProjectOrigin(undefined);setProjectRecoverySha(details.originalSha256);setProjectReadOnly(details.readOnly);
    importedDuringStartup.current=true;latestWorkspace.current=next;setWs(next);clearEditorDraft();
    setMode('explore');setLayerEditorOpen(false);setStylePanelOpen(false);setNodeStyleOpen(false);setCopyDisplayIds(undefined);
    setCanvasLinkMode(false);setCanvasMoveMode(false);setCanvasCreateMode(false);setCanvasCreateDraft(undefined);setDeletePrompt(undefined);setSelectedNodeRenderId(undefined);
    setActiveRelationRole(null);setEditingRelation(undefined);setRelRoles({});setRelationValues({});
    loadSource('');setTypeId(next.editor.schema.listRecordTypes()[0]?.id??'');setValues({});
    setRelationType(next.editor.schema.toJSON().relationTypes[0]?.id??'');setSelected('');clearRelationSelection();setSearch('');
    setContextId('');setContextView(undefined);setUnitScope(undefined);setUnitTrail([]);setEntryAnchor('');setReturnPath(undefined);
    const url=new URL(window.location.href);url.searchParams.delete('pack');url.searchParams.delete('resume');
    url.searchParams.set('workspace',prepared.key.slice('workspace:'.length));window.history.replaceState(null,'',url);
  }
  function currentLocalCheckpointWorkspace(){
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current)throw Error('工作区正在更新，请稍后重试。');
    return current;
  }
  async function returnToWorkspaceStart(){
    if(writingWorkspace.current)return;
    try{
      if(ws&&!projectReadOnly)await saveScopedWorkspace(ws);
      allowNavigation.current=true;window.location.assign(window.location.pathname);
    }catch(error){setNotice(`无法保存到本地缓存。${String(error)}`);}
  }
  function requestNavigation(action:'home'|'new'|'import'|'versioned-copy'){
    if(relationChoiceBusyRef.current)return;
    invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);
    if(projectDirtyRef.current){setPendingNavigation(action);return;}
    continueNavigation(action);
  }
  function continueNavigation(action:NonNullable<typeof pendingNavigation>){
    setPendingNavigation(undefined);
    if(action==='home')void returnToWorkspaceStart();
    else if(action==='new')window.open(newWorkspaceHref(),'_blank','noopener');
    else if(action==='import')pickImportedWorkspace();
    else void openVersionedCopy();
  }
  function discardEditorDraft(){
    setValues({});setRelationValues({});setRelRoles({});setEditingRelation(undefined);loadSource('');
    setNewLabel('');setRecordTypeFields(defaultRecordTypeFields());setMigrationDefaults({});setConfirmSchemaDrop(false);
    clearEditorDraft();
  }
  function changeWorkspaceView(id:string){
    if(!ws||writingWorkspace.current||relationChoiceBusyRef.current)return;
    const next=selectWorkspaceView(ws,id);
    if(next===ws)return;
    invalidateRelationChoice();
    setDeletePrompt(undefined);
    if(mode==='position')changeMode('explore');
    setContextId('');setContextView(undefined);setUnitScope(undefined);setUnitTrail([]);
    setEntryAnchor('');setReturnPath(undefined);clearRelationSelection();setZoom(.62);
    setWs(next);
  }
  function authoringLayerSelector(){
    if(!authoredConfig)return null;
    return <label className="field">目标图层<select aria-label="新内容所属图层" value={authoringLayer?.id??''} onChange={event=>{
      selectAuthoringLayer(event.target.value,{additive:false});setRelationDisplayChoices({});
    }}>
      {!authoredConfig.layers.length&&<option value="">请先创建图层</option>}
      {authoredConfig.layers.map(layer=><option key={layer.id} value={layer.id}>{layer.name}{layer.visible?'':'（已隐藏）'}</option>)}
    </select></label>;
  }
  const layerContents=new Map<string,AuthoringLayerContent>((authoredConfig?.layers??[]).map(layer=>[layer.id,{
    nodes:(authoredConfig?.nodeDisplays??[]).filter(item=>item.layerId===layer.id).map(item=>({
      id:item.id,label:authoredNodeDisplayName(item,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名节点'),
    })),
    relations:(authoredConfig?.relationDisplays??[]).filter(item=>item.layerId===layer.id).map(item=>({
      id:item.id,label:relationName(item.relationId),
    })),
  }]));
  const layerSelectionCounts=new Map<string,number>();
  for(const item of canvasSelection){
    const layer=authoredConfig?.nodeDisplays.find(node=>node.id===item.nodeDisplayId)?.layerId;
    if(layer)layerSelectionCounts.set(layer,(layerSelectionCounts.get(layer)??0)+1);
  }
  return <div className="workspace" inert={spatialProjectionPending&&!versionedCanvas.error?true:undefined}>
    <header className="bar" inert={relationChoiceBusy||!!participantReview?true:undefined}><div className="brand">{shared?'脉络':<button type="button" className="workspace-home" aria-label="返回工作区首页"
      disabled={projectPreparing||!!canvasCreateDraft||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen} onClick={()=>requestNavigation('home')}>脉络</button>} <span>{shared?'共享工作区':'ATLAS / 0.5'}</span></div><nav className="toolbar" aria-label="工作模式">
      {import.meta.env.DEV&&<button type="button" aria-pressed={inspectOpen} disabled={!ws} onClick={()=>setInspectOpen(value=>!value)}>诊断模式</button>}
      {(['explore','record','relation','schema','source','context'] as const).filter(x=>!shared||x==='explore'||x==='relation').map(x=><button key={x} disabled={!ws||projectPreparing||!!canvasCreateDraft||projectReadOnly&&x!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||layerWorkspaceMode==='preview'&&x!=='explore'} className={mode===x?'active':''} onClick={()=>changeMode(x)}>{({explore:'探索',record:'记录',relation:'关系',schema:'类型',source:'来源',context:'研究语境'} as const)[x]}</button>)}
      {authoredConfig&&<button type="button" aria-pressed={layerWorkspaceMode==='preview'} disabled={projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal||savingRelation}
        onClick={()=>{changeMode('explore');layerZoomAnchor.current=undefined;layerZoomIntent.current=undefined;setLayerWorkspaceMode(layerWorkspaceMode==='edit'?'preview':'edit');}}>{layerWorkspaceMode==='preview'?'返回编辑':'预览'}</button>}
      {!shared&&authoredConfig&&<button type="button" aria-pressed={canvasMoveMode} disabled={projectReadOnly||projectPreparing||!!canvasCreateDraft||layerWorkspaceMode==='preview'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal}
        onClick={()=>{if(canvasMoveMode){setCanvasMoveMode(false);canvasDragSession.current=undefined;setCanvasDragPreview(undefined);return;}changeMode('explore');setCanvasMoveMode(true);}}>移动</button>}
      {!shared&&authoredConfig&&<button type="button" aria-pressed={canvasLinkMode} disabled={projectReadOnly||projectPreparing||!!canvasCreateDraft||layerWorkspaceMode==='preview'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal}
        onClick={()=>{if(canvasLinkMode){invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);return;}changeMode('explore');setCanvasLinkMode(true);}}>连线</button>}
      {!shared&&<button type="button" aria-pressed={canvasCreateMode} disabled={!ws||projectReadOnly||projectPreparing||layerWorkspaceMode==='preview'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal||!!canvasCreateDraft}
        onClick={()=>{
          if(canvasCreateMode){setCanvasCreateMode(false);setNotice('已退出画布建点');return;}
          const current=latestWorkspace.current;
          try{if(!current)throw Error('工作区尚未准备好。');canvasCreationTarget(current);changeMode('explore');setCanvasCreateMode(true);setNotice('请点击当前图层的空白处。');}
          catch(error){setNotice(error instanceof Error?error.message:String(error));}
        }}>画布建点</button>}
      {!shared&&<button type="button" disabled={!!canvasCreateDraft||!ws||projectReadOnly||projectPreparing||layerWorkspaceMode==='preview'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal} onClick={()=>{changeMode('explore');setLayerEditorOpen(true);}}>编辑图层</button>}
      {availableViews.length>1&&<label className="view-picker">视图
        <select aria-label="当前视图" value={ws?.view.id} disabled={projectReadOnly||projectPreparing||!!canvasCreateDraft||layerEditorOpen||copyPanelOpen||!!reveal} onChange={event=>changeWorkspaceView(event.target.value)}>
          {availableViews.map((view,index)=><option key={view.id} value={view.id}>{typeof view.label==='string'&&view.label.trim()?view.label:`视图 ${index+1}`}</option>)}
        </select>
      </label>}
      {shared?<><span aria-label="共享工作区版本">{sharedRevision===undefined?'连接中':`版本 ${sharedRevision}`}</span>
        <SharedCheckpointMenu disabled={!ws||savingRelation} onChange={(next,notice)=>{
          setSharedRevision(next.revision);
          setWs(ws?selectWorkspaceView(next.workspace,ws.view.id):next.workspace);
          setNotice(notice);
        }}/></>:
        <><button onClick={()=>updateUndo('undo')} disabled={!!canvasCreateDraft||projectReadOnly||projectPreparing||!(ws&&usesUnifiedHistory(ws)?historyState?.key===workspaceCacheKey&&historyState.canUndo:ws?.editor.canUndo)||copyPanelOpen}>撤销</button><button onClick={()=>updateUndo('redo')} disabled={!!canvasCreateDraft||projectReadOnly||projectPreparing||!(ws&&usesUnifiedHistory(ws)?historyState?.key===workspaceCacheKey&&historyState.canRedo:ws?.editor.canRedo)||copyPanelOpen}>重做</button>
          <LocalCheckpointMenu key={workspaceCacheKey} slot={workspaceCacheKey} disabled={!!canvasCreateDraft||!ws||projectReadOnly||projectPreparing||editorDraftDirty||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen}
            getWorkspace={()=>{if(cacheKeyRef.current!==workspaceCacheKey)throw Error('工作区已切换');return currentLocalCheckpointWorkspace();}}
            beforeAction={()=>{if(cacheKeyRef.current!==workspaceCacheKey)throw Error('工作区已切换');return saveScopedWorkspace(currentLocalCheckpointWorkspace(),workspaceCacheKey);}}/>
        </>}
      <button className={`renderer-toggle ${renderer==='3d'?'active':''}`} disabled={!!canvasCreateDraft||!!reveal} onClick={()=>switchRenderer(renderer==='3d'?'2d':'3d')} title="切换二维/三维渲染">{renderer==='3d'?'三维':'二维'}</button>
      {!shared&&<><button type="button" disabled={projectPreparing||!!canvasCreateDraft||!ws||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen} aria-expanded={projectPanelOpen} onClick={()=>setProjectPanelOpen(value=>!value)}>项目文件</button>
        {!projectPanelOpen&&projectSessionId&&projectDirty&&<span className="project-unsaved-state">项目修改尚未保存</span>}
        <button disabled={projectPreparing||!!canvasCreateDraft} onClick={()=>requestNavigation('new')}>新建工作区</button><button onClick={saveCurrentWorkspace} disabled={!ws||projectReadOnly||projectPreparing||editorDraftDirty||!!canvasCreateDraft}>保存到本地缓存</button></>}
      <button onClick={()=>ws&&void downloadWorkspaceArchive(ws).catch(error=>setNotice(`导出未完成：${String(error)}`))} disabled={!ws||projectPreparing||projectReadOnly||!!canvasCreateDraft||!shared&&(!!projectSessionId||projectOrigin==='project-v2-recovery'||projectOrigin==='imported-current-recovery'||!projectOrigin&&!packName)}>导出 ZIP</button>
      {!shared&&<><button disabled={!!canvasCreateDraft||!ws||projectPreparing||!!reveal||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen} onClick={()=>chooseImport(true)}>导入到新工作区</button><input className="sr-only" ref={fileInput} type="file" accept=".json,.zip" onChange={selectImportFile}/></>}
    </nav></header>
    {!shared&&<div className="project-file-panel" hidden={!projectPanelOpen}>
      {projectPreparing&&<p role="status">正在保存当前工作区并准备项目…</p>}
      <ProjectFileControls workspace={workspace} workspaceRevision={revision} pendingEditorDraft={editorDraftDirty||!!canvasCreateDraft} editorDraftRevision={editorDraftRevision} workspaceCacheKey={workspaceCacheKey} activeProjectSessionId={projectSessionId}
        workspaceOrigin={projectOrigin} recoverySourceSha256={projectRecoverySha} onPrepareOpen={prepareProject} onPrepareWrite={prepareProjectWrite} onOpen={adoptProject}
        onDirtyChange={value=>{projectDirtyRef.current=value;setProjectDirty(value);}} shouldWarnBeforeUnload={()=>!allowNavigation.current} disabled={projectPreparing||!!canvasCreateDraft||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen}/>
      {editorDraftDirty&&mode==='explore'&&<button type="button" onClick={discardEditorDraft}>放弃编辑草稿</button>}
    </div>}
    {projectReadOnly&&<p className="project-readonly-state" role="status">只读项目：来源或命名快照尚未验证。</p>}
    {pendingImportFile&&<section className="project-file-confirm" role="dialog" aria-label="导入工作区副本">
      <p>导入「{pendingImportFile.name}」时会创建独立副本。旧版工作区会迁移到当前格式，原文件不会修改。</p>
      <button type="button" onClick={()=>void importFile()}>导入副本</button>
      <button type="button" onClick={()=>setPendingImportFile(undefined)}>取消</button>
    </section>}
    {pendingNavigation&&<section className="project-file-confirm" role="dialog" aria-label="未保存的修改" onKeyDown={event=>{if(event.key==='Escape')setPendingNavigation(undefined);}}>
      <p>{pendingNavigation==='new'?'当前页面和编辑草稿会继续保留。':editorDraftDirty?'编辑面板中有尚未应用的内容，继续会放弃它。':'项目文件尚未保存。当前修改会保留在本地工作区，恢复项目附件时需要原项目或备份。'}</p>
      {pendingNavigation==='import'&&<p>支持的旧版工作区会转换为新版副本，所选原文件会保留在新工作区的本地缓存中。</p>}
      <button type="button" onClick={()=>continueNavigation(pendingNavigation)}>{editorDraftDirty&&pendingNavigation!=='new'?'放弃草稿并继续':'保留草稿并继续'}</button>
      <button ref={cancelNavigation} type="button" onClick={()=>setPendingNavigation(undefined)}>取消</button>
    </section>}
    {pendingEditorMode&&<section className="project-file-confirm" role="dialog" aria-label="未应用的编辑" onKeyDown={event=>{if(event.key==='Escape')setPendingEditorMode(undefined);}}>
      <p>编辑面板中有尚未应用的内容，切换后会放弃这些内容。</p>
      <button type="button" onClick={()=>{const next=pendingEditorMode;setPendingEditorMode(undefined);changeMode(next,true);}}>放弃并{pendingEditorMode==='explore'?'关闭':'切换'}</button>
      <button ref={continueEditor} type="button" onClick={()=>setPendingEditorMode(undefined)}>继续编辑</button>
    </section>}
    {relationChoice&&<section role="dialog" aria-label="选择关系" className="graph-deletion-confirm" style={{overflowY:'auto'}}>
      <h2>选择关系</h2><p>引用时使用已有关系的内容和来源；新建会保留本次输入。</p>
      <div inert={relationChoiceBusy?true:undefined}>
      {relationChoice.candidates.map(candidate=>{
        const type=relationTypes.find(item=>item.id===candidate.typeId);
        const evidence=collectRelationEvidence(candidate,type,ws?.contexts??[]);
        for(const citation of workspaceCitations?.evidence?.citations.values()??[])if(citation.target.kind==='relation'&&citation.target.id===candidate.id)evidence.sourceIds.add(citation.locator.sourceId);
        const layers=[...new Set((ws?.viewEditors??[]).flatMap(editor=>{
          const inspected=inspectAuthoredDisplay(editor.view);if(inspected.status!=='authored')return [];
          return inspected.config.relationDisplays.filter(item=>item.relationId===candidate.id).map(item=>{
            const name=inspected.config.layers.find(layer=>layer.id===item.layerId)?.name??'未命名图层';
            return `${typeof editor.view.label==='string'&&editor.view.label?editor.view.label:'未命名视图'} / ${name}`;
          });
        }))];
        return <div key={candidate.id}>
          <label><input type="radio" name="relation-reference" checked={relationChoice.selected===candidate.id} onChange={()=>setRelationChoice({...relationChoice,selected:candidate.id,bindings:{},error:undefined})}/>
            {relationName(candidate.id)} · {type?.label??'未命名关系类型'}</label>
          <p>{Object.entries(candidate.roles).map(([role,ids])=>`${roleLabel(role,type?.roles[role]?.label)}：${ids.map(id=>referenceRecordNames.get(id)??'找不到原记录').join('、')}`).join('；')}</p>
          {typeof candidate.fields.description==='string'&&candidate.fields.description&&<p>{candidate.fields.description}</p>}
          {!!evidence.sourceIds.size&&<p>来源：{[...evidence.sourceIds].map(id=>referenceSourceNames.get(id)??'找不到原来源').join('、')}</p>}
          {!!layers.length&&<p>已有图层：{layers.join('、')}</p>}
          {relationChoice.selected===candidate.id&&!relationChoice.canvas&&Object.entries(candidate.roles).flatMap(([role,ids])=>ids.map((id,index)=>{
            const matches=authoredConfig?.nodeDisplays.filter(node=>node.layerId===relationChoice.layerId&&node.entityId===id)??[];
            const key=JSON.stringify([role,index]);
            return matches.length>1?<label className="field" key={key}>{roleLabel(role,type?.roles[role]?.label)}「{referenceRecordNames.get(id)??'未命名节点'}」的显示位置
              <select value={relationChoice.bindings[key]??''} onChange={event=>setRelationChoice({...relationChoice,bindings:{...relationChoice.bindings,[key]:event.target.value}})}>
                <option value="">请选择</option>{matches.map((node,position)=><option key={node.id} value={node.id}>第 {position+1} 处{node.position?`（${node.position.x}, ${node.position.y}）`:''}</option>)}
              </select></label>:matches.length===0?<p key={key}>「{referenceRecordNames.get(id)??'未命名节点'}」不在目标图层，请先添加显示。</p>:null;
          }))}
        </div>;
      })}
      </div>
      {relationChoice.error&&<p role="alert">{relationChoice.error}</p>}
      <button type="button" disabled={relationChoiceBusy||!relationChoice.selected} onClick={()=>void acceptRelationChoice('reference')}>引用已有关系</button>{' '}
      <button type="button" disabled={relationChoiceBusy} onClick={()=>void acceptRelationChoice('new')}>新建独立关系</button>{' '}
      <button type="button" disabled={relationChoiceBusy} onClick={()=>{invalidateRelationChoice();if(relationChoice.canvas){setCanvasLinkMode(false);setCanvasLinkStart(undefined);}}}>取消</button>
    </section>}
    {participantReview&&<section role="dialog" aria-modal="true" aria-label="关系参与者影响" className="graph-deletion-confirm" style={{overflowY:'auto'}}>
      <h2>关系参与者影响</h2><p>关系内容会在各处同步。请确认每处显示的变化。</p>
      {participantReview.plan.impacts.map(impact=>{
        const role=roleLabel(impact.role,relationDraftType?.roles[impact.role]?.label),person=referenceRecordNames.get(impact.participantId)??impact.participantId;
        return <div key={impact.key}><p>{impact.viewName} · {impact.layerName} · {role} · {person}</p>
          {impact.kind==='remove'?<p>移除该处的分支。</p>:<label className="field">选择显示位置
            <select aria-label={`${impact.layerName} · ${role} · ${person}`} value={participantReview.choices[impact.key]??''}
              onChange={event=>setParticipantReview({...participantReview,choices:{...participantReview.choices,[impact.key]:event.target.value},error:undefined})}>
              <option value="">请选择</option><option value="__hide__">此处暂不显示</option>
              {impact.targets.map((target,index)=><option key={target.nodeDisplayId} value={target.nodeDisplayId}>
                {referenceRecordNames.get(target.participantId)??target.participantId} · 第 {index+1} 处{target.position?`（${target.position.x}, ${target.position.y}）`:''}
              </option>)}
            </select></label>}</div>;
      })}
      {participantReview.error&&<p role="alert">{participantReview.error}</p>}
      <button type="button" onClick={()=>void confirmParticipantEdit()}>确认修改</button>{' '}
      <button type="button" onClick={()=>setParticipantReview(undefined)}>取消</button>
    </section>}
    <main className="canvas-frame" inert={projectPreparing||relationChoiceBusy||!!participantReview||spatialProjectionPending?true:undefined} data-projection-pending={spatialProjectionPending?'true':undefined} data-editor-open={mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen} data-picking-relation-role={pickingRelationRole?activeRelationRole:undefined}
      data-creating-node={canvasCreateMode?'true':undefined} data-placing-node={placement?'true':undefined}>{ws&&projection&&(!empty||canvasCreateMode)?(renderer==='3d'
      ?<SpatialWorkspace key={workspaceCacheKey} projectionPending={spatialProjectionPending}
        viewScopeId={viewScopeId}
        temporaryNavigation={!!reveal}
        controls={spatialControls}
        onReady={()=>setSpatialReady(true)}
        resolveMacroTarget={contextMacroTarget}
        contextEntryId={entryAnchor||undefined}
        view={renderView??ws.view}
        presentation={ws.presentation}
        organization={reveal?undefined:ws.organization}
        graph={projection}
        authoredProjection={currentSpatialProjection}
        authoredNodeStyles={authoredNodeStyles?.value?.styles}
        selectedNodeRenderId={focusedNodeRenderId}
        selectedNodeRenderIds={selectedCanvasRenderIds}
        records={wsSnapshot!.records}
        relations={relationsList}
        roleName={canvasRoleName}
        selectedId={selected}
        selectedRelationId={selectedRelationId}
        level={projection.level??'overview'}
        semanticZoom={zoom}
        inspectorOpen={mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen}
        inspectorSide={narrow?'bottom':'right'}
        reducedMotion={reducedMotion}
        onSelect={selectCanvasRecord}
        placement={placement}
        blankCreation={blankCreation}
        nodeDrag={canvasNodeDrag}
        onSelectRelation={canvasLinkMode?undefined:selectCanvasRelation}
        selectedRelationRenderId={selectedRelationRenderId}
        suppressDoubleSelectNavigation={pickingRelationRole||canvasLinkMode||canvasCreateMode}
        onSemanticZoom={onSpatialZoom}
        onLayerZoomInput={handleSpatialLayerZoomInput}
        onLevelChange={()=>{/* 层级由投影重新计算，无需额外状态 */}}
        onFallback={()=>setSpatialReady(false)} onRendererChange={switchRenderer}
      />
      :<CanvasAtlas key={viewScopeId} ws={ws} projection={projection} view={atlasView??ws.view} displayPositions={currentCanvasPositions} displayLabels={authoredLabels} authoredStyles={canvasStyles?.value?.styles} authoredNodeStyles={authoredNodeStyles?.value?.styles} zoom={zoom} onZoom={onAtlasZoom} selected={selected} selectedNodeRenderId={focusedNodeRenderId} selectedNodeRenderIds={selectedCanvasRenderIds} onSelect={selectCanvasRecord} placement={placement} blankCreation={blankCreation} nodeDrag={canvasNodeDrag} positionEditorOpen={mode==='position'||canvasLinkMode||canvasMoveMode||canvasCreateMode} selectedRelationId={selectedRelationId} selectedRelationRenderId={selectedRelationRenderId} onSelectRelation={pickingRelationRole||canvasLinkMode?undefined:selectCanvasRelation} controls={atlas} dimContext={!!scopedSection}/>)
      :!ws?<div className="loading">正在装载知识网络…</div>:null}
      {spatialProjectionPending&&<div className="spatial-loading" role={versionedCanvas.error?'alert':'status'}>{versionedCanvas.error?'图层布局未完成：'+versionedCanvas.error:'正在更新三维画布…'}</div>}
      {authoredCanvas.error&&<div className="spatial-warnings" role="alert">图层布局未完成：{authoredCanvas.error}</div>}
      {authoredNodeStyles?.error&&<div className="spatial-warnings" role="alert">节点样式无法读取：{authoredNodeStyles.error}</div>}
      {canvasCreateMode&&!canvasCreateDraft&&<div className="canvas-create-hint" role="status">点击图层空白处建点 · Esc 退出</div>}
      {renderer==='2d'&&canvasStyles?.error&&<div className="spatial-warnings" role="alert">作者样式无法读取：{canvasStyles.error}</div>}
      {renderer==='2d'&&canvasStyles?.value?.status==='occupied'&&<div className="spatial-warnings" role="alert">视图包含无法识别的作者样式，当前使用默认线条。</div>}
      {relationLineChoices.length>0&&<section className="canvas-relation-inspector" data-side={relationPanelSide} aria-label="选择关系线">
        <button className="relation-close" type="button" aria-label="关闭关系线选择" onClick={clearRelationSelection}>×</button>
        <div className="form"><h2>选择关系线</h2><ul>{describedChoices.map(choice=>{
          const {branch,line,label}=choice;
          return <li key={line.renderId}><button className="zoom-chip" onClick={()=>openRelationLine(line.relationId,branch?.renderId)}>
            {label}
          </button></li>;
        })}</ul></div>
      </section>}
      {ws&&snapshot&&selectedRelation&&<div className="canvas-relation-inspector" data-side={relationPanelSide} ref={relationInspector}
        tabIndex={-1} role="region" aria-label="关系详情" onKeyDown={event=>{if(event.key==='Escape'&&!stylePanelOpen)closeRelationDetails();}}>
        <button className="relation-close" type="button" aria-label="关闭关系详情" onClick={closeRelationDetails}>×</button>
        {activeLine&&<section className="relation-line-scope" aria-label="当前关系线" key={activeLine.renderId}>
          <dl>
            <div><dt>图层</dt><dd>{layerName(activeLine.layerId)}</dd></div>
            <div><dt>角色</dt><dd>{nameOfRole(selectedRelation.id,activeLine.role)}</dd></div>
            <div><dt>参与者</dt><dd>{referenceRecordNames.get(activeLine.participantId)??'找不到原记录'}</dd></div>
          </dl>
          <details>
            <summary>技术信息</summary>
            <dl>
              <div><dt>显示 ID</dt><dd>{activeLine.displayId}</dd></div>
              <div><dt>分支 ID</dt><dd>{activeLine.branchId}</dd></div>
              <div><dt>关系 ID</dt><dd>{selectedRelation.id}</dd></div>
            </dl>
          </details>
        </section>}
        <RelationDetails relation={selectedRelation} type={relationTypes.find(type=>type.id===selectedRelation.typeId)}
          snapshot={snapshot} contexts={ws.contexts??[]} presentation={ws.presentation}
          recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} sourceName={id=>referenceSourceNames.get(id)??'找不到原来源'}
          roleName={role=>canvasRoleName(selectedRelation.id,role)}
          onFocus={focusContextRecord} onEdit={projectReadOnly||layerWorkspaceMode==='preview'?undefined:()=>{if(!savingRelation&&!stylePanelOpen&&!nodeStyleOpen){showRelation(selectedRelation.id);changeMode('relation');}}}/>
        {!shared&&!projectReadOnly&&!reveal&&layerWorkspaceMode!=='preview'&&<div className="relation-edit-actions">
          {activeLine&&<button type="button" className="zoom-chip" disabled={stylePanelOpen||nodeStyleOpen||mode!=='explore'||layerEditorOpen}
            onClick={()=>setStylePanelOpen(true)}>编辑线条样式</button>}
          {activeLine&&<button type="button" className="zoom-chip" onClick={()=>setRemovingBranch(activeLine.renderId)}>移除此分支</button>}
          <button type="button" className="zoom-chip destructive-action" onClick={()=>optionallyDelete({
            type:'relation.delete',id:selectedRelation.id,expectedRevision:selectedRelation.revision??0,
          },relationName(selectedRelation.id))}>删除共享关系</button>
          {activeLine&&removingBranch===activeLine.renderId&&<section className="layer-remove-preview" aria-label="移除分支影响">
            <p>将移除「{layerName(activeLine.layerId)}」中的「{nameOfRole(selectedRelation.id,activeLine.role)}」分支。共享关系和出处保留。</p>
            <button type="button" className="zoom-chip destructive-action" onClick={()=>void removeSelectedBranch()}>确认移除分支</button>{' '}
            <button type="button" className="zoom-chip" onClick={()=>setRemovingBranch(undefined)}>取消</button>
          </section>}
        </div>}
        {workspaceCitations?.error&&<div className="form">
          <p>无法读取当前工作区的引文资源。原始资源仍在包内。</p>
          <details><summary>技术信息</summary>{workspaceCitations.error}</details>
        </div>}
        {workspaceCitations?.evidence&&<CitationEvidence key={selectedRelation.id} relation={selectedRelation} snapshot={workspaceCitations.evidence}
          sourceTitle={id=>referenceSourceNames.get(id)??'找不到原来源'} saving={savingCitation}
          onReverify={shared||projectReadOnly||layerWorkspaceMode==='preview'?undefined:(id,expectedLocator,locator)=>commitCitation({type:'citation.reverify',id,expectedLocator,
            expectedVersionId:expectedLocator.versionId,locator})}
          onSetCitation={shared||projectReadOnly||layerWorkspaceMode==='preview'?undefined:value=>commitCitation({type:'citation.set',value})}/>}
      </div>}
      {selectedRecord&&mode==='explore'&&!shared&&!layerEditorOpen&&!copyPanelOpen&&!selectedRelation&&!relationLineChoices.length&&!reveal&&
        <section className="record-selection-actions" aria-label="选中节点操作">
          {projectReadOnly||layerWorkspaceMode==='preview'?<><strong>{selectionTitle||'未命名记录'}</strong>{selectedNodeDisplay&&<span>{layerName(selectedNodeDisplay.layerId)}</span>}</>:
          canvasSelection.length>1?<>
          <strong>已选择 {canvasSelection.length} 个节点</strong>
          {authoredConfig&&<button type="button" className="zoom-chip" onClick={openLayerCopy}>复制到图层</button>}
          {authoredConfig&&<button type="button" className="zoom-chip" onClick={()=>setBatchPositionOpen(value=>!value)}>移动选中节点</button>}
          {authoredConfig&&<button type="button" className="zoom-chip" disabled={!ws?.viewEditor.canUndo} onClick={()=>void persistViewChange('undo').catch(error=>setNotice(String(error)))}>撤销视图修改</button>}
          {authoredConfig&&<button type="button" className="zoom-chip" disabled={!ws?.viewEditor.canRedo} onClick={()=>void persistViewChange('redo').catch(error=>setNotice(String(error)))}>重做视图修改</button>}
          {batchPositionOpen&&authoredConfig&&<div className="form" aria-label="批量移动节点">
            <label className="field">水平位移<input type="number" value={batchOffsetX} onChange={event=>setBatchOffsetX(event.target.value)}/></label>
            <label className="field">垂直位移<input type="number" value={batchOffsetY} onChange={event=>setBatchOffsetY(event.target.value)}/></label>
            <button type="button" className="primary" disabled={batchPositionBusy} onClick={()=>void moveSelectedDisplays()}>应用位移</button>
            <button type="button" className="zoom-chip" disabled={batchPositionBusy} onClick={()=>setBatchPositionOpen(false)}>取消</button>
          </div>}
          </>:<>
          <strong>{selectionTitle||'未命名记录'}</strong>
          {authoredConfig&&<button type="button" className="zoom-chip" onClick={openLayerCopy}>复制到图层</button>}
          {selectedNodeDisplay&&<span>{layerName(selectedNodeDisplay.layerId)}</span>}
          {selectedStyleNode&&<button type="button" className="zoom-chip" disabled={stylePanelOpen||nodeStyleOpen}
            onClick={()=>setNodeStyleOpen(true)}>编辑节点样式</button>}
          <button type="button" className="zoom-chip" onClick={editSelected}>编辑记录</button>
          {authoredConfig?(selectedNodeDisplay?<button type="button" className="zoom-chip" onClick={()=>{
            setPositionDisplayId(selectedNodeDisplay.nodeDisplayId);changeMode('position');
          }}>移动此节点显示</button>:<small>点选画布中要移动的节点显示。</small>):
            !semanticConfig?<button type="button" className="zoom-chip" onClick={()=>changeMode('position')}>移动节点</button>:
            context&&<button type="button" className="zoom-chip" onClick={()=>changeMode('context')}>专题布局</button>}
          <button type="button" className="zoom-chip destructive-action" onClick={()=>optionallyDelete({
            type:'record.delete',id:selectedRecord.id,expectedRevision:selectedRecord.revision??0,
          },selectedName||selectedRecord.id)}>删除共享记录</button>
          </>}
        </section>}
      {deletePrompt&&<section className="graph-deletion-confirm" aria-label="删除确认">
        <h2>删除「{deletePrompt.label}」</h2>
        <div className="graph-deletion-impact">
          {deletePrompt.pending?<p>正在准备删除影响预览…</p>:deletePrompt.preview?<>
            <p>删除共享节点及其相关显示。来源保留，删除后可以撤销。</p>
            <p>将删除 {deletePrompt.preview.relations.filter(item=>item.action==='delete').length} 条二元关系</p>
            <ul>{deletePrompt.preview.relations.filter(item=>item.action==='delete').map(item=><li key={item.relationId}>
              {deletePrompt.relationDetails?.[item.relationId]?.label??'未命名关系'}：{item.remainingParticipants.map(node=>deletePrompt.names?.records[node.id]??'找不到原节点').join('、')||'无其他参与者'}
            </li>)}</ul>
            <p>将保留并更新 {deletePrompt.preview.relations.filter(item=>item.action==='update').length} 条多角色关系</p>
            <ul>{deletePrompt.preview.relations.filter(item=>item.action==='update').map(item=>{
              const info=deletePrompt.relationDetails?.[item.relationId];
              return <li key={item.relationId}>{info?.label??'未命名关系'}：移除{info?.removedRoles.join('、')}；保留 {item.remainingParticipants.map(node=>deletePrompt.names?.records[node.id]??'找不到原节点').join('、')||'无其他参与者'}。
                {!!info?.missingRoles.length&&<> {info.missingRoles.join('、')}需要补全。</>}</li>;
            })}</ul>
            <p>{deletePrompt.preview.relatedNodes.length} 个相关节点保留</p>
            {!!deletePrompt.preview.relatedNodes.length&&<p>{deletePrompt.preview.relatedNodes.map(node=>deletePrompt.names?.records[node.id]??'找不到原节点').join('、')}</p>}
            <p>受影响图层：{deletePrompt.preview.views.flatMap(view=>[...view.nodes,...view.branches].map(item=>`${view.label===view.viewId?'未命名视图':view.label} / ${item.layerName===item.layerId?'未命名图层':item.layerName}`)).filter((item,index,all)=>all.indexOf(item)===index).join('、')||'无'}</p>
            {!!deletePrompt.preview.preservedSources.length&&<p>保留来源：{deletePrompt.preview.preservedSources.map(source=>deletePrompt.names?.sources[source.id]??'找不到原来源').join('、')}</p>}
            {!!deletePrompt.preview.citations.length&&<><p>将移除 {deletePrompt.preview.citations.length} 条直接引文，来源保留：</p><ul>{deletePrompt.preview.citations.map(citation=><li key={citation.citationId}>
              {citation.target.kind==='record'?'节点':'关系'}「{citation.target.kind==='record'?deletePrompt.names?.records[citation.target.id]??'找不到原节点':deletePrompt.names?.relations[citation.target.id]??'找不到原关系'}」 · 来源：{citation.sourceIds.map(id=>deletePrompt.names?.sources[id]??'找不到原来源').join('、')||'未标明来源'} · {deletionCitationLocation(citation.citation.locator,deletePrompt.preview?.baseline.sourceVersions)}
            </li>)}</ul></>}
            {!!deletePrompt.preview.fieldReferences.length&&<><p>将清空 {deletePrompt.preview.fieldReferences.length} 处可选引用：</p><ul>{deletePrompt.preview.fieldReferences.map(item=><li key={`${item.ownerKind}:${item.ownerId}:${item.fieldId}`}>
              {item.ownerKind==='record'?'节点':'关系'}「{item.ownerKind==='record'?deletePrompt.names?.records[item.ownerId]??'找不到原节点':deletePrompt.names?.relations[item.ownerId]??'找不到原关系'}」的「{deletePrompt.names?.fields[JSON.stringify([item.ownerKind,item.ownerId,item.fieldId])]??'未命名字段'}」
            </li>)}</ul></>}
          </>:!deletePrompt.error&&<p>删除作用于工作区里的共享{deletePrompt.operation.type==='record.delete'?'记录':'关系'}。可以撤销。</p>}
          {deletePrompt.error&&<p role="alert">{deletePrompt.error}</p>}
          {!!deletePrompt.blockingReasons?.length&&<ul>{deletePrompt.blockingReasons.map((reason,index)=><li key={index}>{reason}</li>)}</ul>}
          {(deletePrompt.detail||!!deletePrompt.preview?.citations.length||!!deletePrompt.preview?.fieldReferences.length)&&<details><summary>技术信息</summary>
            {deletePrompt.detail&&<pre>{deletePrompt.detail}</pre>}
            {deletePrompt.preview&&<pre>{JSON.stringify({citations:deletePrompt.preview.citations,fieldReferences:deletePrompt.preview.fieldReferences},null,2)}</pre>}
          </details>}
        </div>
        <div>{!deletePrompt.error&&!deletePrompt.pending&&<button type="button" className="zoom-chip destructive-action" disabled={deleteBusy} onClick={()=>void confirmDeletion()}>确认删除</button>}{' '}
        <button type="button" className="zoom-chip" disabled={deleteBusy} onClick={()=>setDeletePrompt(undefined)}>{deletePrompt.error?'关闭':'取消'}</button></div>
      </section>}
      {empty?<section className="empty-workspace" aria-label="空工作区">
        <h1>空工作区</h1>
        {!shared&&<div className="empty-workspace-actions">
          <button className="primary" disabled={projectReadOnly} onClick={()=>changeMode('record')}>{types.length>0?'创建首条记录':'新建节点'}</button>
          {!types.length&&<button className="zoom-chip" disabled={projectReadOnly} onClick={()=>changeMode('schema')}>新建类型</button>}
          <button className="zoom-chip" onClick={()=>chooseImport(false)}>导入类型或工作区</button>
        </div>}
      </section>:<div className="atlas-heading">{semanticConfig&&<div className="eyebrow">MATHEMATICS · PHYSICS · HISTORY</div>}<h1>{semanticConfig?'知识的形成与传递':'知识网络'}</h1></div>}
      {!empty&&<div className="floating-search"><input aria-label="搜索知识对象" value={search} placeholder="查找对象" onChange={e=>setSearch(e.target.value)}/>{canvasLinkMode&&<div className="zoom-chip" role="status">{canvasLinkStart?`起点：${canvasLinkStart.name} · 请选择终点`:'连线：请选择起点'} <button type="button" onClick={()=>{invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);}}>取消</button></div>}{canvasMoveMode&&<span className="zoom-chip" role="status">拖动节点移动，拖动画布平移</span>}{canvasSelection.length>1&&<span className="zoom-chip" role="status">已选择 {canvasSelection.length} 个节点</span>}{search&&<div className="search-results">{[...snapshot?.records.values()??[]].filter(r=>(referenceRecordNames.get(r.id)??'').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).slice(0,12).map(r=>{
        const name=referenceRecordNames.get(r.id),visibility=searchVisibility(r),descriptionId=`search-visibility-${encodeURIComponent(r.id)}`;
        return <button key={r.id} aria-label={name} aria-describedby={descriptionId} disabled={visibility.locatable===false} onClick={()=>chooseSearchResult(r)}><span>{name}</span><small id={descriptionId}>{visibility.label}{!visibility.visible&&visibility.locatable!==false&&visibility.label!=='画布状态尚未就绪'?' · 临时定位':''}</small></button>;
      })}</div>}
        {mode==='explore'&&!layerEditorOpen&&<VisibleRelationFinder choices={visibleRelationChoices} onChoose={openFinderRelation}/>}
        {reveal&&<div className="temporary-reveal" role="status"><span>临时定位：{getName(snapshot?.records.get(reveal.recordId),ws?.presentation)}</span><button type="button" onClick={endReveal}>返回原视图</button></div>}
        {layerNavigationAllowed&&!!(routes.length||showLayerReturn)&&<div className="authored-route-actions" aria-label="图层导航" role="group">
          {routeOptions.map(({id,node,direction,label})=><button type="button" key={id} className="zoom-chip"
            onClick={()=>followLayerRoute(node,direction)}>
            {label}
          </button>)}
          {showLayerReturn&&<button type="button" className="zoom-chip" onClick={returnToPreviousLayerVisit}>返回上一步</button>}
        </div>}
        {!authoredConfig&&entryContexts.map(item=><button className="zoom-chip" key={item.context.id} disabled={renderer==='3d'&&!spatialReady}
          onClick={()=>openContextFromAnchor(item.context.id)}>进入专题：{item.context.label}</button>)}
        {alternatePack&&<a className="corpus-switch" href={alternatePack.href}>{alternatePack.label}</a>}
        {!!semanticConfig?.detailBundles?.length&&<select className="corpus-topics" aria-label="选择研究专题" value={selected.startsWith('group:')?selected:''} onChange={e=>{if(e.target.value)setSelected(e.target.value);}}>
          <option value="">选择研究专题</option>
          {semanticConfig.detailBundles.map(bundle=><option key={bundle.id} value={'group:'+bundle.id}>{bundle.label}</option>)}
        </select>}
      </div>}
      {authoredConfig&&<div className="authoring-layer-dock" role="group" aria-label="当前视图图层">
        <AuthoringLayerList key={viewScopeId} layers={authoredConfig.layers} currentLayerId={authoringLayer?.id??null}
          contents={layerContents} selectionCounts={layerSelectionCounts}
          disabled={shared||projectReadOnly||projectPreparing||!!canvasCreateDraft||mode!=='explore'||layerWorkspaceMode==='preview'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal||savingRelation}
          onSelect={selectAuthoringLayer} onToggleVisibility={(id,visible)=>void setLayerVisibility(id,visible)}
          onEditLayer={id=>{selectAuthoringLayer(id,{additive:false});changeMode('explore');setLayerEditorOpen(true);}}
          onReorderLayer={(id,index)=>void reorderAuthoringLayer(id,index)}/>
      </div>}
      {canvasCreateDraft&&<CanvasNodeNameEditor anchor={canvasCreateDraft.anchor} onCommit={commitCanvasNode}
        onCancel={()=>setCanvasCreateDraft(undefined)} onCommitted={()=>setCanvasCreateDraft(undefined)}/>}
      {renderer==='3d'
        ?<footer className="status-bar status-bar-3d"><span>{selectedName||'全局网络'}</span><span>{authoredConfig?'' : (levelRule?.label??projection?.level??'')+' · '}{visibleCount} {authoredConfig?'个可见节点':'个可见对象'}{hiddenCount>0?` · ${hiddenCount} 项细节待展开`:''}</span><span className="zoom-hint">三维知识空间 · 拖动平移 / 滚轮缩放 / {authoredConfig?'双击聚焦':'双击深入'}</span><span className="renderer-badge">三维</span></footer>
        :<footer className="status-bar"><span>{selectedName||'全局网络'}</span><span>{levelRule?.label??projection?.level??''} · {visibleCount} 个可见对象{hiddenCount>0?` · ${hiddenCount} 项细节待展开`:''}</span>{nextLevelRule&&projection?.level===semanticRules[0]?.id&&<span className="zoom-hint">放大到 {nextLevelRule.enterZoom.toFixed(2)}× 或按「细节」展开</span>}<label>尺度 <input aria-label="缩放比例" type="range" min={MIN_SCALE} max={MAX_SCALE} step="0.01" value={clampScale(zoom)} onChange={e=>{const value=clampScale(Number(e.target.value));setZoom(value);atlas.current?.zoomTo(value);}}/></label><span>{zoom.toFixed(2)}×</span>{returnPath&&<span aria-label="跨尺度导航路径">{getName(snapshot?.records.get(returnPath.from),ws?.presentation)} → {getName(snapshot?.records.get(returnPath.to),ws?.presentation)}</span>}{context&&entryAnchor&&<button className="zoom-chip" onClick={returnToAtlasEntry}>返回专题入口</button>}<button className="zoom-chip" onClick={()=>atlas.current?.fit()}>总体</button><button className="zoom-chip" onClick={()=>atlas.current?.detail()}>细节</button></footer>}
    </main>
    {stylePanelOpen&&ws&&snapshot&&<AuthoredEdgeStylePanel view={ws.view} snapshot={snapshot}
      selection={activeLine?{displayId:activeLine.displayId,branchId:activeLine.branchId}:{displayId:''}}
      workspaceToken={ws.editor} recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} relationName={relationName}
      roleName={(role,relation)=>canvasRoleName(relation.id,role)}
      relationTypeName={id=>relationTypes.find(type=>type.id===id)?.label??'未命名关系类型'}
      relationFieldName={(typeId,fieldId)=>relationTypes.find(type=>type.id===typeId)?.fields.find(field=>field.id===fieldId)?.label??'未命名字段'}
      onSave={saveAuthoredEdgeStyles} canUndo={usesUnifiedHistory(ws)?!!historyState?.canUndo:ws.viewEditor.canUndo} canRedo={usesUnifiedHistory(ws)?!!historyState?.canRedo:ws.viewEditor.canRedo}
      onHistory={async direction=>{
        const current=latestWorkspace.current;if(!current)throw Error('工作区不可用');
        if(usesUnifiedHistory(current))await commitUnifiedHistory(current,{kind:direction});
        else{const next=stageWorkspaceViewEdit(current,direction);if(next!==current)await saveWorkspaceState(next);}
        setNotice(direction==='undo'?'已撤销视图修改':'已重做视图修改');
      }} onClose={()=>setStylePanelOpen(false)}/>}
    {import.meta.env.DEV&&inspectOpen&&<InspectPanel selection={inspectSelection()} onClose={()=>setInspectOpen(false)}
      camera={()=>renderer==='3d'?spatialControls.current?.snapshot().camera:atlas.current?.snapshot()}
      canvas={()=>document.querySelector<HTMLCanvasElement>(renderer==='3d'?'.spatial-canvas-host canvas':'canvas.atlas-canvas')??undefined}/>}
    {nodeStyleOpen&&ws&&snapshot&&<AuthoredNodeStylePanel view={ws.view} snapshot={snapshot} schema={ws.editor.schema.toJSON()}
      nodeDisplayId={selectedStyleNode?.nodeDisplayId??''} workspaceToken={ws.editor}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} sourceName={id=>referenceSourceNames.get(id)??'找不到原来源'} onSave={saveAuthoredNodeStyles}
      canUndo={ws.viewEditor.canUndo} canRedo={ws.viewEditor.canRedo}
      onHistory={async direction=>{
        const current=latestWorkspace.current;if(!current)throw Error('工作区不可用');
        const next=stageWorkspaceViewEdit(current,direction);
        if(next!==current)await saveWorkspaceState(next);
        setNotice(direction==='undo'?'已撤销视图修改':'已重做视图修改');
      }} onClose={()=>setNodeStyleOpen(false)}/>}
    {copyDisplayIds&&ws&&snapshot&&<LayerCopyPanel key={viewScopeId} view={ws.view} snapshot={snapshot} selectedDisplayIds={copyDisplayIds}
      citations={[...workspaceCitations?.evidence?.citations.values()??[]]} recordName={id=>referenceRecordNames.get(id)??'找不到原记录'}
      recordMatchName={id=>getName(snapshot.records.get(id),ws.presentation)||'未命名记录'}
      relationName={relationName} onPreview={usesUnifiedHistory(ws)?previewLayerCopy:undefined} onApply={applyLayerCopy} onClose={()=>{copyPlanRef.current=undefined;setCopyDisplayIds(undefined);}}/>}
    {layerEditorOpen&&ws&&snapshot&&projection&&<AuthoredLayerEditor key={viewScopeId} view={ws.view} snapshot={snapshot} projection={projection} initialLayerId={authoringLayer?.id}
      recordOptions={fieldReferences['record-reference']} relationOptions={relationReferences} roleName={nameOfRole}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} relationName={relationName}
      relationEvidence={id=>{const relation=snapshot.relations.get(id);return relation?moveRelationEvidence({relation,
        type:relationTypes.find(type=>type.id===relation.typeId),contexts:ws.contexts??[],
        citations:workspaceCitations?.evidence?[...workspaceCitations.evidence.citations.values()]:undefined,
        citationError:workspaceCitations?.error,sourceName:sourceId=>referenceSourceNames.get(sourceId)}):undefined;}}
      revisionToken={JSON.stringify([ws.editor.exportSession(),ws.viewEditor.exportSession(),ws.exchangeState,ws.contexts])}
      onMove={async (operation,expectedToken)=>{
        const current=latestWorkspace.current;
        if(!current||current.view.id!==ws.view.id||JSON.stringify([current.editor.exportSession(),current.viewEditor.exportSession(),current.exchangeState,current.contexts])!==expectedToken)
          throw Error('工作区已变化，请重新预览移动；输入内容仍然保留。');
        const next=stageWorkspaceViewEdit(current,operation);
        await saveWorkspaceState(next);
        setNotice('已移动节点显示，可撤销。');
      }}
      canUndo={ws.viewEditor.canUndo} canRedo={ws.viewEditor.canRedo} onHistory={persistViewChange}
      onSave={saveAuthoredLayers} onClose={()=>setLayerEditorOpen(false)}/>}
    {mode!=='explore'&&<aside className="inspector" aria-label="研究编辑器" inert={relationChoiceBusy||!!participantReview?true:undefined} onChangeCapture={markEditorDraft}><div className="inspector-title"><span>{mode==='schema'?'定义记录类型':mode==='record'?'编辑记录':mode==='relation'?'建立关系':mode==='context'?'研究语境':mode==='position'?'移动节点':'资料来源'}</span><button aria-label="关闭编辑面板" onClick={()=>changeMode('explore')}>×</button></div>
      {mode==='position'&&ws&&selectedRecord&&<div className="form">
        <button type="button" className="zoom-chip" aria-pressed={!!placement} onClick={()=>setPlacingPosition(value=>!value)}
          disabled={!!positionDisplayId&&!positionRenderId}>{placement?'取消画布放置':'在画布点选新位置'}</button>
        {placement&&<p className="help">在画布上点一下以固定新位置，或按 Esc 取消。</p>}
        <RecordPositionPanel key={JSON.stringify([viewScopeId,selectedRecord.id,positionDisplayId])}
          recordId={selectedRecord.id} name={positionDisplay?`${selectedName} · ${layerName(positionDisplay.layerId)}`:selectedName}
          position={positionDisplayId?positionDisplay?.position:ws.view.positions[selectedRecord.id]}
          canUndo={ws.viewEditor.canUndo} canRedo={ws.viewEditor.canRedo} onEdit={changeNodePosition}/>
      </div>}
      {mode==='context'&&ws&&<ResearchContextPanel workspace={ws} document={context} state={contextState}
        recordName={id=>referenceRecordNames.get(id)??context?.claims.find(claim=>claim.id===id)?.statement??'找不到原记录'}
        sourceOptions={fieldReferences['source-reference']} relationOptions={relationReferences}
        activeViewId={activeContextView} onChooseView={viewId=>{
          setContextView(viewId?{contextId,viewId}:undefined);setUnitScope(undefined);setUnitTrail([]);
        }} onChoose={id=>{setContextId(id);if(id!==contextId){setUnitScope(undefined);setUnitTrail([]);setEntryAnchor('');setReturnPath(undefined);}}}
        onSave={async proposed=>{
          const next=prepareContextCommit(proposed,ws.contexts??[],ws.contextVersions??[],contextReferences(ws.editor.snapshot));
          await saveWorkspaceState({...ws,...next});clearEditorDraft();
        }} onFocus={focusContextRecord} onExplore={(id,activity)=>{setUnitScope(undefined);setUnitTrail([]);exploreContextMember(id,activity);}} onExploreSection={exploreSection} scopedSectionId={scopedSection?.id} selectedId={selected} onFollowSectionRecord={followSectionRecord} onReturnSection={unitTrail.length?returnToPreviousSection:undefined} onClearSection={()=>{setUnitScope(undefined);setUnitTrail([]);}} onViewChange={persistViewChange}/>}
      {mode==='schema'&&<div className="form">
        {!!types.length&&<label className="field">记录类型操作<select value={schemaTargetId} onChange={event=>chooseSchemaTarget(event.target.value)}>
          <option value="">新建记录类型</option>
          {typeOptions.map(type=>
            <option key={type.id} value={type.id}>修改「{type.label}」</option>)}
        </select></label>}
        <label className="field">类型名称<input value={newLabel} onChange={e=>setNewLabel(e.target.value)}/></label>
        <FieldDefinitionEditor title="记录字段" addLabel="添加记录字段" fields={recordTypeFields} onChange={fields=>{
          setRecordTypeFields(fields);setConfirmSchemaDrop(false);
        }}/>
        {existingDraftType&&<>
          <p className="help">迁移影响 {[...snapshot?.records.values()??[]].filter(record=>record.typeId===existingDraftType.id).length} 条现有记录。修改字段名称会保留它的值。</p>
          {addedSchemaFields.map(field=><FieldInput key={field.id} references={referencesFor(field)}
            field={{...field,label:`为旧记录填写「${field.label||'新字段'}」默认值`,required:false}}
            value={migrationDefaults[field.id]??''} onChange={value=>setMigrationDefaults(previous=>({...previous,[field.id]:value}))}/>)}
          {!!removedSchemaFields.length&&<label className="field">
            <input type="checkbox" checked={confirmSchemaDrop} onChange={event=>setConfirmSchemaDrop(event.target.checked)}/>
            确认移除字段「{removedSchemaFields.map(field=>field.label??field.id).join('、')}」及其值
          </label>}
        </>}
        <button className="primary" onClick={publishSchema}>{existingDraftType?'执行类型迁移':'创建记录类型'}</button>
        {ws&&<SchemaImportPanel onPublish={value=>{
          if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
          if(ws.editor.schema.getRecordType(value.id))throw Error('该类型 ID 已存在');
          executeGraphBatch(ws.editor,[{type:'schema.publish',value}]);
          setTypeId(value.id);setValues({});setMode('record');setRevision(previous=>previous+1);clearEditorDraft();
          setNotice('已导入记录类型');
        }}/>}
        {ws&&<RelationSchemaPanel recordTypes={typeOptions} onPublish={value=>{
          if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
          if(ws.editor.schema.getRelationType(value.id))throw Error('该关系类型 ID 已存在');
          executeGraphBatch(ws.editor,[{type:'schema.relation.publish',value}]);
          setActiveRelationRole(null);setRelationType(value.id);setEditingRelation(undefined);
          setRelRoles({});setRelationValues({});setMode('relation');setRevision(previous=>previous+1);clearEditorDraft();
          setNotice('已发布关系类型');
        }}/>}
      </div>}
      {mode==='record'&&<div className="form">{authoringLayerSelector()}<label className="field">记录类型<select value={typeId} onChange={e=>{setTypeId(e.target.value);setValues({})}}><option value="">默认空类型</option>{typeOptions.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>{chosenType?chosenType.fields.map(f=><FieldInput key={f.id} field={f} references={referencesFor(f)} value={values[f.id]??''} onChange={v=>setValues(old=>({...old,[f.id]:v}))}/>):<label className="field">名称<input value={values.name??''} onChange={event=>setValues(old=>({...old,name:event.target.value}))} placeholder="未命名节点"/></label>}<button className="primary" onClick={()=>void createRecord()}>创建新记录</button><button onClick={editSelected} disabled={!selectedRecord}>载入当前节点</button><button onClick={modifySelectedRecord} disabled={!selectedRecord||selectedRecord.typeId!==typeId}>更新当前记录</button>
        {ws&&selectedRecord&&!semanticConfig&&<RecordPositionPanel key={JSON.stringify([viewScopeId,selectedRecord.id])}
          recordId={selectedRecord.id} name={selectedName} position={ws.view.positions[selectedRecord.id]}
          canUndo={ws.viewEditor.canUndo} canRedo={ws.viewEditor.canRedo} onEdit={persistViewChange}/>}
        {ws&&<InstanceImportPanel editor={ws.editor} onCapture={async editor=>{
          const current=latestWorkspace.current,key=cacheKeyRef.current;
          if(!current||current.editor!==editor||writingWorkspace.current||projectReadOnly)throw Error('工作区已变化，请重新预览实例导入');
          const baseline=await materializeWorkspace(current);
          if(latestWorkspace.current!==current||cacheKeyRef.current!==key||!cacheBaselines.current.has(key)||
            !await workspaceCacheMatches(key,cacheBaselines.current.get(key))||
            latestWorkspace.current!==current||!sameValue(await materializeWorkspace(current),baseline)||
            latestWorkspace.current!==current||cacheKeyRef.current!==key)
            throw Error('工作区已变化，请重新预览实例导入');
          return {key,workspace:baseline};
        }} onImport={async (editor,plan,content,baseline)=>{
          const current=latestWorkspace.current;
          if(!current||current.editor!==editor||writingWorkspace.current||projectReadOnly||cacheKeyRef.current!==baseline.key||
            !sameValue(await materializeWorkspace(current),baseline.workspace)||
            !await workspaceCacheMatches(baseline.key,cacheBaselines.current.get(baseline.key))||
            latestWorkspace.current!==current||cacheKeyRef.current!==baseline.key||
            !sameValue(await materializeWorkspace(current),baseline.workspace)||latestWorkspace.current!==current||cacheKeyRef.current!==baseline.key)
            throw Error('工作区已变化，请重新预览实例导入');
          const operations=verifyInstanceImportPlan(editor,plan,content);
          try{
            if(usesUnifiedHistory(current))await commitUnifiedHistory(current,{kind:'edit',operations});
            else{executeGraphBatch(current.editor,operations);setRevision(value=>value+1);}
          }catch(error){
            if(error instanceof Error&&/stale|baseline|缓存|其他标签页|changed/i.test(error.message))throw Error('工作区已变化，请重新预览实例导入');
            throw error;
          }
          clearEditorDraft();setNotice('实例已导入，可撤销本次导入');
        }}/>}
      </div>}
      {mode==='relation'&&<div className="form">
        {!editingRelation&&!shared&&authoringLayerSelector()}
        <fieldset className="relation-draft-fields" disabled={savingRelation}>
          <ReferenceSelect label="现有关系" value={editingRelation?.id??''} placeholder={shared?'选择关系':'新建关系'} onChange={showRelation}
            options={relationReferences}/>
        </fieldset>
        {(!shared||editingRelation)&&<>
        {editingRelation&&!shared&&<p className="help">修改关系内容会同步到引用此关系的显示。</p>}
        <fieldset className="relation-draft-fields" disabled={savingRelation}>
        <label className="field">关系类型<select value={relationType} disabled={!!editingRelation} onChange={e=>{
          setRelationType(e.target.value);
          setActiveRelationRole(null);
          setRelRoles({});
          setRelationValues({});
        }}><option value="">待分类关系</option>{relationTypeOptions.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        {Object.entries(relationDraftType?.roles??{}).map(([role,rule])=>{
          const participants=relRoles[role]??[];
          const title=roleLabel(role,rule.label);
          const limit=rule.min===rule.max?String(rule.min):rule.max===undefined?`至少 ${rule.min}`:`${rule.min}–${rule.max}`;
          return <section className="relation-role" key={role} aria-label={`${title}参与者`}>
          <h3>{title} <small>{limit} 个记录</small></h3>
          {participants.length>0&&<ul className="relation-role-participants">{participants.map((id,index)=>{
            const name=referenceRecordNames.get(id)??'找不到原记录';
            const displays=authoredConfig?.nodeDisplays.filter(node=>node.layerId===authoringLayer?.id&&node.entityId===id)??[];
            const displayChoiceKey=JSON.stringify([role,index]);
            return <li key={JSON.stringify([id,index])}><span>{name}</span>
              {!editingRelation&&displays.length>1&&<label className="field">连接到哪一处显示<select aria-label={`${title}「${name}」的显示位置`}
                value={relationDisplayChoices[displayChoiceKey]??''} onChange={event=>setRelationDisplayChoices(old=>({...old,[displayChoiceKey]:event.target.value}))}>
                <option value="">请选择</option>{displays.map((display,position)=><option key={display.id} value={display.id}>第 {position+1} 处{display.position?`（${display.position.x}, ${display.position.y}）`:''}</option>)}
              </select></label>}
              <button type="button" className="zoom-chip" aria-label={`移除${title}「${name}」`} onClick={()=>{
                setRelRoles(old=>({...old,[role]:participants.filter((_,position)=>position!==index)}));
                setSharedReview(undefined);
              }}>移除</button>
            </li>;
          })}</ul>}
          <ReferenceSelect label={`选择${title}记录`} value="" placeholder="选择已有记录"
            options={fieldReferences['record-reference'].filter(record=>!participants.includes(record.id)&&
              (!rule.allowedTypes?.length||rule.allowedTypes.includes(snapshot?.records.get(record.id)?.typeId??'')))}
            onChange={id=>{if(id)addRelationParticipant(role,id);}}/>
          <button type="button" className="zoom-chip" aria-label={`在画布选择：${title}`} aria-pressed={activeRelationRole===role}
            onClick={()=>setActiveRelationRole(current=>current===role?null:role)}>在画布选择</button>
          {activeRelationRole===role&&<p className="help relation-pick-hint">在画布上点选记录，再按 Esc 退出。</p>}
          </section>;
        })}
        {chosenRelation?.fields?.map(f=><FieldInput key={f.id} field={f} references={referencesFor(f)} value={relationValues[f.id]??''} onChange={v=>{
          setRelationValues(old=>({...old,[f.id]:v}));setSharedReview(undefined);
        }}/>)}
        </fieldset>
        {!sharedReview&&<footer className="relation-save-footer"><button className="primary" disabled={savingRelation}
          onClick={shared?()=>void commitSharedRelation(false):()=>void createRelation()}>{editingRelation?'保存关系':'建立关系'}</button></footer>}
        {sharedReview&&<SharedRelationReview revision={sharedReview.revision} plan={sharedReview.plan} choices={sharedChoices} saving={savingRelation}
          type={chosenRelation}
          recordName={id=>referenceRecordNames.get(id)||getName(sharedReview.external.editor.snapshot.records.get(id),sharedReview.external.presentation)||'找不到原记录'}
          sourceName={id=>referenceSourceNames.get(id)||referenceText(sharedReview.external.editor.snapshot.sources.get(id)?.title)||'找不到原来源'}
          onChoose={(difference,use)=>setSharedChoices(previous=>[
            ...previous.filter(item=>item.group!==difference.group||item.key!==difference.key),
            {group:difference.group,key:difference.key,use,seenLatest:difference.latest,seenDraft:difference.draft},
          ])} onApply={()=>void commitSharedRelation(true)}/>}
        </>}
      </div>}
      {mode==='source'&&<div className="form"><label className="field">来源标题<input value={sourceTitle} onChange={e=>setSourceTitle(e.target.value)}/></label><label className="field">链接或档案定位<input value={sourceUri} onChange={e=>setSourceUri(e.target.value)}/></label>{editingSource&&<details><summary>引用此来源的专题主张</summary><ul>{(ws?.contexts??[]).flatMap(document=>document.claims
        .filter(claim=>claim.evidence.sourceIds.includes(editingSource.id))
        .map(claim=><li key={claim.id}>{document.context.label} · {claim.statement}</li>))}</ul></details>}
        <button className="primary" onClick={saveSource}>保存来源</button>
        {editingSource&&<button onClick={()=>loadSource('')}>取消来源编辑</button>}
        <details><summary>批量导入来源</summary><label className="field">来源 JSONL<textarea ref={sourceImport} rows={5} placeholder="每行一条来源，填写 id、title 和 url、uri 或 archive_id"/></label><button onClick={importSources}>导入来源</button></details>
        <h2>来源目录</h2>
        {!ws?.exchangeState&&!!snapshot?.sources.size&&<details>
          <summary>启用来源正文与引文核对</summary>
          <p className="help">在独立工作区中添加正文版本。原工作区仍可继续使用。</p>
          <button type="button" className="zoom-chip" disabled={savingCitation} onClick={()=>requestNavigation('versioned-copy')}>创建支持来源版本的副本</button>
        </details>}
        {[...snapshot?.sources.values()??[]].map(source=><details key={source.id}>
          <summary>{referenceSourceNames.get(source.id)}</summary>
          <button onClick={()=>loadSource(source.id)}>编辑此来源</button>
          <dl>{Object.entries(source).filter(([key,value])=>key!=='title'&&key!=='id'&&typeof value==='string'&&value).map(([key,value])=><div key={key}>
            <dt>{({url:'链接',uri:'链接或档案定位',archive_id:'档案号',date:'日期',evidence_level:'证据层级',reviewStatus:'审核状态',note:'说明'} as Record<string,string>)[key]??key}</dt>
            <dd>{(key==='url'||key==='uri')&&/^https?:\/\//i.test(String(value))?<a href={String(value)} target="_blank" rel="noreferrer">{String(value)}</a>:String(value)}</dd>
          </div>)}</dl>
          {workspaceCitations?.evidence&&<SourceVersionEditor sourceId={source.id} saving={savingCitation}
            versions={[...workspaceCitations.evidence.sourceVersions.values()].filter(version=>version.sourceId===source.id)}
            onSave={version=>commitCitation({type:'source.version.upsert',value:version})}/>}
          <details><summary>技术信息</summary><dl><div><dt>来源 ID</dt><dd>{source.id}</dd></div></dl></details>
        </details>)}
      </div>}
    </aside>}
    {notice&&<div className="toast" role="status" onClick={()=>setNotice('')}>{notice}</div>}
  </div>;
}
export {App};
export default App;
