import {SourceLink} from './SourceLink';
import {SourceSearch} from './SourceSearch';
import {createEditActivity} from './edit-activity';
import {useSessionRevision} from './useSessionRevision';
import {EditButton,GuardedButton} from './EditButton';
import {createPanelReader,displayLabels,type EditorPanelData} from './editor-panel-data';
import {recoveryFieldValues} from './recovery-field-values';
import {evidenceStatusLabel} from './evidence-status';
import {useCallback,useEffect,useLayoutEffect,useMemo,useReducer,useRef,useState} from 'react';
import type {ChangeEvent,KeyboardEvent as ReactKeyboardEvent,ReactNode} from 'react';
import {SemanticProjector,type SemanticConfig} from '../../../packages/projection-engine/src/semantic.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay,FieldDefinition,RelationEntity,RelationSemantic,RecordEntity,SourceEntity,TypeDefinition,RelationTypeDefinition,GraphProjection,GraphSnapshot,ProjectedAuthoredBranch,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {emptyFieldSources,readFieldSources} from '../../../packages/core-model/src/field-sources.js';
import {StructuralDependencyError,type CitationPreservingCopyPlan,type CitationPreservingCopyRequest,type SelectedLayerCopyPreview,type GraphDeletion,type NodeDeletionPreview,type ParticipantEditPlan,type HistoryAction} from '../../../packages/workspace-commands/src/index.js';
import {sameValue} from '../../../packages/workspace-commands/src/value-equality.js';
import type {RelationDeletionPreview} from '../../../packages/workspace-commands/src/relation-deletion.js';
import type {NodeDeletionBatchPreview} from '../../../packages/workspace-commands/src/index.js';
import type {NodeDisplayDeletionPreview} from '../../../packages/workspace-commands/src/node-display-deletion.js';
import {type CanvasNodeTarget} from '../../../packages/workspace-commands/src/canvas-node-create.js';
import {readExchange,showWorkspaceStart,materializeWorkspace,selectWorkspaceView,contextSaveProposal,workspaceRecord,workspaceRelation,workspaceSource,workspaceHas,type Workspace,type WorkspaceViewEdit} from './workspace';
import {readingViews,otherLocations,readingLayerLabel} from './reading-views';
import {ViewManager} from './ViewManager';
import {viewTitle,type ViewCollectionOperation} from '../../../packages/workspace-commands/src/view-collection.js';
import {ReadingHistoryEntry} from './ReadingHistoryEntry';
import {ReadingLocations} from './ReadingLocations';
import {ReadingStep,ReadingAngles,ReadingReturn,ReadingRange} from './ReadingToolbar';
import {WorkspaceStart} from './WorkspaceStart';
import type {ProjectPickerHandle} from './project-file-adapter';
import {legacyPresentation,resolveRecordLabel,type PresentationConfig} from './presentation';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import {edgePaintOf,prepareAuthoredStyles} from '../../../packages/presentation-engine/src/index.js';
import {createDragQueue} from './spatial/drag-queue.js';
import {SpatialWorkspace} from './spatial/SpatialWorkspace';
import {downloadCanvasPng} from './spatial/canvas-png';
import {visibleFocusLayer} from './spatial/focus-layer';
import {buildSpatialAdapter} from './spatial/spatial-adapter';
import {ResearchContextPanel} from './ResearchContextPanel';
import {InstanceImportPanel} from './InstanceImportPanel';
import {PublishedTypes} from './PublishedTypes';
import {SchemaImportPanel} from './SchemaImportPanel';
import {RelationSchemaPanel} from './RelationSchemaPanel';
import {completeFields,FieldDefinitionEditor,type EditableField} from './FieldDefinitionEditor';
import {disambiguateOptions,ReferenceSelect,type ReferenceOption} from './ReferenceSelect';
import {RelationRolePicker,roleAction} from './RelationRolePicker';
import {formBindings,referenceBindingsFor} from './relation-form-bindings';
import {FieldLiterature} from './FieldLiterature';
import {referenceDisplay,relationDisplayBindings} from '../../../packages/view-engine/src/relation-display-bindings.js';
import {directPair,samePair,isBlankCanvasLink,participantNames} from './relation-semantic-form';
import {SemanticEditor,RelationChoiceDialog,type SemanticDraft} from './SemanticEditor';
import {DisplaySemantics} from './DisplaySemantics';
import {changedAppearances,relationAtDisplay,scopeEdit,type SemanticLocation,type VisibilityChoice} from './semantic-visibility';
import {SemanticDetails,collectRelationEvidence} from './RelationDetails';
import {ReadingConnection} from './ReadingConnection';
import {ComparisonBodies,ReadingObservations} from './ReadingObservations';
import {openingReadingLayer} from './reading-entry';
import {captureComparison,restoreComparison,type ComparisonPlace} from './comparison-place';
import {useReadingInspection} from './useReadingInspection';
import {RecordReading,RecordSources,recordLinks,recordHasReadableContent} from './RecordReading';
import {ReadingDestinations} from './ReadingDestinations';
import {InspectPanel,type InspectSelection} from './InspectPanel';
import {CitationEvidence} from './CitationEvidence';
import type {CitationActions} from './CitationComposer';
import {readWorkspaceCitations,type CitationEdit} from './citation-workspace';
import {EditorShelf,WindowMenu,useWorkspacePanel,useEditorLayout} from './WorkspacePanels';
import {useWritingWindows,type WritingWindow} from './useWritingWindows';
import {readWorkLocation,rememberWorkLocation,rememberWorkCamera,maxReadingVisits,type ReadingResume} from './work-location';
import {watchEditResumeFocus} from './edit-resume-focus';
import {readPinnedWindows,writePinnedWindows} from './pinned-window-storage';
import {WritingDialog} from './WritingDialog';
import type {SourcePage,WritingSession,WritingEdit} from './topic-writing';
import type {CitationLocator,SourceVersionEntity} from '../../../packages/citation-engine/src/index.js';
import {StartFromSource} from './SourceComparison';
import {SourceTextInput,type SourceFileState} from './SourceTextInput';
import {SourceVersionEditor} from './SourceVersionEditor';
import {RecordPositionPanel} from './RecordPositionPanel';
import {draftNeedsDecision,type EditorDraftIntent,type EditorDraftOwner} from './editor-draft-coordinator';
import {changedInputPaths,mergeLiveInput,EntityInputChannel,PositionInputChannel,LiveInputCoordinator,LiveInputValidationError,type LiveInputReceipt} from './live-input-coordinator';
import {applyLiveStyle,desiredLiveStyle,inspectLiveStyle,mergeLiveStyle,type LiveStyleAnchor,type LiveStyleOperation} from '../../../packages/workspace-commands/src/live-style-intent.js';
import {prepareViewInput,recoverViewInput} from './live-view-input';
import {inspectLiveContextPin,type LiveContextPin} from './live-context-pin';
import {LocalCheckpointMenu} from './LocalCheckpointMenu';
import {ProjectExitDialog,type ProjectDestination} from './ProjectExitDialog';
import {ProjectFileControls} from './ProjectFileControls';
import {projectTransferLabel} from './project-copy-state';
import {ProjectService,ProjectEditOutcomeError,type ProjectServiceHost,type ProjectPositionOffsetPreview,type FieldIntent,type ProjectCopyPreview,type ProjectDisplayDeletionPreview,type ProjectRecordsDeletionPreview,type ProjectRecordDeletionPreview,type ProjectRelationDeletionPreview,type ProjectParticipantPreview,type ProjectContextPreview,type ProjectInitialLayer} from './project-service';
import {ProjectClient,type RemoteProjectSnapshot} from './project-client';
import {ContextRestoreConflict,isContextRestoreConflict} from './context-restore-conflict';
import {VisibleRelationFinder,matchingRelations,type VisibleRelationChoice} from './VisibleRelationFinder';
import {useAuthoredCanvas,useVersionedAuthoredCanvas} from './useAuthoredCanvas';
import {resolveSelectedDisplay} from './canvas-selection-resolver';
import {SPACE_ZOOM_THRESHOLD} from './spatial/interaction/space-zoom';
import {advanceLayerReading,focusReadingBand,layerReadingBand,canUseLayerNavigation,type LayerWorkspaceMode} from './layer-input-mode';
import {moveRelationEvidence} from './move-evidence-preview';
import {AuthoredLayerEditor,authoredNodeDisplayName,type LayerEditorAction} from './AuthoredLayerEditor';
import {reviewAutomaticLayer} from './automatic-layer-review';
import {AuthoringLayerList,type AuthoringLayerContent} from './AuthoringLayerList';
import {layerAfterTemporaryExit,layerHistoryNotice,temporaryLayerIds} from './AuthoringLayerListState';
import {liveDisplaySelection,planEditDisplayFocus,projectedLayerSelection,resolveEditSelection,recordAppearances,selectedLayers} from './edit-display-focus';
import {planAuthoringLayerFocus,type AuthoringLayerFocusPlan} from './authoring-layer-focus';
import {CanvasCreationSession,CanvasCreationHandoff,type HandoffHandle,type CanvasCreationHandle,type CanvasCreateDraft} from './CanvasCreationSession';
import {LayerCopyPanel} from './LayerCopyPanel';
import {RecordFusionPanel} from './RecordFusionPanel';
import {fusionRecordTypes,fusionRole} from './fusion-comparison';
import {similarRecordNames} from './record-similarity';
import {decodeWorkspaceV3} from '../../../packages/package-io/src/index.js';
import {readRecordSeparation} from '../../../packages/workspace-commands/src/record-separation.js';
import {CutPastePanel} from './CutPastePanel';
import {AuthoredEdgeStylePanel} from './AuthoredEdgeStylePanel';
import {AuthoredNodeStylePanel} from './AuthoredNodeStylePanel';
import {indexSearchDisplays,otherReadingTargets,allSearchTitles,groupSearchResults,type ReadingSearchTarget} from './search-displays';
import {SearchRecordGroup,OtherReadingResult} from './SearchRecordGroup';
import {authoredNodeHeading,authoredNodeLabel,buildAuthoredCanvasNodeStyles,resolveAuthoredNodePaint} from './authored-node-styles';
import {searchRecords} from './search-fields';
import type {SchemaStyleImpact} from '../../../packages/workspace-commands/src/schema-style-impact.js';
import {sharedDirectHit,type RelationLineHit} from './network-display';
import {parseContextProjectionConfig,projectContextAtScale,resolveMacroRegion,type ResearchContextDocument} from '../../../packages/context-engine/src/index.js';
import {adjacencyProjection} from '../../../packages/projection-engine/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,authoredLayerLayoutMode,automaticLayerConfirmation,authoredReadingRoutes,readAuthoredDisplay,inspectAuthoredDisplay,inspectAuthoredStyles,updateCanvasSelection,type CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';
import {useReducedMotion} from './spatial/motion-config';
import {nextReadingRoute,scopedReading,overviewReading,canvasReading,layeredReading,hasReadingStack,nodeDisplayRenderId,relationDisplayRenderId,planPreviewReading,readingContextOf,spatialReading,type ReadingScope,type PreviewReadingPlan} from './preview-reading';
import {withReadingTrail} from './preview-trail';
import {isSubmitEnter} from './keyboard-submit';
import type {CanvasBlankCreation,CanvasNodeDrag,CanvasPlacement,DisplayPick,ReadingContext,SpatialHandle,CameraStateSnapshot as SpatialCameraSnapshot} from './spatial/contracts';
import './style.css';
import './workbench.css';
import {useTopicTools} from './TopicTools';
import {collapsedTopicDisplays} from '../../../packages/view-engine/src/topic-hierarchy.js';
import {useWorkbenchShortcuts} from './useWorkbenchShortcuts';
import {EditMenu} from './EditMenu';
import {canvasEditShortcut,type CanvasEdits} from './canvas-edit-shortcuts';
import {DisplayRemovalSummary,RecordTopicImpact,RecordRelationImpact} from './DisplayRemovalSummary';
import {outsideChildren} from './topic-impact';
import {useCanvasDialogFocus} from './useCanvasDialogFocus';
import {CanvasRenameDialog} from './CanvasRenameDialog';
import type {TopicDraftSnapshot} from './topic-draft-queue';
import {WorkbenchMenu,useMenuKeys} from './WorkbenchMenu';
import {ProjectMenus} from './ProjectMenus';
import './workbench-menus.css';
import {useDismissiblePopup} from './use-dismissible-popup';

// Selecting another project resource can replace an unapplied draft even
// when both resources use the same editor. Keep that intent through retries.
type PreviewRelationTarget={relationId:string;renderId:string;layerId:string};
type PreviewEditTarget={node:AuthoredViewNodeDisplay}|PreviewRelationTarget;
type ModeContinuation=(()=>void)|{select:()=>void};
type Mode='explore'|'record'|'relation'|'schema'|'source'|'context'|'position';
function relationFailureMessage(error:unknown,editing:boolean):string{
  if(error instanceof ProjectEditOutcomeError)return error.message;
  const prefix=editing?'关系修改未保存':'关系未建立';
  if(error instanceof StructuralDependencyError){
    console.warn('关系变更的结构依赖诊断',error.diagnostics);
    const target=error.impact==='binding'?'原来的参与者或显示':error.impact==='removal'?'将要移除的显示或分支':'本次修改的参与者或显示';
    return `${prefix}：项目中的附加数据可能仍关联${target}，请先检查相关数据。输入仍然保留。`;
  }
  return `${prefix}：${error instanceof Error?error.message:String(error)}`;
}
function editFailureMessage(error:unknown,fallback:string):string{return error instanceof ProjectEditOutcomeError?error.message:fallback;}
type Point={x:number;y:number};
function workspaceViewScope(key:string,sessionId:string|undefined,workspace:Workspace,viewId=workspace.view.id){
  return JSON.stringify([key,sessionId,workspace.id,viewId]);
}
type SelectOptions={discardPosition?:boolean;afterLive?:boolean;discardLiterature?:boolean;fromSearch?:boolean;pick?:'select'|'center'};
type ReadingDock={search:string;dockTab:'layers'|'search'|'topics'};
type ReadingSession={viewScope:string;layerId?:string;scope:ReadingScope;fromFile:boolean;hierarchy:boolean;details?:boolean};
type VisitFrame={
  viewId:string;reader?:ReadingSession;expanded?:boolean;location?:string;
  viewScope:string;recordId:string;renderId?:string;layerId:string;selection:CanvasSelectionItem[];
  searchPicked:string[];camera:LayerCamera;wholeEditingLayerId?:string;
  revealedLayerId?:string;sourceDisplayId?:string;focus?:{displayId:string;recordId:string};dock?:ReadingDock;focusContextRenderIds?:ReadonlySet<string>;
};
// Only authored travel draws a route. Every change of reading occurrence can be retraced.
type LayerVisit=VisitFrame&(
  {kind:'route';direction:'enter'|'exit';landingDisplayId:string}|{kind:'lookup'|'inspect'}
);
const LAYER_ZOOM_STEP=1.45;
type LayerCamera={mode:'3d';state:SpatialCameraSnapshot};
type ContextVisit={sectionId:string;recordId:string;scope?:string;renderId?:string;selection?:CanvasSelectionItem[];camera?:SpatialCameraSnapshot};
type PendingAuthoringLayerFocus={viewScope:string;layerId:string;plan:AuthoringLayerFocusPlan;cached?:LayerCamera};
type LiveRecordGroup={id:string;session:string;recordId:string;fieldId:string;composing:boolean};
type SearchBatchOption={key:string;typeId:string;field:FieldDefinition;recordIds:string[]};
type SearchBatchGroup={id:string;session:string;viewId:string;query:string;options:SearchBatchOption[];selection:CanvasSelectionItem[];bases?:RecordEntity[];historyId?:string;committed:boolean;composing:boolean;focused:boolean;pending:number;invalid:boolean};
type BatchPositionGroup={id:string;historyId?:string;session:string;viewId:string;axis:'x'|'y';selection:CanvasSelectionItem[];scenePositions:Map<string,Point>;waitedForEdit:boolean;baseView?:ViewDefinition;positions?:Map<string,Point>;expected?:unknown[];signature?:string;committed:boolean;focused:boolean;composing:boolean;pending:number;invalid:boolean;baselineAmount?:number};
const batchDraftKey=(session:string,viewId:string,options:SearchBatchOption[])=>JSON.stringify([session,viewId,options.map(option=>[option.key,[...option.recordIds].sort()]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
type LiveRelationGroup={id:string;session:string;relationId:string;fieldId:string;composing:boolean};
type LiveSourceGroup={id:string;session:string;sourceId:string;field:'title'|'url'|'uri'|'archive_id';composing:boolean};
type ViewEdit={input:LiveInputReceipt<string>;cancel:boolean;onApplied?:()=>void}|{input?:never;viewId:string;operations:unknown[]};
type ViewInputOutcome={session:string;viewId:string;historyId:string;input:LiveInputReceipt<string>};
type LivePositionGroup={session:string;committed:boolean};
type SinglePositionIntent={session:string;viewId:string;recordId:string;displayId?:string;axis:'x'|'y';groupId:string;group:LivePositionGroup;input?:LiveInputReceipt<string>};
type CanvasLinkPending={session:string;viewId:string;generation:number;sourceDisplayId:string;targetDisplayId:string;sourceRecordId:string;targetRecordId:string;layerId:string;baseline:unknown};
type LayerEditorIntent={focusName?:boolean;recordId?:string;focusReference?:'record'|'relation'};
type RelationChoiceState={workspace:Workspace;baseline:unknown;key:string;layerId:string;activeLayerId?:string;draftRevision:number;generation:number;candidates:RelationEntity[];
  canvas?:{sourceDisplayId:string;targetDisplayId:string};form?:{draft:RelationEntity;defaultType:boolean};
  selected:string;bindings:Record<string,string>;error?:string;outcome?:'committed'|'unknown'};
type ParticipantReviewState={workspace:Workspace;key:string;draftRevision:number;draft:RelationEntity;plan:ProjectParticipantPreview;choices:Record<string,string>;saving?:boolean;error?:string};
type TemporaryReveal={
  recordId:string;layerId?:string;selected:string;selectedRelationId:string;selectedRelationRenderId?:string;relationPanelSide:'left'|'right';
  contextId:string;contextView?:{contextId:string;viewId:string};unitScope?:{contextId:string;sectionId:string};
  unitTrail:ContextVisit[];entryAnchor:string;
  zoom:number;
  camera:{mode:'3d';state:SpatialCameraSnapshot};
};
function getName(record:RecordEntity|undefined,presentation:PresentationConfig=legacyPresentation){
  if(!record)return '';
  const name=resolveRecordLabel(record,presentation);
  return name===record.id?referenceText(record.fields.title)||'未命名记录':name;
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
  const location=pageLabel&&pageLabel!==pageId?pageLabel:pageNumber?`第 ${pageNumber} 页`:page?`定位：${page}`:pageId?`页 ${pageId}`:'未提供定位';
  const excerpt=referenceText(locator.excerpt,100);
  return [version?(versionLabel&&versionLabel!==locator.versionId?versionLabel:`第 ${index+1} 版`):locator.versionId?`版本 ${locator.versionId}`:'',location,excerpt?`摘录「${excerpt}」`:''].filter(Boolean).join(' · ');
}
function deletionCitationSummary(value:unknown,versions:unknown,names:ReadonlyMap<string,string>){
  if(!value||typeof value!=='object'||Array.isArray(value))return '引文信息不可用';
  const citation=value as Record<string,unknown>;
  const locations=[{label:'当前定位',value:citation.locator},...(citation.originalLocator?[{label:'原始定位',value:citation.originalLocator}]:[]),
    ...(Array.isArray(citation.history)?citation.history.map((item,index)=>({label:`历史定位 ${index+1}`,value:item})):[])];
  return locations.map(item=>{const loc=item.value&&typeof item.value==='object'&&!Array.isArray(item.value)?item.value as Record<string,unknown>:{};
    const id=typeof loc.sourceId==='string'?loc.sourceId:'';
    return `${item.label}：${id?(names.get(id)??`找不到来源：${id}`):'未标明来源'} · ${deletionCitationLocation(item.value,versions)}`;
  }).join('；');
}
const defaultRecordTypeFields=():EditableField[]=>[{key:0,id:'name',label:'名称',dataType:'string',required:true}];
function parseFieldValue(field:FieldDefinition,raw:string):unknown{
  if(raw.trim()==='')return field.required?'':undefined;
  switch(field.dataType){
    case 'number':{const n=Number(raw);if(!Number.isFinite(n))throw Error(`${field.id} 必须为数字`);return n;}
    case 'boolean':return raw==='true';
    case 'source-reference-list':case 'array':case 'object':case 'quantity':case 'date-range':return JSON.parse(raw);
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
    const raw=Object.hasOwn(draft,field.id)?draft[field.id]:undefined;
    if(raw===undefined||raw===fieldText(Object.hasOwn(original,field.id)?original[field.id]:undefined))continue;
    const value=parseFieldValue(field,raw);
    if(value===undefined)delete fields[field.id];
    else fields[field.id]=value;
  }
  return fields;
}
function FieldInput({field,value,onChange,references,idPrefix,onFocus,onBlur,onCompositionStart,onCompositionEnd,live,mixed,batch}:{field:FieldDefinition;value:string;onChange:(value:string)=>void;live?:boolean;mixed?:boolean;batch?:boolean;
  idPrefix?:string;references?:readonly ReferenceOption[];onFocus?:()=>void;onBlur?:()=>void;onCompositionStart?:()=>void;onCompositionEnd?:(value:string)=>void}){
  const id=`${idPrefix??""}field-${field.id}`;
  const composing=useRef(false);
  if(field.dataType==='source-reference-list'){
    let selected:unknown;
    try{selected=value.trim()?JSON.parse(value):[];}catch{selected=undefined;}
    if(!Array.isArray(selected)||selected.some(item=>typeof item!=='string'||!item.trim()))
      return <div className="field"><span>{field.label??field.id}</span><p role="alert">来源列表格式无效，请先清空后重新选择。</p>
        <button type="button" onClick={()=>onChange('[]')}>清空无效列表</button></div>;
    const ids=selected as string[],options=references??[];
    return <fieldset className="field"><legend>{field.label??field.id}{field.required?' *':''}</legend>
      <ol>{ids.map((sourceId,index)=><li key={`${index}:${sourceId}`}>
        {options.find(option=>option.id===sourceId)?.label??`找不到来源：${sourceId}`}{' '}
        <button type="button" aria-label={`移除${field.label??field.id}第 ${index+1} 个来源`} onClick={()=>onChange(JSON.stringify(ids.filter((_,i)=>i!==index)))}>移除</button>
      </li>)}</ol>
      <ReferenceSelect id={id} label={`添加${field.label??field.id}`} value="" options={options} placeholder="选择来源" onChange={sourceId=>{if(sourceId)onChange(JSON.stringify([...ids,sourceId]));}}/>
    </fieldset>;
  }
  if(references)return <ReferenceSelect id={id} label={`${field.label??field.id}${field.required?' *':''}`} value={value} options={references} placeholder={mixed?'多个值':'未选择'} onChange={onChange}/>;
  return <label className="field" htmlFor={id}><span>{field.label??field.id}{field.required?' *':''}</span>
    {field.dataType==='boolean'?<select id={id} value={value} onChange={e=>onChange(e.target.value)}><option value="">{mixed?'多个值':'未设置'}</option><option value="true">是</option><option value="false">否</option></select>
    :field.validation?.choices?<select id={id} value={value} onChange={e=>onChange(e.target.value)}><option value="">{mixed?'多个值':'未设置'}</option>{field.validation.choices.map(c=><option key={String(c)} value={String(c)}>{String(c)}</option>)}</select>
    :field.dataType==='text'?<textarea id={id} value={value} rows={3} placeholder={mixed?'多个值':undefined} onFocus={onFocus} onBlur={onBlur} onCompositionStart={()=>{composing.current=true;onCompositionStart?.();}} onCompositionEnd={e=>{composing.current=false;onCompositionEnd?.(e.currentTarget.value);}} onKeyDown={e=>{if(live&&isSubmitEnter(e,composing.current,true)){e.preventDefault();e.stopPropagation();}}} onChange={e=>onChange(e.target.value)}/>
    :<input id={id} type={field.dataType==='number'&&!batch?'number':'text'} inputMode={field.dataType==='number'&&batch?'decimal':undefined} value={value} onFocus={onFocus} onBlur={onBlur} onCompositionStart={onCompositionStart} onCompositionEnd={e=>onCompositionEnd?.(e.currentTarget.value)} onChange={e=>onChange(e.target.value)} placeholder={mixed?'多个值':['array','object','quantity','date-range'].includes(field.dataType)?'JSON 格式':''}/>}
  </label>;
}
function ReadingHistory({count,children}:{count:number;children:()=>ReactNode}){
  const [open,setOpen]=useState(false);
  const anchor=useRef<HTMLElement>(null);
  const menu=useDismissiblePopup<HTMLDetailsElement>(open,()=>setOpen(false),anchor,'menu');
  return <details ref={menu} open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary ref={anchor}>来路 {count}</summary>
    <div>{open&&children()}</div>
  </details>;
}
function App(){
  const [manualLayoutPrompt,setManualLayoutPrompt]=useState<{layers:string[];auto:boolean;movement?:{count:number;children:number}}>();
  const manualLayoutPromptRef=useRef<{resolve:(confirmed:boolean)=>void}|undefined>(undefined);
  function confirmPositionChange(plan:ProjectPositionOffsetPreview,current:Workspace){
    if(!plan.requiresConfirmation.length)return Promise.resolve(true);
    const config=readAuthoredDisplay(current.view);
    const moving=new Set(plan.intent.items.map(item=>item.node.id));
    const children=config?outsideChildren(config,moving).length:0;
    return confirmManualLayout(plan.requiresConfirmation,false,undefined,{count:moving.size,children});
  }
  function confirmManualLayout(layers:{id:string;name:string}[],auto=false,signal?:AbortSignal,
    movement?:{count:number;children:number}):Promise<boolean>{
    if(!layers.length)return Promise.resolve(true);
    if(manualLayoutPromptRef.current)return Promise.reject(Error('请先处理当前图层排布确认'));
    return new Promise(resolve=>{
      signal?.addEventListener('abort',()=>{
        if(manualLayoutPromptRef.current?.resolve===resolve)finishManualLayoutPrompt(false);
      },{once:true});
      manualLayoutPromptRef.current={resolve};setManualLayoutPrompt({layers:layers.map(layer=>layer.name),auto,movement});
    });
  }
  function finishManualLayoutPrompt(confirmed:boolean){const pending=manualLayoutPromptRef.current;manualLayoutPromptRef.current=undefined;setManualLayoutPrompt(undefined);pending?.resolve(confirmed);}
  useEffect(()=>()=>{manualLayoutPromptRef.current?.resolve(false);manualLayoutPromptRef.current=undefined;},[]);
  const checkpointTarget=useRef((()=>{const query=new URLSearchParams(location.search),sessionId=query.get('project-session');
    return sessionId&&query.has('checkpoint')?{sessionId,id:query.get('checkpoint')??''}:undefined;})());
  const [topicHost,setTopicHost]=useState<HTMLDivElement|null>(null);
  const [semanticEditHost,setSemanticEditHost]=useState<HTMLSpanElement|null>(null);
  const [checkpointHost,setCheckpointHost]=useState<HTMLSpanElement|null>(null);
  const [saveHost,setSaveHost]=useState<HTMLSpanElement|null>(null);
  const layout=useEditorLayout();
  const {place:hierarchyPlace,move:setHierarchyPlace}=layout.hierarchy;
  const {place:inspectorPlace,move:setInspectorPlace}=layout.inspector;
  const editorHierarchy=hierarchyPlace!=='hidden';
  const [relationsOnly,setRelationsOnly]=useState(false);
  const [dockTab,setDockTab]=useState<ReadingDock['dockTab']>('layers');
  const liveInputs=useRef(new LiveInputCoordinator());
  const [liveInputRevision,setLiveInputRevision]=useState(0);
  const [projectNameDraft,setProjectNameDraft]=useState<string>();
  const [projectNameBusy,setProjectNameBusy]=useState(false),projectNameComposing=useRef(false);
  const [startPage,setStartPage]=useState(()=>showWorkspaceStart());
  const resumeFocusGuard=useRef<ReturnType<typeof watchEditResumeFocus>|undefined>(undefined);
  const pendingResumeFocus=useRef<{scope:string;session:string;viewId:string;recordId:string;displayId:string;layerId:string;renderId:string}|undefined>(undefined);
  useLayoutEffect(()=>{
    if(startPage||!new URL(window.location.href).searchParams.has('project-session'))return;
    const guard=watchEditResumeFocus();resumeFocusGuard.current=guard;
    return ()=>{guard.dispose();if(resumeFocusGuard.current===guard)resumeFocusGuard.current=undefined;};
  },[]);
  const shortcuts=useWorkbenchShortcuts(!startPage);
  const composingInput=useRef(false);
  const [inspectOpen,setInspectOpen]=useState(false);
  const [workspace,setWorkspace]=useState<Workspace|null>(null),[selected,setSelected]=useState(''),[zoom,setZoom]=useState(.62),[mode,setMode]=useState<Mode>('explore');
  const selectedRecordRef=useRef(selected);selectedRecordRef.current=selected;
  const [canvasSelection,setCanvasSelection]=useState<CanvasSelectionItem[]>([]);
  const [fusionSelection,setFusionSelection]=useState<{session:string;viewId:string;revision:number;items:CanvasSelectionItem[];view:ViewDefinition;nodes:[AuthoredViewNodeDisplay,AuthoredViewNodeDisplay];records:[RecordEntity,RecordEntity];snapshot:GraphSnapshot;types:TypeDefinition[];relationTypes:RelationTypeDefinition[];labelField:string;recordNames:Map<string,string>;sourceNames:Map<string,string>;relationNames:Map<string,string>;roleNames:Map<string,string>;viewNames:Map<string,string>;appearances:Map<string,{shape?:string;fill?:string;stroke?:string}>;separated:boolean;references:typeof fieldReferences}>();
  const [fusionDraftDirty,setFusionDraftDirty]=useState(false);
  const [searchPicked,setSearchPicked]=useState<string[]>([]);
  const [batchFieldKeys,setBatchFieldKeys]=useState<string[]>([]),[batchFieldRaw,setBatchFieldRaw]=useState('');
  const [activeBatch,setActiveBatch]=useState<SearchBatchGroup>();
  const activeBatchRef=useRef(activeBatch);activeBatchRef.current=activeBatch;
  const searchBatchGroup=useRef<SearchBatchGroup|undefined>(undefined);
  const invalidSearchBatchValues=useRef(new EntityInputChannel(liveInputs.current,'batch-field'));
  const [cutMark,setCutMark]=useState<{session:string;revision:number;viewId:string;initialLayerId:string;nodes:{id:string;name:string;layerName:string;x:number;y:number}[]}>();
  const [cutPanelOpen,setCutPanelOpen]=useState(false);
  const cutPreviewView=useRef<string|undefined>(undefined);
  const cutPreviewSelection=useRef<CanvasSelectionItem[]|undefined>(undefined);
  const canvasSelectionRef=useRef<CanvasSelectionItem[]>([]);
  // An explicit pick belongs to one selection and one edit revision. Creation,
  // rename, undo and session restoration can all leave a keyboard selection.
  const [linkPick,setLinkPick]=useState<{selection:CanvasSelectionItem[];revision:number;scope:string}>();
  const canvasSelectionScope=useRef<string|undefined>(undefined);
  const [canvasLinkMode,setCanvasLinkMode]=useState(false);
  const [canvasLinkStart,setCanvasLinkStart]=useState<{session:string;viewId:string;recordId:string;nodeDisplayId:string;name:string}>();
  const canvasLinkStartRef=useRef(canvasLinkStart);canvasLinkStartRef.current=canvasLinkStart;
  const [canvasLinkRetry,setCanvasLinkRetry]=useState<{session:string;viewId:string;sourceDisplayId:string;targetDisplayId:string;sourceRecordId:string;targetRecordId:string;error:string}>();
  const [canvasLinkReveal,setCanvasLinkReveal]=useState<{viewScope:string;layerId:string;nodeDisplayId:string}>();
  const [canvasTypeChoice,setCanvasTypeChoice]=useState<{pending:CanvasLinkPending;selection:{kind:'type';id:string}|{kind:'new'}|null;error?:string;outcome?:'committed'|'unknown'}>();
  const [canvasTypeBusy,setCanvasTypeBusy]=useState(false),canvasTypeBusyRef=useRef(false);
  const canvasTypeLocked=canvasTypeBusy||!!canvasTypeChoice;
  const canvasTypeRun=useRef<symbol|undefined>(undefined);
  const [canvasCommitPending,setCanvasCommitPending]=useState(false);
  const [canvasTargetChecking,setCanvasTargetChecking]=useState(false);
  const canvasTargetRun=useRef<symbol|undefined>(undefined);
  const [canvasLinkCompletion,setCanvasLinkCompletion]=useState<CanvasLinkPending>();
  const [canvasMoveMode,setCanvasMoveMode]=useState(false);
  const [canvasCreateMode,setCanvasCreateMode]=useState(false);
  const [canvasCreateDraft,setCanvasCreateDraftValue]=useState<CanvasCreateDraft>();
  const [canvasCreateConfirmed,setCanvasCreateConfirmed]=useState(false);
  const [layerWorkspaceMode,setLayerWorkspaceMode]=useState<LayerWorkspaceMode>('edit');
  const [dragQueue]=useState(createDragQueue);
  const [copyDisplayIds,setCopyDisplayIds]=useState<string[]>();
  const copyPlanRef=useRef<{key:string;plan:ProjectCopyPreview;selection:CanvasSelectionItem[]}|undefined>(undefined);
  const copyPanelOpen=!!copyDisplayIds;
  const [revision,setRevisionValue]=useState(0),revisionClock=useRef(0);
  const setRevision=(advance:(value:number)=>number)=>{revisionClock.current=advance(revisionClock.current);setRevisionValue(revisionClock.current);};
  const [workspaceCacheKey,setWorkspaceCacheKey]=useState('remote:pending'),cacheKeyRef=useRef('remote:pending');
  const [historyState,setHistoryState]=useState<{key:string;canUndo:boolean;canRedo:boolean}>();
  const [historyOutcome,setHistoryOutcome]=useState<{session:string;message:string;writerId?:string}>();
  const outcomeDraft=useRef<{session:string;viewId:string;kind:'record'|'relation'|'source';id:string;typeId:string;draftRevision:number;wasNew:boolean;fieldIds:string[];groupId?:string;input?:LiveInputReceipt;canvasDraft?:CanvasCreateDraft}|undefined>(undefined);
  const outcomeBatch=useRef<{session:string;viewId:string;query:string;group:SearchBatchGroup;selection:CanvasSelectionItem[];draftRevision:number;targets:{kind:'record';id:string;fields:string[]}[];input?:LiveInputReceipt<string>}|undefined>(undefined);
  const recoveredBatchGroup=useRef<SearchBatchGroup|undefined>(undefined);
  const batchGroups=useRef(new Map<string,SearchBatchGroup>());
  const outcomeContext=useRef<{session:string;viewId:string;id:string;draftRevision:number;groupId:string;group:{session:string;base?:ResearchContextDocument;version?:number;at?:string;committed:boolean};input?:LiveInputReceipt<string>}|undefined>(undefined);
  const resumedContext=useRef<{session:string;id:string;groupId:string;incoming?:string;latest:ResearchContextDocument;paths:string[]}|undefined>(undefined);
  const outcomePosition=useRef<{session:string;viewId:string;group:BatchPositionGroup;draftRevision:number;input?:LiveInputReceipt<string>}|undefined>(undefined);
  const outcomeSinglePosition=useRef<SinglePositionIntent|undefined>(undefined);
  const outcomeView=useRef<ViewInputOutcome&{layerId:string}|undefined>(undefined);
  const outcomeStyle=useRef<ViewInputOutcome|undefined>(undefined);
  const outcomePin=useRef<ViewInputOutcome|undefined>(undefined);
  const outcomeLiterature=useRef<{session:string;recordId:string;fieldId:string;sourceId:string;title:string}|undefined>(undefined);
  const inputResume=useRef<{session:string;workspace:Workspace;original?:LiveInputReceipt;outcome:'committed'|'not-committed'}|undefined>(undefined);
  const [historyError,setHistoryError]=useState('');
  const contextRestorePlans=useRef(new Map<string,ProjectContextPreview>());
  const [externalRevision,setExternalRevision]=useState(false),[serviceUnavailable,setServiceUnavailable]=useState(false);
  const [historyRetry,setHistoryRetry]=useState(0);
  const [projectSessionId,setProjectSessionId]=useState<string>(),[projectReadOnly,setProjectReadOnly]=useState(false);
  const [readonlyCheckpointNotice,setReadonlyCheckpointNotice]=useState<string>();
  const projectWriteContext=useRef({sessionId:projectSessionId,readOnly:projectReadOnly});
  projectWriteContext.current={sessionId:projectSessionId,readOnly:projectReadOnly};
  // The service owns file and draft state. A transfer can change it without
  // changing the workspace. Ordinary edits already render with the new value.
  const [,refreshFileState]=useReducer((epoch:number)=>epoch+1,0);
  const [projectPanelOpen,setProjectPanelOpen]=useState(false),[projectPreparing,setProjectPreparing]=useState(false);
  const projectPanelAnchor=useRef<HTMLButtonElement>(null);
  const projectPanelRef=useDismissiblePopup<HTMLDivElement>(projectPanelOpen,()=>setProjectPanelOpen(false),projectPanelAnchor,'menu');
  const fileKeys=useMenuKeys(projectPanelOpen,setProjectPanelOpen,projectPanelAnchor,projectPanelRef);
  const [editorDraftDirtyBase,setEditorDraftDirty]=useState(false),[editorDraftRevision,setEditorDraftRevision]=useState(0),draftClock=useRef(0);
  const [literatureDrafts,setLiteratureDrafts]=useState<Record<string,string>>({});
  const [confirmedLiterature,setConfirmedLiterature]=useState<Record<string,string>>({});
  const literatureDraftsRef=useRef<Record<string,string>>({}),editorDraftDirtyBaseRef=useRef(false);
  const hasLiteratureDraft=Object.values(literatureDrafts).some(value=>!!value.trim());
  const editorDraftDirty=editorDraftDirtyBase||hasLiteratureDraft;
  const editorDraftDirtyRef=useRef(false);
  function syncEditorDraftDirty(){editorDraftDirtyRef.current=editorDraftDirtyBaseRef.current||Object.values(literatureDraftsRef.current).some(value=>!!value.trim());}
  const creationHandoff=useRef<HandoffHandle>(null);
  const creationSession=useRef<CanvasCreationHandle>(null);
  const canvasCreateDraftRef=useRef<CanvasCreateDraft|undefined>(undefined);
  // A queued style edit publishes a single property, so later style input can
  // coexist with it. File choices and other operations still watch every draft.
  const lastNonStyleDraft=useRef(0);
  function advanceDraftClock(){draftClock.current++;setEditorDraftRevision(draftClock.current);}
  function touchEditorDraft(){advanceDraftClock();lastNonStyleDraft.current=draftClock.current;}
  function markEditorDraft(){touchEditorDraft();editorDraftDirtyBaseRef.current=true;syncEditorDraftDirty();setEditorDraftDirty(true);}
  function clearEditorDraft(){touchEditorDraft();editorDraftDirtyBaseRef.current=false;syncEditorDraftDirty();setEditorDraftDirty(false);if(!historyOutcome)outcomeDraft.current=undefined;}
  function clearLiteratureDrafts(){literatureDraftsRef.current={};syncEditorDraftDirty();setLiteratureDrafts({});touchEditorDraft();}
  function changeLiteratureDraft(key:string,value:string){const next={...literatureDraftsRef.current};if(value)next[key]=value;else delete next[key];literatureDraftsRef.current=next;syncEditorDraftDirty();setLiteratureDrafts(next);touchEditorDraft();}
  function setCanvasCreateDraft(value:CanvasCreateDraft|undefined){
    if(!value){if(outcomeDraft.current?.canvasDraft===canvasCreateDraftRef.current)outcomeDraft.current=undefined;setCanvasCreateConfirmed(false);}
    if(canvasCreateDraftRef.current!==value){canvasCreateDraftRef.current=value;touchEditorDraft();}
    setCanvasCreateDraftValue(value);
  }
  const [pendingNavigation,setPendingNavigation]=useState<ProjectDestination>();
  const [pendingImportFile,setPendingImportFile]=useState<File>();
  const allowNavigation=useRef(false),importChoiceRevision=useRef<number|undefined>(undefined),importChoiceDraft=useRef<number|undefined>(undefined);
  useEffect(()=>{if(!fusionDraftDirty)return;const warn=(event:BeforeUnloadEvent)=>{if(allowNavigation.current)return;event.preventDefault();event.returnValue='';};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[fusionDraftDirty]);
  const editors=useWritingWindows();
  const restoredPinsSession=useRef<string|undefined>(undefined);
  const [savingCitation,setSavingCitation]=useState(false);
  const ws=workspace;
  const historyRestores=useRef(new WeakSet<Workspace>());
  const latestWorkspace=useRef(ws);latestWorkspace.current=ws;
  const setWs=(value:Workspace|null)=>{
    latestWorkspace.current=value;
    setWorkspace(value);setRevision(previous=>previous+1);
  };
  const [layerEditor,setLayerEditor]=useState<LayerEditorIntent>();
  const layerEditorOpen=!!layerEditor;
  const [initialLayerPreview,setInitialLayerPreview]=useState<(ProjectInitialLayer&{scope:string})|undefined>();
  const layerEditorOpenRef=useRef(layerEditorOpen);layerEditorOpenRef.current=layerEditorOpen;
  const [layerActivity]=useState(createEditActivity);
  // A new cut and a branch copy replace each other's clipboard. Keep one
  // owner through the input queue and the service reply, also for Ctrl+X.
  const [branchActivity]=useState(createEditActivity);
  const [stylePanelOpen,setStylePanelOpen]=useState(false);
  const [nodeStyleOpen,setNodeStyleOpen]=useState(false);
  useEffect(()=>{if(mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!fusionSelection)setProjectPanelOpen(false);},[mode,layerEditorOpen,stylePanelOpen,nodeStyleOpen,copyPanelOpen,cutPanelOpen,fusionSelection]);
  const [layerHistoryDraft,setLayerHistoryDraft]=useState(false);
  const [layerOtherHistoryDraft,setLayerOtherHistoryDraft]=useState(false);
  const [layerPositionOtherDraft,setLayerPositionOtherDraft]=useState(false);
  const [layerUntrackedDraft,setLayerUntrackedDraft]=useState(false);
  const [edgeHistoryDraft,setEdgeHistoryDraft]=useState(false);
  const [nodeHistoryDraft,setNodeHistoryDraft]=useState(false);
  const [contextHistoryDraft,setContextHistoryDraft]=useState(false);
  const contextRestoreDraftGuard=useRef(false);
  const restoringContext=useRef<{session:string;target:string}|undefined>(undefined);
  const [restoreWriting,setRestoreWriting]=useState(false);
  const [queuedRestoreChoice,setQueuedRestoreChoice]=useState<{session:string;target:string;kind:'view'|'context'|'mode';id:string;ready:boolean}|undefined>();
  const [contextDraftTarget,setContextDraftTarget]=useState<string>();
  const contextDraftDirtyRef=useRef(false);
  const contextContentDirtyRef=useRef(false);
  const reportContextDraft=useCallback((dirty:boolean,target?:string,contentDirty=dirty)=>{contextDraftDirtyRef.current=dirty;contextContentDirtyRef.current=contentDirty;setContextHistoryDraft(dirty);setContextDraftTarget(target);},[]);
  const [positionHistoryDraft,setPositionHistoryDraft]=useState(false);
  const batchPositionDrafts=useRef(new EntityInputChannel(liveInputs.current,'batch-position'));
  const pinInputs=useRef(new EntityInputChannel(liveInputs.current,'context-pin'));
  const [requestedPin,setRequestedPin]=useState<{contextId:string;recordId:string;axis:'x'|'y';nonce:string}>();
  const [requestedStyle,setRequestedStyle]=useState<{kind:'node';scope:'view'|'layer'|'rule'|'node-display';ruleId?:string;nonce:string}|{kind:'edge';scope:'view'|'layer'|'rule'|'display'|'branch';ruleId?:string;nonce:string}>();
  const [,setBatchPositionDraftRevision]=useState(0);
  const [pendingDraftAction,setPendingDraftAction]=useState<{intent:EditorDraftIntent;action:()=>void}|undefined>();
  const continueDraft=useRef<HTMLButtonElement>(null);
  useEffect(()=>{if(pendingDraftAction)continueDraft.current?.focus();},[pendingDraftAction]);
  function requestDraftAction(owner:EditorDraftOwner|undefined,dirty:boolean,intent:EditorDraftIntent,action:()=>void){
    if(draftNeedsDecision(owner,dirty,intent)){setPendingDraftAction({intent,action});return false;}
    action();return true;
  }
  const draftSession=JSON.stringify([workspaceCacheKey,projectSessionId]);
  const pendingInputs=liveInputs.current.pending(draftSession);
  const recoveredLiveDraft=pendingInputs.length>0;
  // A scheduled input keeps the workspace dirty while the queue processes it.
  // Opening recovery controls on every keystroke would shift the entire editor.
  const pendingBannerItems=pendingInputs.filter(item=>item.target.kind!=='canvas'&&!liveInputs.current.advancing(item,composingInput.current));
  const hasBatchPositionDraft=[...batchPositionDrafts.current.keys()].some(key=>key.startsWith(`[${JSON.stringify(draftSession)},`));
  const recoveryOtherDraftRef=useRef({positionHistoryDraft,contextHistoryDraft,nodeHistoryDraft,edgeHistoryDraft,hasBatchPositionDraft,layerHistoryDraft,layerOtherHistoryDraft,layerPositionOtherDraft,layerUntrackedDraft,canvasCreateDraft});
  recoveryOtherDraftRef.current={positionHistoryDraft,contextHistoryDraft,nodeHistoryDraft,edgeHistoryDraft,hasBatchPositionDraft,layerHistoryDraft,layerOtherHistoryDraft,layerPositionOtherDraft,layerUntrackedDraft,canvasCreateDraft};
  const serviceHost=useRef<Omit<ProjectServiceHost,'workspace'|'revision'>|undefined>(undefined);
  const serviceRef=useRef<ProjectService|undefined>(undefined);
  if(!serviceRef.current)serviceRef.current=new ProjectService(()=>{
    if(!serviceHost.current)throw Error('项目服务尚未准备好');
    // A following operation can start before React paints the previous one.
    // Capture its workspace and UI revision together at service call time.
    return {...serviceHost.current,draftRevision:draftClock.current,workspace:latestWorkspace.current,revision:revisionClock.current};
  });
  const projectService=serviceRef.current;
  useEffect(()=>()=>projectService.dispose(),[projectService]);
  useEffect(()=>{projectService.cutSelection();setCutMark(undefined);setCutPanelOpen(false);},[projectService,draftSession]);
  serviceHost.current={draftRevision:draftClock.current,cacheKey:workspaceCacheKey,
    sessionId:projectSessionId,pendingDraft:editors.dirty||editorDraftDirty||recoveredLiveDraft||positionHistoryDraft||contextHistoryDraft||hasBatchPositionDraft||layerHistoryDraft||layerOtherHistoryDraft||layerPositionOtherDraft||layerUntrackedDraft||edgeHistoryDraft||nodeHistoryDraft||fusionDraftDirty||!!canvasCreateDraft,readOnly:projectReadOnly,
    selectionKey:()=>JSON.stringify(canvasSelectionRef.current),
    adoptRemote:(client,snapshot,name,expected)=>adoptRemoteProject(client,snapshot,name,'edit',expected),
    outcome:outcome=>setHistoryOutcome({session:JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]),message:new ProjectEditOutcomeError(outcome).message})};
  const [selectedNodeRenderId,setSelectedNodeRenderId]=useState<string>();
  const [layerVisits,setLayerVisits]=useState<LayerVisit[]>([]);
  const [routeReveal,setRouteReveal]=useState<{viewScope:string;layerId:string}>();
  const [editingReveal,setEditingReveal]=useState<{viewScope:string;layerId:string}>();
  const [focusContextRenderIds,setFocusContextRenderIds]=useState<ReadonlySet<string>>();
  const layerCameraCache=useRef(new Map<string,LayerCamera>());
  const layerSelectionCache=useRef(new Map<string,{recordId:string;renderId?:string;selection:CanvasSelectionItem[];searchPicked:string[]}>());
  const skipAuthoringFocus=useRef(false);
  const pendingAuthoringLayerFocus=useRef<PendingAuthoringLayerFocus|undefined>(undefined);
  const pendingLayerFocus=useRef<{viewScope:string;layerId:string;sourceLayerId?:string;nodeDisplayId:string;direction:'enter'|'exit';zoom?:number;anchor?:{x:number;y:number}}|undefined>(undefined);
  const pendingLayerReturn=useRef<Pick<VisitFrame,'viewScope'|'camera'>|undefined>(undefined);
  const comparisonBody=useRef<HTMLDivElement>(null);
  const pendingComparison=useRef<{scope:string;primary:string;other:ComparisonPlace}|undefined>(undefined);
  const pendingWorkCamera=useRef<{viewScope:string;reading?:ReadingScope;camera:SpatialCameraSnapshot}|undefined>(undefined);
  const latestNodeDisplay=useRef<string|undefined>(undefined);
  // The file reader starts with the whole canvas. An author preview inherits
  // the docks, but changes to their visibility are local to this reading session.
  const [previewReading,setPreviewReading]=useState<ReadingSession>();
  // Scope a camera request to the exact selection that passed draft/live
  // checks. Travel and undo replace that selection even for the same record.
  const [pick,setPick]=useState<{view?:string;scope?:ReadingScope;selection:CanvasSelectionItem[];intent:DisplayPick;held?:PreviewReadingPlan}>();
  const [expandedSummary,setExpandedSummary]=useState<string>();
  const hierarchyOpen=previewReading?.hierarchy??editorHierarchy;
  const detailsOpen=previewReading?previewReading.details===true:true;
  function showReadingDock(dock:'hierarchy'|'details',open:boolean){
    const floating=window.matchMedia('(max-width:820px)').matches;
    setPreviewReading(previous=>{
      if(!previous||previous[dock]===open)return previous;
      const exclusive=floating&&open?{hierarchy:false,details:false}:undefined;
      return {...previous,...exclusive,[dock]:open};
    });
  }
  const knowledgeSearch=useRef<HTMLInputElement>(null),focusSearchOnOpen=useRef(false);
  useLayoutEffect(()=>{
    if(!focusSearchOnOpen.current)return;
    focusSearchOnOpen.current=false;
    if(hierarchyOpen&&dockTab==='search')knowledgeSearch.current?.select();
  },[hierarchyOpen,dockTab,!!previewReading]);
  function openKnowledgeSearch(){
    setRelationsOnly(false);rememberLookupOrigin();
    if(hierarchyOpen&&dockTab==='search'){knowledgeSearch.current?.select();return;}
    focusSearchOnOpen.current=true;
    setDockTab('search');
    if(previewReading)showReadingDock('hierarchy',true);else if(!editorHierarchy)setHierarchyPlace('docked');
  }
  // One edit viewpoint recorded when the preview opens; leaving the preview restores exactly it.
  const previewEditSnapshot=useRef<{viewId:string;dock:ReadingDock;authoringLayerId:string;selected:string;selectedNodeRenderId?:string;
    canvasSelection:CanvasSelectionItem[];searchPicked:string[];editingReveal?:{viewScope:string;layerId:string};
    routeReveal?:{viewScope:string;layerId:string};layerVisits:LayerVisit[];focusContextRenderIds?:ReadonlySet<string>;
    camera?:LayerCamera;zoom:number}|undefined>(undefined);
  const [positionDisplayId,setPositionDisplayId]=useState<string>();
  const positionOwner:EditorDraftOwner={kind:'position',session:draftSession,viewId:ws?.view.id??'',displayId:positionDisplayId,recordId:selected};
  const [placingPosition,setPlacingPosition]=useState(false);
  const [batchPositionExpanded,setBatchPositionOpen]=useState(false);
  const [batchOffsetX,setBatchOffsetX]=useState(''),[batchOffsetY,setBatchOffsetY]=useState('');
  const batchPositionGroup=useRef<BatchPositionGroup|undefined>(undefined);
  const blockedPositionGroups=useRef(new Map<string,BatchPositionGroup>()),recoveredPositionGroups=useRef(new Map<string,BatchPositionGroup>());
  const [deletePrompt,setDeletePrompt]=useState<{operation:GraphDeletion;label:string;error?:string;detail?:string;pending?:boolean;
    preview?:ProjectRecordDeletionPreview;relationPreview?:ProjectRelationDeletionPreview;key?:string;revision?:number;blockingReasons?:string[];relationDetails?:Record<string,{label:string;removedRoles:string[];missingRoles:string[]}>;
    names?:{records:Record<string,string>;relations:Record<string,string>;sources:Record<string,string>;fields:Record<string,string>}}>();
  const [deleteBusy,setDeleteBusy]=useState(false);
  const [selectionDelete,setSelectionDelete]=useState<{mode:'display'|'shared';key:string;session:string;viewId:string;selection:CanvasSelectionItem[];
    displayIds:string[];recordIds:string[];pending?:'preview'|'commit';displayPreview?:ProjectDisplayDeletionPreview;sharedPreview?:ProjectRecordsDeletionPreview;error?:string}>();
  // Each preview owns its cloned selection. Cancellation releases that read
  // immediately. Only an explicitly confirmed write must finish.
  const selectionDeleteBusy=useRef<CanvasSelectionItem[]|'commit'|undefined>(undefined);
  const [canvasRename,setCanvasRename]=useState<{session:string;viewId:string;selection:CanvasSelectionItem[];recordId:string;typeId:string;field:FieldDefinition;original:unknown;initial:string;occurrences:number}>();
  const [removingBranch,setRemovingBranch]=useState<string>();
  const reducedMotion=useReducedMotion();
  const [narrow,setNarrow]=useState<boolean>(()=>typeof window!=='undefined'&&window.innerWidth<720);
  useEffect(()=>{const onResize=()=>setNarrow(window.innerWidth<720);window.addEventListener('resize',onResize);return()=>window.removeEventListener('resize',onResize);},[]);
  const [typeId,setTypeId]=useState(''),[values,setValues]=useState<Record<string,string>>({}),[relationType,setRelationType]=useState(''),[relRoles,setRelRoles]=useState<Record<string,string[]>>({}),[relationValues,setRelationValues]=useState<Record<string,string>>({});
  const typeIdRef=useRef(typeId),relationTypeRef=useRef(relationType);typeIdRef.current=typeId;relationTypeRef.current=relationType;
  const [recordDraftTarget,setRecordDraftTarget]=useState<{session:string;record:RecordEntity;values:Record<string,string>}>();
  const liveRecordGroup=useRef<LiveRecordGroup|undefined>(undefined),liveQueue=useRef<Promise<void>>(Promise.resolve()),liveFailures=useRef(0);
  // Keep the exact queue size in a ref. Superseding one queued keystroke
  // with the next does not toggle busy state or require a second render.
  const [livePending,setLivePendingValue]=useState(false),livePendingRef=useRef(0);
  const setLivePending=(update:(count:number)=>number)=>{
    const previous=livePendingRef.current;
    livePendingRef.current=update(previous);
    if(!!previous!==!!livePendingRef.current)setLivePendingValue(livePendingRef.current>0);
  };
  const recordDraftTargetRef=useRef(recordDraftTarget);recordDraftTargetRef.current=recordDraftTarget;
  /** Unsaved shared-record text survives temporary layer navigation until it is saved or discarded. */
  const focusDraftCache=useRef(new Map<string,{session:string;record:RecordEntity;values:Record<string,string>;dirtyBase:boolean}>());
  const focusDraftKey=(session:string,recordId:string)=>JSON.stringify([session,recordId]);
  const preserveRecoveredRecordDraft=useRef<{session:string;id:string}|undefined>(undefined);
  const modeRef=useRef(mode);modeRef.current=mode;
  const transitionIntent=useRef(0);
  const changeModeRef=useRef<((next:Mode,discardDraft?:boolean,after?:ModeContinuation,afterLive?:boolean)=>void)|undefined>(undefined);
  const changeWorkspaceViewRef=useRef<((id:string,discardDraft?:boolean,afterLive?:boolean)=>void)|undefined>(undefined);
  const requestNavigationRef=useRef<((action:'home'|'new'|'import',afterLive?:boolean)=>void)|undefined>(undefined);
  const chooseSearchResultRef=useRef<((record:RecordEntity,discardPosition?:boolean,afterLive?:boolean,discardLiterature?:boolean)=>void)|undefined>(undefined);
  const chooseSearchDisplayRef=useRef<((record:RecordEntity,displayId:string,additive:boolean,afterLive?:boolean,discardPosition?:boolean,discardLiterature?:boolean)=>void)|undefined>(undefined);
  const selectCanvasRecordRef=useRef<((id:string|null,renderId?:string,additive?:boolean,options?:SelectOptions)=>void)|undefined>(undefined);
  const selectAuthoringLayerRef=useRef<((id:string,options:{additive:boolean;selectionOnly?:boolean},discardLiterature?:boolean,afterLive?:boolean)=>void)|undefined>(undefined);
  const invalidRecordValues=useRef(new EntityInputChannel(liveInputs.current,'record'));
  const liveRelationGroup=useRef<LiveRelationGroup|undefined>(undefined);
  const invalidRelationValues=useRef(new EntityInputChannel(liveInputs.current,'relation'));
  const liveSourceGroup=useRef<LiveSourceGroup|undefined>(undefined),invalidSourceValues=useRef(new EntityInputChannel(liveInputs.current,'source'));
  const invalidLayerNames=useRef(new EntityInputChannel(liveInputs.current,'layer'));
  const contextInputs=useRef(new EntityInputChannel(liveInputs.current,'context'));
  const canvasInputs=useRef(new EntityInputChannel(liveInputs.current,'canvas'));
  function refreshLiveInputs(){setLiveInputRevision(value=>value+1);}
  function hasActiveCoordinateInput(){return liveInputs.current.pending(draftSession).some(item=>item.target.kind==='position'&&item.target.path[0]===latestWorkspace.current?.view.id&&item.target.path[1]===selectedRecordRef.current);}
  async function currentInputBaseline<T>(input:LiveInputReceipt,current:T):Promise<T>{
    const group=liveInputs.current.group(input.groupId);
    if(group?.committed&&!await projectService.canCancelGroup(group.historyId))liveInputs.current.rebase(input.groupId);
    return liveInputs.current.captureBaseline(input,current) as T;
  }
  function rebaseFollowingFocus(input:LiveInputReceipt<string>,current:unknown,desired:unknown,parse:(raw:string)=>unknown,valid?:(value:unknown)=>boolean):void{
    if(input.previous===undefined||liveInputs.current.group(input.groupId)?.committed)return;
    let previous:unknown;try{previous=parse(input.previous);if(valid&&!valid(previous))return;}catch{return;}
    if(!sameValue(current,previous)&&!sameValue(current,desired))throw Error('输入目标已被修改，请保留输入并检查冲突。');
    liveInputs.current.rebase(input.groupId);
  }
  function ownField(fields:Record<string,unknown>,id:string):unknown{return Object.hasOwn(fields,id)?fields[id]:undefined;}
  function parseLiveField(field:FieldDefinition,raw:string):unknown{
    if(field.required&&!raw.trim())throw new LiveInputValidationError('必填字段尚未填写');
    try{return parseFieldValue(field,raw);}catch(error){throw new LiveInputValidationError(error instanceof Error?error.message:String(error));}
  }
  function discardUnpublishedRevert(input:LiveInputReceipt,kind:'record'|'relation'|'source',id:string,field:string,value:unknown,current:unknown):boolean{
    if(!sameValue(value,current)||!liveInputs.current.canDiscardUnpublishedEarlier(input))return false;
    try{projectService.requireResolvedEditForRevert([{kind,id,field}]);}catch{return false;}
    liveInputs.current.discardEarlier(input);liveInputs.current.settle(input,'applied');refreshLiveInputs();return true;
  }
  const invalidPositionValues=useRef(new PositionInputChannel(liveInputs.current));
  const livePositionGroups=useRef(new Map<string,LivePositionGroup>());
  const liveContextGroups=useRef(new Map<string,{session:string;base?:ResearchContextDocument;version?:number;at?:string;committed:boolean;historyId?:string}>());
  function beginRecordField(field:FieldDefinition){
    if(!recordDraftTarget)return;
    liveRecordGroup.current={id:crypto.randomUUID(),session:draftSession,recordId:recordDraftTarget.record.id,fieldId:field.id,composing:false};
  }
  function publishingInput(current:Workspace,input?:LiveInputReceipt){
    if(!input)return undefined;
    return ()=>latestWorkspace.current===current&&liveInputs.current.isPublishing(input)&&
      input.target.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
  }
  function publishFieldInput(current:Workspace,input:LiveInputReceipt|undefined,intent:FieldIntent,batch?:SearchBatchGroup){
    const owner=publishingInput(current,input);
    return commitUnifiedHistory(current,{kind:'edit',groupId:intent.groupId,operations:[]},owner,
      undefined,batch,input,undefined,()=>projectService.publishFieldInput(intent,owner));
  }
  function scheduleField(input:LiveInputReceipt,replaceable:boolean,execute:()=>Promise<void>,report:(error:unknown)=>void){
    // Finish the input handler and register the receipt before reading the
    // workspace. The coordinator already waits for earlier publications,
    // and setWs installs their result synchronously, even before a paint.
    const publish=()=>Promise.resolve().then(execute);
    const saved=replaceable?liveInputs.current.scheduleLatest(input,publish,report)
      :liveInputs.current.schedule(input,publish,report);
    liveQueue.current=saved.catch(report).finally(()=>setLivePending(count=>count-1));
  }
  function queueRecordField(field:FieldDefinition,raw:string,discrete=false,retry?:LiveInputReceipt<string>){
    if(!recordDraftTarget)return;
    let group=retry?{id:retry.groupId,session:retry.target.session,recordId:retry.target.path[0] as string,fieldId:field.id,composing:false}:liveRecordGroup.current;
    if(discrete||!group||group.session!==draftSession||group.recordId!==recordDraftTarget.record.id||group.fieldId!==field.id){
      group={id:crypto.randomUUID(),session:draftSession,recordId:recordDraftTarget.record.id,fieldId:field.id,composing:false};
      if(!discrete)liveRecordGroup.current=group;
    }
    const captured=group,invalidKey=JSON.stringify([captured.session,captured.recordId,field.id]);
    const input=retry??invalidRecordValues.current.accept(invalidKey,captured.id,raw,captured.composing);
    if(discrete)liveInputs.current.close(input.groupId);
    const acceptedRecord=acceptedGraph()?.records.get(captured.recordId);if(acceptedRecord)liveInputs.current.rememberBaseline(input,acceptedRecord);
    setValues(previous=>({...previous,[field.id]:raw}));touchEditorDraft();
    if(captured.composing)return;
    try{const current=acceptedRecord;if(current&&(!field.required||!!raw.trim())&&discardUnpublishedRevert(input,'record',captured.recordId,field.id,parseFieldValue(field,raw),ownField(current.fields,field.id)))return;}catch{/* Invalid intermediate input remains visible. */}
    setLivePending(count=>count+1);
    let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{
      const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择对象');
      const {snapshot:graph,schema}=editorData(current);
      const record=graph.records.get(captured.recordId);
      if(!record)throw Error('记录已不存在');
      const value=parseLiveField(field,raw);rebaseFollowingFocus(input,ownField(record.fields,field.id),value,previous=>parseLiveField(field,previous),previous=>{const fields={...record.fields};if(previous===undefined)delete fields[field.id];else fields[field.id]=previous;return !schema.validateRecord({...record,fields}).errors.some(error=>error.startsWith(`${field.id}:`));});
      const base=await currentInputBaseline(input,record),group=liveInputs.current.group(input.groupId)!;
      if(!group.committed&&!sameValue(ownField(record.fields,field.id),ownField(base.fields,field.id))&&!sameValue(ownField(record.fields,field.id),value))throw Error('输入字段已被修改，请保留输入并检查冲突。');
      const candidateFields={...record.fields};if(value===undefined)delete candidateFields[field.id];else candidateFields[field.id]=value;
      const errors=schema.validateRecord({...record,fields:candidateFields}).errors.filter(error=>error.startsWith(`${field.id}:`));if(errors.length)throw new LiveInputValidationError('输入不符合字段约束。');
      if(sameValue(value,ownField(base.fields,field.id))){
        projectService.requireResolvedEditForRevert([{kind:'record',id:captured.recordId,field:field.id}]);
        if(group.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:group.historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input);liveInputs.current.markCommitted(input.groupId,false);}else liveInputs.current.discardEarlier(input);
      }else if(!sameValue(ownField(record.fields,field.id),value)){
        await publishFieldInput(current,input,{groupId:group.historyId,edits:[{kind:'record',id:record.id,typeId:record.typeId,field:field.id,definition:field,...(value===undefined?{op:'remove' as const}:{op:'set' as const,value})}]});
        liveInputs.current.markCommitted(input.groupId,true);
      }
      liveInputs.current.settle(input,'applied');refreshLiveInputs();setNotice('');
    }catch(error){report(error);throw error;}};
    scheduleField(input,!retry&&!discrete,execute,report);
  }
  function beginSearchBatch(options:SearchBatchOption[],focused=true){
    if(!ws)return;
    const group:SearchBatchGroup={id:crypto.randomUUID(),session:draftSession,viewId:ws.view.id,query:search,
      options:structuredClone(options),selection:structuredClone(canvasSelectionRef.current),committed:false,composing:false,focused,pending:0,invalid:false};
    searchBatchGroup.current=group;batchGroups.current.set(group.id,group);setActiveBatch(group);
  }
  function finishSearchBatch(group:SearchBatchGroup){
    group.focused=false;liveInputs.current.close(group.id);if(searchBatchGroup.current===group)searchBatchGroup.current=undefined;
    if(!group.pending&&!group.invalid){batchGroups.current.delete(group.id);setActiveBatch(current=>current===group?undefined:current);}
  }
  function queueSearchBatch(options:SearchBatchOption[],raw:string,discrete=false,listAction?:{kind:'add'|'remove';sourceId:string},retry?:LiveInputReceipt<string>){
    let group=retry&&recoveredBatchGroup.current?.id===retry.groupId?recoveredBatchGroup.current:searchBatchGroup.current;
    if(discrete||!group||!sameValue(group.options.map(item=>item.key),options.map(item=>item.key))||group.session!==draftSession||group.viewId!==ws?.view.id){
      beginSearchBatch(options,!discrete);group=searchBatchGroup.current;
    }
    if(!group)return;
    const captured=group,key=batchDraftKey(captured.session,captured.viewId,captured.options),input=!listAction?(retry??invalidSearchBatchValues.current.accept(key,captured.id,raw,captured.composing)):undefined;
    if(!listAction)setBatchFieldRaw(raw);touchEditorDraft();if(captured.composing)return;
    captured.pending++;setLivePending(count=>count+1);
    const prior=liveQueue.current;let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;captured.invalid=true;if(input){liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();}setNotice(editFailureMessage(error,`输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{if(!input)await prior;
      await new Promise(resolve=>setTimeout(resolve,0));const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||!current.viewEditors.some(item=>item.view.id===captured.viewId))
        throw Error('项目或视图已变化，请重新选择');
      const {snapshot:graph,recordTypes,schema}=editorData(current);
      const updates=new Map<string,Map<string,unknown>>();
      for(const option of captured.options){
        const type=recordTypes.get(option.typeId),field=type?.fields.find(item=>item.id===option.field.id);
        if(!field||!sameValue(field,option.field))throw Error('字段定义已变化，请重新选择');
        if(field.required&&!raw.trim())throw new LiveInputValidationError('必填字段尚未填写');
        for(const id of option.recordIds){const record=graph.records.get(id);
          if(!record||record.typeId!==option.typeId)throw Error('所选对象已变化，请重新选择');
          let value:unknown;
          if(listAction){
            const original=Object.hasOwn(record.fields,field.id)?record.fields[field.id]:undefined;
            if(field.dataType!=='source-reference-list'||original!=null&&(!Array.isArray(original)||original.some(item=>typeof item!=='string')))throw Error('来源列表格式无效，请先检查所选对象');
            const sources=(original??[]) as string[];
            value=listAction.kind==='add'?(sources.includes(listAction.sourceId)?original:[...sources,listAction.sourceId]):sources.includes(listAction.sourceId)?sources.filter(sourceId=>sourceId!==listAction.sourceId):original;
          }else value=parseLiveField(field,raw);
          const fields=updates.get(id)??new Map<string,unknown>();fields.set(field.id,value);updates.set(id,fields);}
      }
      const records=[...updates.keys()].map(id=>graph.records.get(id)!);
      for(const record of records){const fields={...record.fields},changed=updates.get(record.id)!;for(const [id,value] of changed)if(value===undefined)delete fields[id];else fields[id]=value;
        const errors=schema.validateRecord({...record,fields}).errors.filter(error=>[...changed.keys()].some(id=>error.startsWith(`${id}:`)));if(errors.length)throw new LiveInputValidationError('输入不符合字段约束。');}
      let historyId=captured.historyId??captured.id;
      if(captured.committed&&!await projectService.canCancelGroup(historyId)){captured.bases=undefined;captured.committed=false;historyId=crypto.randomUUID();captured.historyId=historyId;}
      if(!captured.bases)captured.bases=records.map(record=>structuredClone(record));
      const nextFields=(record:RecordEntity)=>{const fields={...record.fields};for(const [id,value] of updates.get(record.id)??[])if(value===undefined)delete fields[id];else fields[id]=value;return fields;};
      const unchanged=captured.bases.every(record=>sameValue(record.fields,nextFields(record)));
      if(unchanged){projectService.requireResolvedEditForRevert(captured.options.flatMap(option=>option.recordIds.map(id=>({kind:'record' as const,id,field:option.field.id}))));if(captured.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,cancelGroup:true,operations:[]},undefined,undefined,captured,input);captured.committed=false;}}
      else if(records.some(record=>!sameValue(record.fields,nextFields(record)))){
        const edits=records.flatMap(record=>[...(updates.get(record.id)??[])].map(([field,value])=>({kind:'record' as const,id:record.id,typeId:record.typeId,field,definition:recordTypes.get(record.typeId)!.fields.find(item=>item.id===field)!,...(listAction?{op:listAction.kind==='add'?'add-source' as const:'remove-source' as const,value:listAction.sourceId}:value===undefined?{op:'remove' as const}:{op:'set' as const,value})})));
        await publishFieldInput(current,input,{groupId:historyId,edits},captured);captured.committed=true;
      }
      if(!input||liveInputs.current.settle(input,'applied'))captured.invalid=false;if(input)refreshLiveInputs();setNotice('');
    }catch(error){report(error);throw error;}};
    const result=input?liveInputs.current.schedule(input,execute,report):execute();
    liveQueue.current=result.catch(report)
      .finally(()=>{captured.pending--;setLivePending(count=>count-1);if(!captured.pending&&!captured.focused&&!captured.invalid){batchGroups.current.delete(captured.id);setActiveBatch(current=>current===captured?undefined:current);}});
  }
  function queuePosition(value:{x:number;y:number},groupId:string,cancel:boolean,viewId:string,recordId:string,displayId:string|undefined,axis:'x'|'y',input?:LiveInputReceipt<string>){
    let group=livePositionGroups.current.get(groupId);
    if(!group){group={session:draftSession,committed:false};if(input)liveInputs.current.bindFocus(input.groupId,livePositionGroups.current,groupId,group);else livePositionGroups.current.set(groupId,group);}
    const captured=group;
    setLivePending(count=>count+1);
    const prior=liveQueue.current;
    let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;if(input)liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`坐标尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{if(!input)await prior;
      await new Promise(resolve=>setTimeout(resolve,0));const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择节点');
      const view=current.viewEditors.find(item=>item.view.id===viewId)?.view;if(!view)throw Error('原视图已不存在');
      const config=inspectAuthoredDisplay(view),node=displayId&&config.status==='authored'?config.config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===recordId):undefined;
      if(displayId&&!node)throw Error('原节点显示已不存在');
      const layer=node&&config.status==='authored'?config.config.layers.find(item=>item.id===node.layerId):undefined;
      const automatic=!!layer&&config.status==='authored'&&authoredLayerLayoutMode(layer,config.config.nodeDisplays.filter(node=>node.layerId===layer.id))==='auto';
      const scenePosition=node&&authoredCanvas.scene?.positions.get(JSON.stringify(['node-display',viewId,node.id]));
      const currentPosition=automatic?scenePosition:(node?.position??scenePosition??view.positions[recordId]);
      const included=input?invalidPositionValues.current.includedIncomplete(input,currentPosition):undefined;
      const intent:SinglePositionIntent={session:captured.session,viewId,recordId,displayId,axis,groupId,group:captured,input};
      let historyId=liveInputs.current.group(groupId)?.historyId??groupId;
      if(cancel&&(!included||currentPosition?.[included.axis]===included.value)){projectService.requireResolvedGroupForRevert(historyId);if(captured.committed){
        if(await projectService.canCancelGroup(historyId)){await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input,intent);captured.committed=false;if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;}
        captured.committed=false;liveInputs.current.rebase(groupId);historyId=liveInputs.current.group(groupId)?.historyId??groupId;
      }else if(currentPosition?.[axis]===value[axis]){if(input&&included&&currentPosition)invalidPositionValues.current.confirmIncluded(input,currentPosition);if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;}}
      const position=axis==='x'?{x:value.x,y:included?.axis==='y'?included.value:currentPosition?.y??value.y}:{x:included?.axis==='x'?included.value:currentPosition?.x??value.x,y:value.y};
      if(currentPosition?.x===position.x&&currentPosition.y===position.y){projectService.requireResolvedGroupForRevert(groupId);if(input&&included)invalidPositionValues.current.confirmIncluded(input,currentPosition);if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;}
      if(node){
        // An explicitly automatic layer may still carry dormant author coordinates.
        const base=automatic?scenePosition:node.position??scenePosition;
        if(!base)throw Error('节点的当前排布尚未计算完成');
        const delta={x:position.x-base.x,y:position.y-base.y};
        if(delta.x||delta.y){
          const plan=await projectService.previewPositionOffset({viewId,items:[{node,position:base}],delta,groupId:historyId},publishingInput(current,input));
          const accepted=await confirmPositionChange(plan,current);if(!accepted)throw Error('已取消移动');
          await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[]},undefined,undefined,undefined,input,intent,()=>projectService.commitPositionOffset(plan,accepted));captured.committed=true;
        }
      }else{
        await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[{type:'view.edit',viewId,operations:[{type:'position.set',id:recordId,...position}]}]},undefined,undefined,undefined,input,intent);captured.committed=true;
      }
      if(input&&captured.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])){const updated=latestWorkspace.current?.viewEditors.find(item=>item.view.id===viewId)?.view,inspection=updated&&inspectAuthoredDisplay(updated),published=displayId&&inspection?.status==='authored'?inspection.config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===recordId)?.position:updated?.positions[recordId];if(published)invalidPositionValues.current.confirmIncluded(input,published);}
      if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();setNotice('');
    }catch(error){report(error);throw error;}};
    const result=input?liveInputs.current.schedule(input,execute,report):execute();
    liveQueue.current=result.catch(report).finally(()=>setLivePending(count=>count-1));
    return result;
  }
  function queueViewEdit(change:ViewEdit):Promise<void>{
    const {input}=change;
    const session=draftSession,prior=liveQueue.current;
    if(input?.target.kind==='style')advanceDraftClock();else touchEditorDraft();
    setLivePending(count=>count+1);
    let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;if(input)liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{
      if(!change.input)await prior;
      await new Promise(resolve=>setTimeout(resolve,0));
      const current=latestWorkspace.current;
      if(!current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择编辑目标');
      const viewId=change.input?change.input.target.path[0]:change.viewId;
      const view=current.viewEditors.find(item=>item.view.id===viewId)?.view;
      if(!view||typeof viewId!=='string')throw Error('原视图已不存在');
      if(!change.input){
        await commitUnifiedHistory(current,{kind:'edit',groupId:crypto.randomUUID(),operations:change.operations});
        return;
      }
      const {input,cancel:requestedCancel,onApplied}=change;
      const {historyId,committed,cancel}=await prepareViewInput(liveInputs.current,input,requestedCancel,id=>projectService.canCancelGroup(id));
      const finish=(published:boolean)=>{
        liveInputs.current.markCommitted(input.groupId,published);
        liveInputs.current.settle(input,'applied');onApplied?.();refreshLiveInputs();
      };
      if(cancel){
        projectService.requireResolvedGroupForRevert(historyId);
        if(committed)await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input);
        finish(false);return;
      }
      if(input.target.kind==='layer'){
        const layerId=input.target.path[1];
        const inspected=inspectAuthoredDisplay(view),layer=inspected.status==='authored'?inspected.config.layers.find(item=>item.id===layerId):undefined;
        if(!layer)throw Error('图层已不存在');
        if(layer.name===input.value){projectService.requireResolvedGroupForRevert(historyId);finish(committed);return;}
        const plan=await projectService.previewLayerAction(viewId,undefined,{type:'rename-layer',id:layer.id,name:input.value},historyId,publishingInput(current,input));
        if(latestWorkspace.current!==current)throw Error('工作区已变化，请保留输入。');
        await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[]},undefined,undefined,undefined,input,undefined,()=>projectService.commitLayerAction(plan));
      }else if(input.target.kind==='style'){
        const value=JSON.parse(input.value) as {operation:LiveStyleOperation;before:unknown;anchor:LiveStyleAnchor;effectiveBefore?:unknown};
        const otherDraft=lastNonStyleDraft.current;
        const ownsInput=()=>liveInputs.current.isPublishing(input)&&lastNonStyleDraft.current===otherDraft&&latestWorkspace.current===current;
        const plan=await projectService.previewLiveStyle({operation:value.operation,before:value.before,anchor:value.anchor,...(value.effectiveBefore!==undefined?{effectiveBefore:value.effectiveBefore}:{})},historyId,ownsInput);
        if(plan.unchanged){projectService.requireResolvedGroupForRevert(historyId);finish(committed);return;}
        if(latestWorkspace.current!==current)throw Error('工作区已变化，请保留输入。');
        await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[value.operation]},undefined,undefined,undefined,input,undefined,()=>projectService.commitLiveStyle(plan));
      }else if(input.target.kind==='context-pin'){
        const value=JSON.parse(input.value) as {pin:LiveContextPin;before:unknown};
        const plan=await projectService.previewContext({kind:'pin',pin:value.pin},historyId,value.before,publishingInput(current,input));
        if(plan.unchanged){projectService.requireResolvedGroupForRevert(historyId);finish(committed);return;}
        if(latestWorkspace.current!==current)throw Error('工作区已变化，请保留输入。');
        await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[]},undefined,undefined,undefined,input,undefined,()=>projectService.commitContext(plan));
      }else throw Error('输入与视图编辑目标不一致。');
      finish(true);
    }catch(error){report(error);throw error;}};
    const result=!input?execute():input.target.kind==='layer'
      ?liveInputs.current.scheduleLatest(input,execute,report)
      :liveInputs.current.schedule(input,execute,report);
    liveQueue.current=result.catch(report).finally(()=>setLivePending(count=>count-1));
    return result;
  }
  function styleWorkspace(current:Workspace,view:ViewDefinition){
    const {snapshot,definitions}=editorData(current);
    return {views:[view],records:[...snapshot.records.values()],relations:[...snapshot.relations.values()],schema:definitions};
  }
  function queueStyleEdit(operation:LiveStyleOperation,groupId:string,cancel:boolean,baseline:ViewDefinition,anchor:LiveStyleAnchor,effectiveBefore?:unknown):Promise<void>{
    const current=latestWorkspace.current;if(!current)return Promise.reject(Error('工作区不可用，请保留输入。'));
    const identity=operation.type==='view.style.rule.set'||operation.type==='view.style.rule.remove'
      ?[operation.viewId,'node','rule',operation.ruleId]:[operation.viewId,operation.kind??'edge',operation.target,operation.property];
    const raw=styleWorkspace(current,baseline);
    let before:unknown;try{before=inspectLiveStyle(raw,operation,anchor);}catch(error){const input=liveInputs.current.accept({session:draftSession,kind:'style',path:identity},groupId,JSON.stringify({operation,cancel,before:null,anchor,effectiveBefore}));liveInputs.current.settle(input,'failed');refreshLiveInputs();return Promise.reject(error);}
    const input=liveInputs.current.accept({session:draftSession,kind:'style',path:identity},groupId,JSON.stringify({operation,cancel,before,anchor,effectiveBefore}));
    liveInputs.current.captureBaseline(input,before);refreshLiveInputs();
    return queueViewEdit({input,cancel});
  }
  function queueStyleRaw(operation:LiveStyleOperation,groupId:string,baseline:ViewDefinition,anchor:LiveStyleAnchor,rawValue:string,composing:boolean,effectiveBefore?:unknown):void{
    const current=latestWorkspace.current;if(!current||operation.type!=='view.style.set')return;
    const path=[operation.viewId,operation.kind??'edge',operation.target,operation.property],raw=styleWorkspace(current,baseline);
    let before:unknown;try{before=inspectLiveStyle(raw,operation,anchor);}
    catch(error){const input=liveInputs.current.accept({session:draftSession,kind:'style',path},groupId,JSON.stringify({operation,before:null,anchor,raw:rawValue,invalid:true,effectiveBefore}),composing);if(!composing)liveInputs.current.settle(input,'failed');advanceDraftClock();refreshLiveInputs();setNotice(error instanceof Error?error.message:String(error));return;}
    const input=liveInputs.current.accept({session:draftSession,kind:'style',path},groupId,JSON.stringify({operation,before,anchor,raw:rawValue,invalid:true,effectiveBefore}),composing);
    liveInputs.current.captureBaseline(input,before);if(!composing)liveInputs.current.settle(input,'failed');advanceDraftClock();refreshLiveInputs();
  }
  function styleRawDrafts():Map<string,string>{
    const result=new Map<string,string>();for(const item of liveInputs.current.pending(draftSession))if(item.target.kind==='style')try{
      const value=JSON.parse(String(item.value)) as {operation:LiveStyleOperation;raw?:string;invalid?:boolean};
      if(value.invalid&&typeof value.raw==='string'&&value.operation.type==='view.style.set'&&value.operation.kind!=='node')result.set(JSON.stringify([draftSession,value.operation.viewId,value.operation.target,value.operation.property]),value.raw);
    }catch{/* Preserve unparseable input in the shared draft list. */}return result;
  }
  function styleDraftView(view:ViewDefinition):ViewDefinition{
    let result=view;const current=latestWorkspace.current;if(!current)return result;
    for(const item of liveInputs.current.pending(draftSession))if(item.target.kind==='style'&&item.target.path[0]===view.id){
      try{const value=JSON.parse(String(item.value)) as {operation:LiveStyleOperation;before:unknown;anchor:LiveStyleAnchor;invalid?:boolean;effectiveBefore?:unknown};if(!value.invalid||value.operation.type==='view.style.set'&&value.operation.value!==undefined){
        const raw=styleWorkspace(current,result);
        try{result=applyLiveStyle(result,mergeLiveStyle(value.operation,value.before,inspectLiveStyle(raw,value.operation,value.anchor),value.effectiveBefore));}
        catch{result=applyLiveStyle(result,value.operation); /* Preview only; publication still checks the original baseline. */}
      }}catch{/* Keep the pending input visible in the shared draft list. */}
    }
    return result;
  }
  function queueContextPin(pin:LiveContextPin,groupId:string,cancel:boolean,composing:boolean):Promise<void>{
    const current=latestWorkspace.current;if(!current)return Promise.reject(Error('工作区不可用，请保留输入。'));
    const key=JSON.stringify([draftSession,pin.viewId,pin.contextId,pin.recordId,pin.axis]);
    const view=current.viewEditors.find(item=>item.view.id===pin.viewId)?.view;if(!view){const input=pinInputs.current.accept(key,groupId,JSON.stringify({pin,before:null}),composing);if(!composing)pinInputs.current.settle(input,'failed');refreshLiveInputs();return Promise.reject(Error('专题所在视图已不存在，输入已保留。'));}
    const raw={views:[view],contexts:current.contexts,records:[...editorData(current).snapshot.records.values()]};
    let before:unknown;try{before=inspectLiveContextPin(raw,pin);
      const prior=pinInputs.current.receipt(key);if(prior&&prior.groupId!==groupId&&pin.focusInitial.trim()&&Number.isFinite(Number(pin.focusInitial))){
        const previous=(JSON.parse(prior.value) as {pin:LiveContextPin}).pin;
        if(previous.rawX.trim()&&previous.rawY.trim()&&Number.isFinite(Number(previous.rawX))&&Number.isFinite(Number(previous.rawY)))before={...(before as Record<string,unknown>),present:true,value:Number(pin.focusInitial)};
      }
    }catch(error){const input=pinInputs.current.accept(key,groupId,JSON.stringify({pin,before:null}),composing);if(!composing)pinInputs.current.settle(input,'failed');refreshLiveInputs();return Promise.reject(error);}
    const input=pinInputs.current.accept(key,groupId,JSON.stringify({pin,before}),composing);pinInputs.current.captureBaseline(input,before);refreshLiveInputs();
    const valid=pin.rawX.trim()!==''&&pin.rawY.trim()!==''&&Number.isFinite(Number(pin.rawX))&&Number.isFinite(Number(pin.rawY));
    if(composing)return Promise.resolve();if(!valid){pinInputs.current.settle(input,'failed');refreshLiveInputs();return Promise.resolve();}
    return queueViewEdit({input,cancel,onApplied:()=>{
      const latest=latestWorkspace.current,view=latest?.viewEditors.find(item=>item.view.id===pin.viewId)?.view;
      const point=(view?.contextLayouts as Record<string,{fixed?:Record<string,{x:number;y:number}>}>|undefined)?.[pin.contextId]?.fixed?.[pin.recordId];
      if(!point)return;for(const axis of ['x','y'] as const){if(axis===pin.axis)continue;const otherKey=JSON.stringify([draftSession,pin.viewId,pin.contextId,pin.recordId,axis]),other=pinInputs.current.receipt(otherKey);
        if(!other||other.sequence>=input.sequence||pinInputs.current.state(otherKey)!=='failed')continue;
        try{const old=(JSON.parse(other.value) as {pin:LiveContextPin}).pin,raw=axis==='x'?old.rawX:old.rawY;if(raw.trim()&&Number.isFinite(Number(raw))&&Number(raw)===point[axis])pinInputs.current.settle(other,'applied');}catch{/* Preserve malformed input. */}}
    }});
  }
  function contextChangedPaths(before:ResearchContextDocument,after:ResearchContextDocument):string[]{
    const clean=(value:ResearchContextDocument)=>{const copy=structuredClone(value);delete (copy.context as unknown as Record<string,unknown>).version;delete (copy.context as unknown as Record<string,unknown>).updatedAt;delete (copy.context as unknown as Record<string,unknown>).revisionHistory;return copy;};
    return changedInputPaths(clean(before),clean(after),sameValue);
  }
  function queueContextEdit(document:ResearchContextDocument,groupId:string,input?:LiveInputReceipt<string>):Promise<void>{
    document=structuredClone(document);
    const resumed=resumedContext.current;if(!input&&resumed&&resumed.session===draftSession&&resumed.id===document.context.id){
      if(resumed.incoming===undefined){if(sameValue(contextChangedPaths(resumed.latest,document),resumed.paths))resumed.incoming=groupId;else resumedContext.current=undefined;}
      if(resumedContext.current===resumed&&resumed.incoming===groupId)groupId=resumed.groupId;else resumedContext.current=undefined;
    }else if(resumed)resumedContext.current=undefined;
    let group=liveContextGroups.current.get(groupId);
    if(!group){
      group={session:draftSession,committed:false};
      if(input)liveInputs.current.bindFocus(input.groupId,liveContextGroups.current,groupId,group);
      else liveContextGroups.current.set(groupId,group);
    }
    const captured=group;setLivePending(count=>count+1);
    const prior=liveQueue.current;let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;if(input)liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`专题输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{if(!input)await prior;
      await new Promise(resolve=>setTimeout(resolve,0));const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择专题');
      const existing=current.contexts?.find(item=>item.context.id===document.context.id);if(!existing)throw Error('专题已不存在');
      let historyId=captured.historyId??groupId;
      if(captured.committed&&!await projectService.canCancelGroup(historyId)){captured.base=undefined;captured.version=undefined;captured.at=undefined;captured.committed=false;historyId=crypto.randomUUID();captured.historyId=historyId;
        if(input)liveInputs.current.bindFocus(input.groupId,liveContextGroups.current,historyId,captured);
        else liveContextGroups.current.set(historyId,captured);
      }
      if(!captured.base){captured.base=structuredClone(existing);captured.at=new Date().toISOString();captured.version=Math.max(existing.context.version,...(current.contextVersions??[]).filter(item=>item.context.id===document.context.id).map(item=>item.context.version))+1;}
      if(existing.context.version!==(captured.committed?captured.version:captured.base.context.version))throw Error('专题已变化，请重新选择后编辑');
      const original=structuredClone(captured.base);
      const normalize=(value:ResearchContextDocument)=>{value.context.version=original.context.version;value.context.updatedAt=original.context.updatedAt;value.context.createdAt=original.context.createdAt;value.context.revisionHistory=structuredClone(original.context.revisionHistory);return value;};
      const submitted=normalize(structuredClone(document)),previous=input?.previous?normalize(JSON.parse(input.previous) as ResearchContextDocument):undefined;
      const candidate=previous?mergeLiveInput(previous,submitted,normalize(structuredClone(existing)),sameValue) as ResearchContextDocument:submitted;
      if(sameValue(normalize(structuredClone(candidate)),original,true)){
        projectService.requireResolvedGroupForRevert(historyId);
        if(captured.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input);captured.committed=false;}if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;
      }
      if(sameValue(normalize(structuredClone(candidate)),normalize(structuredClone(existing)),true)){projectService.requireResolvedGroupForRevert(historyId);if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;}
      Object.assign(candidate.context,{version:captured.version,updatedAt:captured.at,createdAt:original.context.createdAt,
        revisionHistory:[...original.context.revisionHistory,{revision:captured.version,author:candidate.context.author,at:captured.at,summary:'编辑研究语境',ops:1}]});
      const encoded=JSON.parse(JSON.stringify(candidate)) as ResearchContextDocument;
      const proposed=contextSaveProposal(current,encoded);
      const plan=await projectService.previewContext({kind:'save',proposed},historyId,undefined,publishingInput(current,input));
      if(plan.unchanged){if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();return;}
      if(latestWorkspace.current!==current)throw Error('工作区已变化，请保留输入。');
      await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[{type:'context.upsert',document:encoded,expectedVersion:original.context.version}]},undefined,undefined,undefined,input,undefined,()=>projectService.commitContext(plan));captured.committed=true;if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();
    }catch(error){report(error);throw error;}};
    const result=input?liveInputs.current.schedule(input,execute,report):execute();
    liveQueue.current=result.catch(report).finally(()=>setLivePending(count=>count-1));
    return result;
  }
  function beginRelationField(field:FieldDefinition){
    if(!editingRelation)return;
    liveRelationGroup.current={id:crypto.randomUUID(),session:draftSession,relationId:editingRelation.id,fieldId:field.id,composing:false};
  }
  function queueRelationField(field:FieldDefinition,raw:string,discrete=false,retry?:LiveInputReceipt<string>){
    if(!editingRelation)return;
    let group=retry?{id:retry.groupId,session:retry.target.session,relationId:retry.target.path[0] as string,fieldId:field.id,composing:false}:liveRelationGroup.current;
    if(discrete||!group||group.session!==draftSession||group.relationId!==editingRelation.id||group.fieldId!==field.id){
      group={id:crypto.randomUUID(),session:draftSession,relationId:editingRelation.id,fieldId:field.id,composing:false};
      if(!discrete)liveRelationGroup.current=group;
    }
    const captured=group,invalidKey=JSON.stringify([captured.session,captured.relationId,field.id]);
    const input=retry??invalidRelationValues.current.accept(invalidKey,captured.id,raw,captured.composing);
    if(discrete)liveInputs.current.close(input.groupId);
    const acceptedRelation=acceptedGraph()?.relations.get(captured.relationId);if(acceptedRelation)liveInputs.current.rememberBaseline(input,acceptedRelation);
    setRelationValues(previous=>({...previous,[field.id]:raw}));touchEditorDraft();
    if(captured.composing)return;
    try{const current=acceptedRelation;if(current&&(!field.required||!!raw.trim())&&discardUnpublishedRevert(input,'relation',captured.relationId,field.id,parseFieldValue(field,raw),ownField(current.fields,field.id)))return;}catch{/* Invalid intermediate input remains visible. */}
    setLivePending(count=>count+1);
    let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{
      const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择关系');
      const {snapshot:graph,schema}=editorData(current);
      const relation=graph.relations.get(captured.relationId);if(!relation)throw Error('关系已不存在');
      const value=parseLiveField(field,raw);rebaseFollowingFocus(input,ownField(relation.fields,field.id),value,previous=>parseLiveField(field,previous),previous=>{const fields={...relation.fields};if(previous===undefined)delete fields[field.id];else fields[field.id]=previous;return !schema.validateRelation({...relation,fields},graph.records,{allowIncomplete:true}).errors.some(error=>error.startsWith(`${field.id}:`));});
      const base=await currentInputBaseline(input,relation),group=liveInputs.current.group(input.groupId)!;
      if(!group.committed&&!sameValue(ownField(relation.fields,field.id),ownField(base.fields,field.id))&&!sameValue(ownField(relation.fields,field.id),value))throw Error('输入字段已被修改，请保留输入并检查冲突。');
      const candidateFields={...relation.fields};if(value===undefined)delete candidateFields[field.id];else candidateFields[field.id]=value;
      const errors=schema.validateRelation({...relation,fields:candidateFields},graph.records,{allowIncomplete:true}).errors.filter(error=>error.startsWith(`${field.id}:`));if(errors.length)throw new LiveInputValidationError('输入不符合字段约束。');
      if(sameValue(value,ownField(base.fields,field.id))){projectService.requireResolvedEditForRevert([{kind:'relation',id:captured.relationId,field:field.id}]);if(group.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:group.historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input);liveInputs.current.markCommitted(input.groupId,false);}else liveInputs.current.discardEarlier(input);}
      else if(!sameValue(ownField(relation.fields,field.id),value)){
        await publishFieldInput(current,input,{groupId:group.historyId,edits:[{kind:'relation',id:relation.id,typeId:relation.typeId,field:field.id,definition:field,...(value===undefined?{op:'remove' as const}:{op:'set' as const,value})}]});liveInputs.current.markCommitted(input.groupId,true);
      }
      liveInputs.current.settle(input,'applied');refreshLiveInputs();setNotice('');
    }catch(error){report(error);throw error;}};
    scheduleField(input,!retry&&!discrete,execute,report);
  }
  function changeRecordValues(next:Record<string,string>){
    const baseline=recordDraftTarget?.values??{};
    const changed=[...new Set([...Object.keys(baseline),...Object.keys(next)])].some(key=>(baseline[key]??'')!==(next[key]??''));
    setValues(next);touchEditorDraft();editorDraftDirtyBaseRef.current=changed;syncEditorDraftDirty();setEditorDraftDirty(changed);
  }
  const [activeRelationRole,setActiveRelationRole]=useState<string|null>(null);
  const [relationError,setRelationError]=useState('');
  const [relationParticipantNotice,setRelationParticipantNotice]=useState('');
  const [authoringLayerId,setAuthoringLayerId]=useState('');
  const [recordCreationLayer,setRecordCreationLayer]=useState<{scope:string;id:string}>();
  const [relationDisplayChoices,setRelationDisplayChoices]=useState<Record<string,string>>({});
  const [semanticDraft,setSemanticDraft]=useState<SemanticDraft & {workspace:Workspace;choice?:RelationChoiceState}>();
  const [relationChoice,setRelationChoice]=useState<RelationChoiceState>();
  const [relationChoiceBusy,setRelationChoiceBusy]=useState(false),relationChoiceBusyRef=useRef(false);
  const relationChoiceGeneration=useRef(0);
  function invalidateRelationChoice(){relationChoiceGeneration.current++;setRelationChoice(undefined);}
  function cancelPendingCanvasLink(){
    invalidateRelationChoice();setCanvasTypeChoice(undefined);setCanvasLinkRetry(undefined);setCanvasLinkReveal(undefined);
    canvasTypeRun.current=undefined;canvasTypeBusyRef.current=false;setCanvasTypeBusy(false);
    canvasTargetRun.current=undefined;setCanvasTargetChecking(false);
  }
  function resetCanvasLink(exit:boolean){
    if(writingWorkspace.current||relationChoiceBusyRef.current)return;
    cancelPendingCanvasLink();
    setCanvasLinkStart(undefined);
    if(exit){
      setCanvasLinkMode(false);setCanvasLinkCompletion(undefined);
      setNotice('已退出连线');
    }else{
      canvasSelectionRef.current=[];setCanvasSelection([]);setSearchPicked([]);
      setSelected('');setSelectedNodeRenderId(undefined);
      setNotice('');
    }
  }
  const [editingRelation,setEditingRelation]=useState<RelationEntity>();
  const editingRelationRef=useRef(editingRelation);editingRelationRef.current=editingRelation;
  const [participantReview,renderParticipantReview]=useState<ParticipantReviewState>();
  const activeParticipantReview=useRef<ParticipantReviewState|undefined>(undefined);
  function setParticipantReview(next:ParticipantReviewState|undefined){
    activeParticipantReview.current=next;
    renderParticipantReview(next);
  }
  const [savingRelation,setSavingRelation]=useState(false);
  const savingRelationRef=useRef(false);
  // A relation inspection belongs to a specific occurrence and selection.
  // Moving to a different record must not dismiss a new inspection opened in
  // that same transition (in particular, transferring from reading to edit).
  const [relationSelection,setRelationSelection]=useState<{id:string;renderId?:string;subject:string}>();
  const selectedRelationId=relationSelection?.id??'',selectedRelationRenderId=relationSelection?.renderId;
  const [relationLineChoices,setRelationLineChoices]=useState<RelationLineHit[]>([]);
  const [relationPanelSide,setRelationPanelSide]=useState<'left'|'right'>('right');
  const relationFinderSelection=useRef<{trigger:HTMLElement;focusPending:boolean}|undefined>(undefined);
  const relationInspector=useRef<HTMLDivElement>(null);
  function clearRelationSelection(){
    latestLine.current=undefined;
    setRelationSelection(undefined);setRelationLineChoices([]);
    setRemovingBranch(undefined);
    relationFinderSelection.current=undefined;
  }
  function openFinderRelation(choice:VisibleRelationChoice,trigger:HTMLElement){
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
    if(previewReading)showReadingDock('details',true);
    const branch=renderId?authoredBranchFor(renderId):undefined;
    latestLine.current=branch?{displayId:branch.displayId,branchId:branch.branchId}:undefined;
    setDeletePrompt(undefined);
    setRelationSelection(id?{id,renderId,subject:selected}:undefined);
    setRelationLineChoices([]);
  }
  function authoredBranchFor(renderId:string):ProjectedAuthoredBranch|undefined{
    const edge=projection?.edges.find(candidate=>candidate.renderId===renderId);
    return edge&&'branchId' in edge?edge as ProjectedAuthoredBranch:undefined;
  }
  function selectCanvasRelation(id:string,screenRatio:number,lines:readonly RelationLineHit[]=[]){
    adoptCanvasLayer();
    relationFinderSelection.current=undefined;
    setRelationPanelSide(screenRatio>.5?'left':'right');
    const direct=!previewReading&&sharedDirectHit(lines,authoredBranchFor,id=>{
      const relation=snapshot?.relations.get(id);
      return !!relation&&!!directPair(relation);
    });
    if(direct&&ws){
      openRelationLine(direct.relationId,relationDisplayRenderId(ws.view.id,direct.displayId));
      return;
    }
    // Reading opens a whole occurrence. Only the editor needs a choice
    // between individual roles at a junction of the same occurrence.
    const byChoice=new Map<string,RelationLineHit>();
    for(const line of lines){
      const branch=authoredBranchFor(line.renderId);
      const key=branch&&chooseByDisplay(line.relationId)?JSON.stringify([line.relationId,branch.displayId]):branch?.renderId??line.relationId;
      if(!byChoice.has(key))byChoice.set(key,line);
    }
    const choices=[...byChoice.values()];
    if(choices.length>1){
      if(previewReading)showReadingDock('details',true);
      clearRelationSelection();setRelationLineChoices(choices);
    }else{
      const branch=choices[0]?authoredBranchFor(choices[0].renderId):undefined;
      const whole=previewReading&&ws&&branch&&lines.length>1;
      openRelationLine(id,whole?relationDisplayRenderId(ws.view.id,branch.displayId):branch?.renderId);
    }
  }
  function changeMode(next:Mode,discardDraft=false,after?:ModeContinuation,afterLive=false){
    const restoring=restoringContext.current;
    if(restoring){
      if(after){setNotice('正在完成专题恢复，请稍后再操作。');return;}
      if(restoring.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&contextRestoreTarget.current===restoring.target)
        setQueuedRestoreChoice({session:restoring.session,target:restoring.target,kind:'mode',id:next,ready:false});
      else setNotice('项目或专题已变化，请重新选择工作模式。');
      return;
    }
    if(queuedRestoreChoice)setQueuedRestoreChoice(undefined);
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    if(!afterLive&&livePendingRef.current){const session=draftSession,viewId=ws?.view.id,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current)&&modeRef.current===sourceMode)changeModeRef.current?.(next,discardDraft,after,true);});return;}
    if(relationChoiceBusyRef.current)return;
    // A clean layer inspector can give way to the record form. Do not
    // discard a pending name or a reference that has not been placed.
    const blockedLayer=layerEditorOpen&&(layerHistoryDraft||next!=='record');
    if(!ws||projectPreparing||projectReadOnly&&next!=='explore'||canvasCreateDraft||blockedLayer||stylePanelOpen||nodeStyleOpen||copyPanelOpen||savingRelationRef.current||
      layerWorkspaceMode==='preview'&&next!=='explore')return;
    invalidateRelationChoice();
    const onlyTrackedPin=modeRef.current==='context'&&!contextContentDirtyRef.current&&liveInputs.current.pending(draftSession).some(item=>item.target.kind==='context-pin'&&item.target.path[1]===(contextDraftTarget??contextId));
    const switchingTarget=typeof after==='object';
    if((next!==mode||switchingTarget)&&!discardDraft&&(editorDraftDirtyRef.current||positionHistoryDraft&&!hasActiveCoordinateInput()||!onlyTrackedPin&&(contextHistoryDraft||contextDraftDirtyRef.current))){
      const owner:EditorDraftOwner=mode==='position'?positionOwner:mode==='context'?{kind:'context',session:draftSession,contextId:contextDraftTarget??contextId}:mode==='record'?{kind:'record',session:draftSession,recordId:recordDraftTarget?.record.id}:{kind:'other',session:draftSession};
      const session=draftSession,viewId=ws.view.id,selection=selectedRecordRef.current,sourceMode=modeRef.current,draftRevision=draftClock.current;
      requestDraftAction(owner,true,switchingTarget?'target':next==='explore'?'close':'mode',()=>{if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||selectedRecordRef.current!==selection||modeRef.current!==sourceMode||draftClock.current!==draftRevision){setNotice('项目、视图或输入已变化，请重新操作。');return;}changeModeRef.current?.(next,true,after,true);});return;
    }
    if(discardDraft){
      if(modeRef.current==='context'&&!historyOutcome){
        const target=contextDraftTarget??contextId;
        for(const key of contextInputs.current.keys()){
          const [session,id]=JSON.parse(key) as string[];
          if(session===draftSession&&id===target)contextInputs.current.delete(key);
        }
        for(const key of pinInputs.current.keys()){
          const [session,,id]=JSON.parse(key) as string[];
          if(session===draftSession&&id===target)pinInputs.current.delete(key);
        }
        reportContextDraft(false);refreshLiveInputs();
      }
      discardEditorDraft();setPositionHistoryDraft(false);
    }
    if(layerEditorOpen)setLayerEditor(undefined);
    if(next!=='explore')setProjectPanelOpen(false);
    setRecordCreationLayer(undefined);
    cancelPendingCanvasLink();setCanvasLinkMode(false);setCanvasLinkStart(undefined);
    setCanvasMoveMode(false);dragQueue.cancel();
    setCanvasCreateMode(false);setCanvasCreateDraft(undefined);
    clearRelationSelection();
    setDeletePrompt(undefined);
    if(next!=='relation')setActiveRelationRole(null);
    if(next!=='relation')setCanvasLinkCompletion(undefined);
    if(next!=='position'){setPlacingPosition(false);setPositionDisplayId(undefined);}
    setMode(next);
    if(switchingTarget)after.select();else after?.();
  }
  changeModeRef.current=changeMode;
  const [typeTarget,setTypeTarget]=useState<'record'|'relation'>('record');
  function editTypes(target:'record'|'relation'){
    if(mode==='schema'&&typeTarget===target){editors.showSelection();return;}
    // A change of type family owns a new form, even inside schema mode.
    changeMode('schema',false,{select:()=>{setTypeTarget(target);chooseSchemaTarget('');}});
  }
  const [schemaTargetId,setSchemaTargetId]=useState(''),[newLabel,setNewLabel]=useState('');
  const [recordTypeFields,setRecordTypeFields]=useState<EditableField[]>(defaultRecordTypeFields);
  const [migrationDefaults,setMigrationDefaults]=useState<Record<string,string>>({});
  const [confirmSchemaDrop,setConfirmSchemaDrop]=useState(false);
  const [suppressSchemaReminder,setSuppressSchemaReminder]=useState(false);
  const schemaReview=useRef<{workspace:Workspace;key:string;typeId:string;draftRevision:number}|undefined>(undefined);
  const [sourceTitle,setSourceTitle]=useState(''),[sourceUri,setSourceUri]=useState(''),[sourceText,setSourceText]=useState('');
  const [recentSource,setRecentSource]=useState<{session:string;id:string}>();
  const newSourceOpen=recentSource?.session===draftSession?recentSource.id:undefined;
  const sourceComposer=useRef<HTMLDetailsElement>(null);
  const catalogEntry=useRef<HTMLDetailsElement>(null);
  const sourceFileRead=useRef(0);
  const [sourceFile,setSourceFile]=useState<SourceFileState>();
  const [editingSource,setEditingSource]=useState<{id:string;locator:'url'|'uri'|'archive_id'}>();
  useLayoutEffect(()=>{
    const form=sourceComposer.current;
    if(mode==='source'&&form&&editingSource?.id){
      form.open=true;
      if(catalogEntry.current)catalogEntry.current.open=true;
      form.scrollIntoView({block:'nearest'});
    }
  },[mode,editingSource]);
  const editingSourceRef=useRef(editingSource);editingSourceRef.current=editingSource;
  function beginSourceField(field:'title'|'url'|'uri'|'archive_id'){
    if(editingSource)liveSourceGroup.current={id:crypto.randomUUID(),session:draftSession,sourceId:editingSource.id,field,composing:false};
  }
  function queueSourceField(field:'title'|'url'|'uri'|'archive_id',raw:string,retry?:LiveInputReceipt<string>){
    if(field==='title')setSourceTitle(raw);else setSourceUri(raw);
    if(!editingSource)return;
    let group=retry?{id:retry.groupId,session:retry.target.session,sourceId:retry.target.path[0] as string,field,composing:false}:liveSourceGroup.current;
    if(!group||group.session!==draftSession||group.sourceId!==editingSource.id||group.field!==field){
      group={id:crypto.randomUUID(),session:draftSession,sourceId:editingSource.id,field,composing:false};liveSourceGroup.current=group;
    }
    const captured=group,key=JSON.stringify([captured.session,captured.sourceId,field]);touchEditorDraft();
    const input=retry??invalidSourceValues.current.accept(key,captured.id,raw,captured.composing);
    const acceptedSource=acceptedGraph()?.sources.get(captured.sourceId);if(acceptedSource)liveInputs.current.rememberBaseline(input,acceptedSource);
    if(captured.composing)return;
    const currentSource=acceptedSource;
    if(currentSource&&(field!=='title'||!!raw.trim())&&discardUnpublishedRevert(input,'source',captured.sourceId,field,raw,String(currentSource[field]??'')))return;
    setLivePending(count=>count+1);
    let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;liveFailures.current++;liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed');refreshLiveInputs();setNotice(editFailureMessage(error,`来源输入尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{
      const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已切换，请重新选择来源');
      const source=editorData(current).snapshot.sources.get(captured.sourceId);if(!source)throw Error('来源已不存在');
      if(field==='title'&&!raw.trim())throw new LiveInputValidationError('来源标题不能为空');
      rebaseFollowingFocus(input,String(source[field]??''),raw,previous=>previous,previous=>field!=='title'||typeof previous==='string'&&!!previous.trim());
      const base=await currentInputBaseline(input,source),group=liveInputs.current.group(input.groupId)!;
      const initial=String(base[field]??'');
      if(!group.committed&&!sameValue(String(source[field]??''),initial)&&!sameValue(String(source[field]??''),raw))throw Error('输入字段已被修改，请保留输入并检查冲突。');
      if(raw===initial){projectService.requireResolvedEditForRevert([{kind:'source',id:captured.sourceId,field}]);if(group.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:group.historyId,cancelGroup:true,operations:[]},undefined,undefined,undefined,input);liveInputs.current.markCommitted(input.groupId,false);}else liveInputs.current.discardEarlier(input);}
      else if(source[field]!==raw){await publishFieldInput(current,input,{groupId:group.historyId,edits:[{kind:'source',id:source.id,field,op:'set',value:raw}]});liveInputs.current.markCommitted(input.groupId,true);}
      liveInputs.current.settle(input,'applied');refreshLiveInputs();setNotice('');
    }catch(error){report(error);throw error;}};
    scheduleField(input,!retry,execute,report);
  }
  const [search,setSearch]=useState('');
  const lookupOrigin=useRef<{viewScope:string;renderId?:string;dock:ReadingDock}|undefined>(undefined);
  const [message,publishMessage]=useState<{workspace:string;text:string;transient:boolean}>();
  const setNotice=useCallback((text:string,kind:'confirmation'|'persistent'='persistent')=>{
    publishMessage(text?{workspace:cacheKeyRef.current,text,transient:kind==='confirmation'}:undefined);
  },[]);
  const notice=message?.workspace===workspaceCacheKey?message.text:'';
  useEffect(()=>{
    // Keep instructions and failures readable. Only short confirmations expire on their own.
    if(!message?.transient||message.workspace!==workspaceCacheKey)return;
    const dismiss=()=>publishMessage(current=>current===message?undefined:current);
    const timeout=window.setTimeout(dismiss,4000);
    window.addEventListener('pointerdown',dismiss,true);
    window.addEventListener('keydown',dismiss,true);
    return ()=>{
      window.clearTimeout(timeout);
      window.removeEventListener('pointerdown',dismiss,true);
      window.removeEventListener('keydown',dismiss,true);
    };
  },[message,workspaceCacheKey]);
  const currentSearch=useRef(search);currentSearch.current=search;
  const [startupError,setStartupError]=useState('');
  const [pendingSearchEnter,setPendingSearchEnter]=useState<{query:string;session:string;viewId:string;recordId:string;intent:number;displayIds?:string[];requireUnique?:boolean}>();
  const [reveal,setReveal]=useState<TemporaryReveal>();
  const pendingRevealRestore=useRef<TemporaryReveal|undefined>(undefined);
  const pendingRevealFocus=useRef<string|undefined>(undefined);
  const sourceImport=useRef<HTMLTextAreaElement>(null);
  const fileInput=useRef<HTMLInputElement>(null);
  const semanticTier=ws?.presentation.fieldRoles.tier,semanticScope=ws?.presentation.fieldRoles.scope;
  const projector=useMemo(()=>{
    const raw=(ws?.view.semanticProjection as SemanticConfig|undefined)??{granularityField:legacyPresentation.fieldRoles.tier,overviewTiers:['macro'],rules:[{id:'overview',enterZoom:0,exitZoom:0,allowedTiers:['macro']}],portalLinks:{}};
    return new SemanticProjector(semanticTier?{...raw,fieldRoles:{tier:semanticTier,scope:semanticScope||undefined}}:raw);
  },[ws?.view,semanticTier,semanticScope]);
  // SemanticProjector keeps hysteresis and bundle state. A temporary visit must not change the original.
  const previewProjector=useMemo(()=>new SemanticProjector(projector.config),[projector,!!reveal]);
  const importedDuringStartup=useRef(false);
  function saveScopedWorkspace(current:Workspace,key=cacheKeyRef.current):Promise<void>{
    if(current!==latestWorkspace.current) return Promise.reject(Error('工作区已变化，请重新操作'));
    return projectService.syncCurrent(key);
  }
  function restoreReadingPick(scope:string,data:Workspace,reading:ReadingScope,focus:{displayId:string;recordId:string}|undefined,selection:CanvasSelectionItem[]){
    const selected=selection.at(-1),renderId=selected?.renderId,inspected=inspectAuthoredDisplay(data.view);
    if(!focus||!renderId||inspected.status!=='authored'||!workspaceHas(data,'records',focus.recordId))return;
    const config=inspected.config;
    if(!config.nodeDisplays.some(n=>n.id===focus.displayId&&n.entityId===focus.recordId))return;
    const graph=editorData(data);
    const routes=authoredReadingRoutes({config,viewId:data.view.id,nodeDisplayId:focus.displayId,graph:graph.snapshot,schema:graph.schema,allowIncompleteRelations:true});
    const held=planPreviewReading({config,viewId:data.view.id,scope:reading,selectedDisplayId:focus.displayId,routes});
    if(held.subjectDisplayId&&[...held.localRenderIds,...held.targetRenderIds].includes(renderId))
      setPick({view:scope,scope:reading,selection,held,intent:{renderId,center:false,layout:held.scope==='focus'?readingContextOf(held):undefined}});
  }
  async function adoptRemoteProject(client:ProjectClient,snapshot:RemoteProjectSnapshot,name:string,entry:'open-file'|'edit'|'resume'='edit',expected?:import('./project-service').ProjectChoice){
    const initial=await projectService.bindRemote(client,snapshot,name,expected),key=`remote:${client.sessionId}`;
    const place=entry==='resume'&&!snapshot.readOnly&&!client.pending()&&!checkpointTarget.current
      ?readWorkLocation(client.sessionId,initial,id=>workspaceHas(initial,'records',id)):undefined;
    const data=place?selectWorkspaceView(initial,place.viewId):initial;
    const blockedCheckpoint=snapshot.readOnly&&checkpointTarget.current?.sessionId===client.sessionId;
    setReadonlyCheckpointNotice(blockedCheckpoint?client.sessionId:undefined);
    if(blockedCheckpoint)checkpointTarget.current=undefined;
    const restored:WritingWindow[]=snapshot.readOnly?[]:readPinnedWindows(client.sessionId).flatMap(pin=>{
      const view=data.viewEditors.find(item=>item.view.id===pin.viewId)?.view;
      const config=view&&inspectAuthoredDisplay(view);
      const display=config?.status==='authored'&&config.config.nodeDisplays.find(node=>node.id===pin.displayId);
      const record=display&&workspaceRecord(data,display.entityId);
      if(!display||!record)return [];
      return [{id:crypto.randomUUID(),placement:pin.placement,frame:pin.frame,dirty:false,
        session:{scope:JSON.stringify([key,client.sessionId,data.id,pin.viewId]),viewId:pin.viewId,
          parentId:display.id,layerId:display.layerId,record,title:getName(record,data.presentation)||'未命名记录',revision:revisionClock.current}}];
    });
    restoredPinsSession.current=snapshot.readOnly?undefined:client.sessionId;
    layout.restore(restoredPinsSession.current);
    editors.restore(restored);
    cacheKeyRef.current=key;setWorkspaceCacheKey(key);setProjectSessionId(client.sessionId);
    setProjectReadOnly(snapshot.readOnly);
    importedDuringStartup.current=true;setWs(data);
    clearEditorDraft();clearLiteratureDrafts();setMode('explore');setLayerEditor(undefined);setStylePanelOpen(false);setNodeStyleOpen(false);setCopyDisplayIds(undefined);
    setCanvasLinkMode(false);setCanvasMoveMode(false);setCanvasCreateMode(false);setCanvasCreateDraft(undefined);setDeletePrompt(undefined);
    setActiveRelationRole(null);setEditingRelation(undefined);setRelRoles({});setRelationValues({});loadSource('');
    clearRelationSelection();setSearch('');setContextId('');setContextView(undefined);setUnitScope(undefined);setUnitTrail([]);setEntryAnchor('');
    setExpandedSummary(undefined);setLayerVisits([]);setPick(undefined);setRouteReveal(undefined);setEditingReveal(undefined);setReveal(undefined);setZoom(.62);layerCameraCache.current.clear();
    pendingAuthoringLayerFocus.current=undefined;pendingLayerFocus.current=undefined;pendingLayerReturn.current=undefined;
    const scope=workspaceViewScope(key,client.sessionId,data);
    pendingWorkCamera.current=place?.camera?{viewScope:scope,reading:place.reading,camera:place.camera}:undefined;
    const node=place?.node,renderId=node&&nodeDisplayRenderId(data.view.id,node.id);
    const selection=node&&renderId?[{recordId:node.entityId,nodeDisplayId:node.id,renderId}]:[];
    const other=place?.readingResume?.comparison;
    const line=place?.line;
    setDockTab(place?.readingState?.dockTab??'layers');
    if(line&&!other&&data.editor.snapshot.relations.has(line.relationId))setRelationSelection({
      id:line.relationId,renderId:relationDisplayRenderId(data.view.id,line.id),subject:node?.entityId??'',
    });
    pendingComparison.current=other&&renderId?{scope,primary:renderId,other}:undefined;
    if(place?.readingResume&&place.reading){
      const visits:LayerVisit[]=[];
      for(const v of place.readingResume.visits){
        const visitScope=workspaceViewScope(key,client.sessionId,data,v.viewId),visitRender=v.displayId&&nodeDisplayRenderId(v.viewId,v.displayId);
        const frame:VisitFrame={viewId:v.viewId,viewScope:visitScope,recordId:v.recordId,renderId:visitRender,layerId:v.layerId,
          selection:visitRender?[{recordId:v.recordId,nodeDisplayId:v.displayId,renderId:visitRender}]:[],searchPicked:[],camera:{mode:'3d',state:v.camera},
          sourceDisplayId:v.displayId,focus:v.focus,dock:v.dockTab?{search:'',dockTab:v.dockTab}:undefined,location:v.location,expanded:v.expanded,
          reader:{viewScope:visitScope,scope:v.scope,layerId:v.layerId,fromFile:true,hierarchy:v.hierarchy,details:v.details}};
        visits.push(v.kind==='route'?{...frame,kind:'route',direction:v.direction!,landingDisplayId:v.landingDisplayId!}:{...frame,kind:v.kind});
      }
      setLayerVisits(visits);
      restoreReadingPick(scope,data,place.reading,place.readingResume.focus,selection);
    }
    pendingResumeFocus.current=entry==='resume'&&node&&renderId&&!place?.reading&&!snapshot.readOnly&&!client.pending()&&!blockedCheckpoint?
      {scope,session:client.sessionId,viewId:data.view.id,recordId:node.entityId,displayId:node.id,layerId:node.layerId,renderId}:undefined;
    if(!pendingResumeFocus.current)resumeFocusGuard.current?.dispose();
    canvasSelectionScope.current=scope;canvasSelectionRef.current=selection;setCanvasSelection(selection);
    setSelected(node?.entityId??'');setSelectedNodeRenderId(renderId);setRecordDraftTarget(undefined);setPositionHistoryDraft(false);
    if(client.pending())setHistoryOutcome({session:JSON.stringify([key,client.sessionId]),message:new ProjectEditOutcomeError('unknown').message});else setHistoryOutcome(undefined);
    setTypeId(data.editor.schema.listRecordTypes()[0]?.id??'');
    setRelationType(data.editor.schema.toJSON().relationTypes[0]?.id??'');
    const url=new URL(window.location.href);url.search='';url.searchParams.set('project-session',client.sessionId);window.history.replaceState(null,'',url);
    const first=entry==='open-file'?openingReadingLayer(data.view,data.editor.snapshot):undefined;
    // Layer IDs can recur in a copy. Only a location from the incoming
    // session may override the new view's default visible layer.
    const layerId=place?.readingState?.layerId??node?.layerId??first;
    setAuthoringLayerId(layerId??'');
    if(first||place?.reading){
      previewEditSnapshot.current=undefined;
      setPreviewReading({viewScope:scope,layerId,scope:place?.reading??'pyramid',
        fromFile:true,hierarchy:place?.readingState?.hierarchy??false,details:place?.readingState?.details??!!node});
      setLayerWorkspaceMode('preview');
    }else if(node&&!place?.camera){
      pendingAuthoringLayerFocus.current={viewScope:scope,layerId:node.layerId,
        plan:{kind:'node',nodeDisplayId:node.id}};
    }
    setStartPage(false);
  }
  useEffect(()=>{
    let active=true;
    async function initialize(){
      try{
        if(startPage)return;
        const remoteId=new URL(window.location.href).searchParams.get('project-session');
        if(remoteId){
          const {client,snapshot}=await ProjectClient.resume(remoteId);
          if(active)await adoptRemoteProject(client,snapshot,snapshot.name,'resume');
          return;
        }
        throw Error('项目会话不可用，请从首页打开项目文件或新建项目。');
      }catch(error){
        if(active)setStartupError(error instanceof Error?error.message:String(error));
      }
    }
    void initialize();
    return ()=>{active=false};
  },[]);
  const writingWorkspace=useRef(false);
  const autoSaveTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const [readPanel]=useState(createPanelReader);
  const panelData=ws?readPanel(ws.editor):undefined;
  const wsSnapshot=panelData?.snapshot;
  function editorData(current:Workspace){return readPanel(current.editor);}
  function acceptedGraph(){
    const current=latestWorkspace.current;
    return current&&editorData(current).snapshot;
  }
  const authoredView=useMemo(()=>ws?inspectAuthoredDisplay(ws.view):undefined,[ws?.view]);
  const authoredConfig=authoredView?.status==='authored'?authoredView.config:undefined;
  const authoringLayer=authoredConfig?.layers.find(layer=>layer.id===authoringLayerId)??
    authoredConfig?.layers.find(layer=>layer.visible)??authoredConfig?.layers[0];
  const autoCanvasCreation=canvasCreateMode&&!!authoringLayer&&authoredLayerLayoutMode(authoringLayer,
    authoredConfig?.nodeDisplays.filter(node=>node.layerId===authoringLayer.id))==='auto';
  const [manageViews,setManageViews]=useState(false);
  const availableViews=useMemo(()=>ws?.viewEditors.map(editor=>editor.view)??[],[ws]);
  const selectedViewId=queuedRestoreChoice?.session===draftSession&&queuedRestoreChoice.kind==='view'?queuedRestoreChoice.id:ws?.view.id;
  const projectViews=readExchange(ws?.exchangeState)?.views;
  const appearances=useMemo(()=>recordAppearances(projectViews?.map(readAuthoredDisplay)??[]),[projectViews]);
  const selectedViewIndex=availableViews.findIndex(view=>view.id===selectedViewId);
  const readerViews=useMemo(()=>previewReading&&wsSnapshot?readingViews(availableViews,wsSnapshot,selected):[],
    [!!previewReading,availableViews,wsSnapshot,selected]);
  const viewScopeId=ws?workspaceViewScope(workspaceCacheKey,projectSessionId,ws):undefined;
  useEffect(()=>{
    if(!projectSessionId||projectReadOnly||restoredPinsSession.current!==projectSessionId||workspaceCacheKey!==`remote:${projectSessionId}`)return;
    writePinnedWindows(projectSessionId,editors.pinned.flatMap(item=>item.session.parentId?
      [{viewId:item.session.viewId,displayId:item.session.parentId,placement:item.placement as 'floating'|'docked'|'folded',frame:item.frame}]:[]));
  },[projectSessionId,projectReadOnly,workspaceCacheKey,editors.windows]);
  useEffect(()=>{
    if(!previewReading||previewReading.viewScope===viewScopeId)return;
    lookupOrigin.current=undefined;
    setPendingSearchEnter(undefined);
    previewEditSnapshot.current=undefined;
    pendingLayerFocus.current=undefined;
    pendingLayerReturn.current=undefined;
    setLayerWorkspaceMode('edit');
    setPreviewReading(undefined);
    setLayerVisits([]);
    setFocusContextRenderIds(undefined);
  },[viewScopeId,previewReading]);
  const batchPositionScope=JSON.stringify([draftSession,ws?.view.id,canvasSelection.map(item=>[item.recordId,item.nodeDisplayId,item.renderId])]);
  useEffect(()=>{
    batchPositionGroup.current=undefined;
    const offset=(axis:'x'|'y')=>ws?batchPositionDrafts.current.get(batchPositionDraftKey(draftSession,ws.view.id,canvasSelection,axis))??'':'';
    const x=offset('x'),y=offset('y');
    if(x!==batchOffsetX)setBatchOffsetX(x);
    if(y!==batchOffsetY)setBatchOffsetY(y);
  },[batchPositionScope]);
  useEffect(()=>{setActiveBatch(undefined);setBatchFieldKeys([]);searchBatchGroup.current=undefined;},[viewScopeId]);
  useEffect(()=>{setBatchFieldKeys([]);},[search]);
  useEffect(()=>{
    if(!activeBatch)return;
    const ids=new Set(canvasSelection.filter(item=>item.renderId&&searchPicked.includes(item.renderId)).map(item=>item.recordId));
    if(activeBatch.session!==draftSession||activeBatch.viewId!==ws?.view.id||activeBatch.query!==search||
      activeBatch.options.some(option=>option.recordIds.some(id=>!ids.has(id)))){setActiveBatch(undefined);searchBatchGroup.current=undefined;setBatchFieldKeys([]);}
  },[activeBatch,canvasSelection,searchPicked,search,draftSession,ws?.view.id]);
  useEffect(()=>{
    if(cutPanelOpen&&cutMark&&ws?.view.id!==cutPreviewView.current){
      try{projectService.cancelCutPreview();}catch{/* A pending preview will be rejected by its session checks. */}
      cutPreviewSelection.current=undefined;setCutPanelOpen(false);setNotice('视图已变化，请重新选择粘贴位置并预览。');
    }
  },[cutPanelOpen,cutMark,ws?.view.id,projectService]);
  const authoringLayerRef=useRef<string|undefined>(undefined);authoringLayerRef.current=authoringLayer?.id;
  const exitCanvasCreation=useCallback(()=>{
    setCanvasCreateMode(false);
    setNotice('已退出画布建点','confirmation');
  },[setNotice]);
  useEffect(()=>{
    if(!canvasCreateMode||canvasCreateDraft)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!event.isComposing&&!event.defaultPrevented)exitCanvasCreation();
    };
    window.addEventListener('keydown',cancel);return()=>window.removeEventListener('keydown',cancel);
  },[canvasCreateMode,canvasCreateDraft,exitCanvasCreation]);
  useEffect(()=>{
    if(!canvasLinkMode)return;
    const cancel=(event:KeyboardEvent)=>{
      const target=event.target;
      if(event.key==='Escape'&&!event.isComposing&&!event.defaultPrevented&&!(target instanceof HTMLElement&&target.closest('input,textarea,select,[contenteditable="true"]')))resetCanvasLink(true);
    };
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[canvasLinkMode]);
  useEffect(()=>{
    if(!canvasTypeLocked)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.isComposing||event.defaultPrevented)return;
      event.preventDefault();event.stopImmediatePropagation();
      if(canvasTypeBusyRef.current)return;
      setCanvasTypeChoice(undefined);setCanvasLinkReveal(undefined);setNotice('已取消类型选择，可继续选择终点。');
    };
    window.addEventListener('keydown',cancel,true);return()=>window.removeEventListener('keydown',cancel,true);
  },[canvasTypeLocked]);
  useEffect(()=>{
    if(!relationChoice||semanticDraft)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key!=='Escape')return;
      event.preventDefault();event.stopImmediatePropagation();
      if(relationChoiceBusyRef.current)return;
      invalidateRelationChoice();
      if(relationChoice.canvas){setCanvasLinkReveal(undefined);setNotice('已取消关系选择，可继续选择终点。');}
    };
    window.addEventListener('keydown',cancel,true);return()=>window.removeEventListener('keydown',cancel,true);
  },[relationChoice,semanticDraft]);
  useEffect(()=>{
    if(!canvasMoveMode)return;
    const cancel=(event:KeyboardEvent)=>{
      if(event.key==='Escape'&&!dragQueue.active){setCanvasMoveMode(false);setNotice('已退出移动工具');}
    };
    window.addEventListener('keydown',cancel);return ()=>window.removeEventListener('keydown',cancel);
  },[canvasMoveMode]);
  useEffect(()=>{
    const current=canvasSelectionRef.current.at(-1),scopeChanged=canvasSelectionScope.current!==viewScopeId;
    canvasSelectionScope.current=viewScopeId;
    if(scopeChanged){
      setSearchPicked([]);canvasSelectionRef.current=[];setCanvasSelection([]);setSelected('');setSelectedNodeRenderId(undefined);return;
    }
    const retained=liveDisplaySelection(authoredConfig,canvasSelectionRef.current);
    if(retained.length!==canvasSelectionRef.current.length){
      canvasSelectionRef.current=retained;setCanvasSelection(retained);
      setSearchPicked(previous=>previous.filter(id=>retained.some(item=>item.renderId===id)));
      if(current?.recordId===selected&&current.renderId===selectedNodeRenderId){
        const lead=retained.at(-1);
        setSelected(lead?.recordId??'');setSelectedNodeRenderId(lead?.renderId);
        latestNodeDisplay.current=lead?.nodeDisplayId;
        return;
      }
    }
    const display=authoredConfig&&selectedNodeRenderId&&ws?authoredConfig.nodeDisplays.find(node=>node.entityId===selected&&
      JSON.stringify(['node-display',ws.view.id,node.id])===selectedNodeRenderId):undefined;
    const renderId=authoredConfig?(display?selectedNodeRenderId:undefined):selectedNodeRenderId;
    if(authoredConfig&&selectedNodeRenderId&&!display)setSelectedNodeRenderId(undefined);
    if(current?.recordId===selected&&current.renderId===renderId&&(!display||current.nodeDisplayId===display.id)||!current&&!selected)return;
    const next=selected?[{recordId:selected,...(renderId?{renderId}:{}),...(display?{nodeDisplayId:display.id}:{})}]:[];
    canvasSelectionRef.current=next;setCanvasSelection(next);
  },[selected,selectedNodeRenderId,viewScopeId,authoredConfig,canvasSelection]);
  // The disclosure belongs to a live multi-selection, not to the workspace.
  // In-progress coordinates live in the selection-keyed draft store.
  const canPositionBatch=canvasSelection.length>1&&!!authoredConfig&&mode==='explore'&&!projectReadOnly&&!layerEditorOpen&&!copyPanelOpen;
  const batchPositionOpen=canPositionBatch&&batchPositionExpanded;
  useEffect(()=>{if(!canPositionBatch)setBatchPositionOpen(false);},[canPositionBatch]);
  const revealedRouteLayer=routeReveal&&routeReveal.viewScope===viewScopeId?routeReveal.layerId:undefined;
  const wholeEditingLayerId=editingReveal&&editingReveal.viewScope===viewScopeId?editingReveal.layerId:undefined;
  const pendingReadingFocus=pendingLayerFocus.current&&pendingLayerFocus.current.viewScope===viewScopeId?pendingLayerFocus.current:undefined;
  const {selectedHiddenLayers,editNodeDisplayIdsByLayer}=useMemo(()=>planEditDisplayFocus(authoredConfig,
    canvasSelectionScope.current===viewScopeId?canvasSelection:[],wholeEditingLayerId,pendingReadingFocus,
    canvasLinkReveal?.viewScope===viewScopeId?canvasLinkReveal:undefined),
    [authoredConfig,canvasSelection,wholeEditingLayerId,pendingReadingFocus,canvasLinkReveal,viewScopeId]);
  const revealedEditingLayer=wholeEditingLayerId??(authoringLayer&&selectedHiddenLayers.has(authoringLayer.id)?authoringLayer.id:undefined);
  const versionedDepth=readExchange(ws?.exchangeState)?.formatVersion==='0.5.3';
  const canvasReveal=reveal?.layerId??revealedRouteLayer??(layerWorkspaceMode==='edit'?revealedEditingLayer:undefined);
  const readingSelectedDisplay=useMemo(()=>authoredConfig&&selectedNodeRenderId&&ws?authoredConfig.nodeDisplays.find(node=>
    JSON.stringify(['node-display',ws.view.id,node.id])===selectedNodeRenderId):undefined,[authoredConfig,selectedNodeRenderId,ws]);
  // Track the last single, concrete topic. Closing a panel, clearing the
  // selection or inspecting a temporary result must not erase that place.
  const rememberedDisplayId=readingSelectedDisplay?.entityId===selected?readingSelectedDisplay?.id:undefined;
  // While a route is still landing, the pending target is already the concrete display to read:
  // planning from it makes the target's direct correspondences
  // enter the projection before the camera frames them.
  const readingRoutes=useMemo(()=>{
    const nodeDisplayId=pendingReadingFocus?.nodeDisplayId??readingSelectedDisplay?.id;
    if(!authoredConfig||!ws||!wsSnapshot||!nodeDisplayId)return [];
    return authoredReadingRoutes({config:authoredConfig,viewId:ws.view.id,nodeDisplayId,graph:wsSnapshot,
      schema:panelData!.schema,allowIncompleteRelations:true});
  },[authoredConfig,ws,wsSnapshot,readingSelectedDisplay?.id,pendingReadingFocus?.nodeDisplayId]);
  const previousLayerVisit=layerVisits.at(-1);
  // The label can name a visit in another view. Only a marker from this
  // view is eligible to steer this canvas during an outward wheel gesture.
  const returnDisplayId=previousLayerVisit?.viewScope===viewScopeId?previousLayerVisit?.sourceDisplayId:undefined;
  const previewReadingPlan=useMemo(()=>authoredConfig&&layerWorkspaceMode==='preview'?planPreviewReading({config:authoredConfig,viewId:ws?.view.id??'',
    routes:readingRoutes,scope:previewReading?.scope,returnDisplayId,
    selectedDisplayId:previewReading&&previewReading.viewScope===viewScopeId?(pendingReadingFocus?.nodeDisplayId??readingSelectedDisplay?.id):undefined,
    enteredLayerId:previewReading&&previewReading.viewScope===viewScopeId?(pendingReadingFocus?.layerId??previewReading.layerId):undefined}):undefined,
    [authoredConfig,ws?.view.id,previewReading,layerWorkspaceMode,viewScopeId,readingSelectedDisplay?.id,pendingReadingFocus?.nodeDisplayId,pendingReadingFocus?.layerId,readingRoutes,returnDisplayId]);
  const editAttention=useMemo(()=>{
    if(layerWorkspaceMode!=='edit'||!authoredConfig||!ws||!readingSelectedDisplay||selectedRelationId||
      canvasSelection.length!==1||canvasLinkMode||canvasMoveMode||canvasCreateMode)return;
    const context=readingContextOf(planPreviewReading({config:authoredConfig,viewId:ws.view.id,scope:'all',
      selectedDisplayId:readingSelectedDisplay.id,routes:readingRoutes}));
    const visit=layerVisits.at(-1);
    return context&&visit?.kind==='route'&&visit.viewScope===viewScopeId&&visit.landingDisplayId===readingSelectedDisplay.id?{...context,previousRenderId:visit.renderId}:context;
  },[layerWorkspaceMode,authoredConfig,ws,readingSelectedDisplay,selectedRelationId,canvasSelection,canvasLinkMode,canvasMoveMode,canvasCreateMode,readingRoutes,layerVisits,viewScopeId]);
  const activePick=pick&&pick.view===viewScopeId&&pick.scope===previewReading?.scope&&pick.selection===canvasSelection&&
    !pendingReadingFocus&&(!pendingLayerReturn.current||!!pick.held)?pick:undefined;
  const displayedPlan=activePick?.held??previewReadingPlan;
  const heldPlane=activePick?.held?.scope==='overhead'?activePick.held:undefined;
  function heldReadingFocus(){
    const id=activePick?.held?.subjectDisplayId;
    const node=id&&authoredConfig?.nodeDisplays.find(n=>n.id===id);
    return node?{displayId:node.id,recordId:node.entityId}:undefined;
  }
  function currentReadingState(){
    if(!previewReading)return;
    return {layerId:previewReading.layerId,hierarchy:previewReading.hierarchy,details:previewReading.details===true,dockTab,
      ...(appearance&&readingRelation?{line:{id:appearance.id,relationId:appearance.relationId}}:{})};
  }
  function readingResume(onExit=false):ReadingResume|undefined{
    if(!previewReading||previewReading.viewScope!==viewScopeId)return;
    const focus=heldReadingFocus();
    const visits=layerVisits.slice(-maxReadingVisits).flatMap(v=>{
      const display=v.sourceDisplayId;
      if(!v.reader||!v.layerId)return [];
      return [{viewId:v.viewId,displayId:display,recordId:v.recordId,layerId:v.layerId,scope:v.reader.scope,
        hierarchy:v.reader.hierarchy,details:v.reader.details===true,expanded:v.expanded===true,camera:v.camera.state,kind:v.kind,
        ...(v.kind==='route'?{direction:v.direction,landingDisplayId:v.landingDisplayId}:{}),...(v.focus?{focus:v.focus}:{}),...(v.dock?{dockTab:v.dock.dockTab}:{})}];
    });
    const body=comparisonBody.current;
    if(onExit&&body&&partner&&ws&&detailsOpen){
      const peer=authoredConfig?.nodeDisplays.find(n=>n.entityId===partner.recordId&&nodeDisplayRenderId(ws.view.id,n.id)===partner.renderId);
      if(peer)return {focus,visits,comparison:captureComparison(body,peer.entityId,peer.id)};
    }
    return {focus,visits};
  }
  useEffect(()=>{
    if(!projectSessionId||projectReadOnly||startPage||workspaceCacheKey!==`remote:${projectSessionId}`||
      !ws||!rememberedDisplayId||canvasSelection.length!==1||canvasLinkMode||reveal||historyOutcome||
      (previewReading&&previewReading.viewScope!==viewScopeId))return;
    rememberWorkLocation(projectSessionId,{workspaceId:ws.id,viewId:ws.view.id,displayId:rememberedDisplayId,
      recordId:selected,reading:previewReading?.scope,readingResume:readingResume(),readingState:currentReadingState()});
  },[projectSessionId,projectReadOnly,startPage,workspaceCacheKey,ws?.id,ws?.view.id,rememberedDisplayId,
    canvasSelection.length,canvasLinkMode,!!reveal,!!historyOutcome,selected,previewReading?.scope,previewReading?.viewScope,
    previewReading?.layerId,previewReading?.hierarchy,previewReading?.details,viewScopeId,layerVisits,activePick]);
  const authoredSessionLayers=displayedPlan?.revealLayerIds??selectedHiddenLayers;
  const scopedDisplays=layerWorkspaceMode==='edit'?editNodeDisplayIdsByLayer:displayedPlan?.displaysByLayer;
  const temporaryLayers=useMemo(()=>temporaryLayerIds(authoredConfig?.layers??[],canvasReveal,authoredSessionLayers),
    [authoredConfig,canvasReveal,authoredSessionLayers]);
  const temporaryLabel=layerWorkspaceMode==='preview'?'预览显示':'临时显示';
  const lastVisibleLayer=useRef<{scope:string;id:string}|undefined>(undefined);
  useEffect(()=>{
    if(viewScopeId&&layerWorkspaceMode==='edit'&&authoringLayer?.visible)
      lastVisibleLayer.current={scope:viewScopeId,id:authoringLayer.id};
  },[viewScopeId,layerWorkspaceMode,authoringLayer]);
  const readingContext:ReadingContext|undefined=useMemo(()=>{
    const context=readingContextOf(previewReadingPlan);
    if(context?.scope==='pyramid'&&previewReadingPlan&&authoredConfig&&ws&&viewScopeId)
      return withReadingTrail(context,previewReadingPlan,authoredConfig,ws.view.id,viewScopeId,layerVisits);
    const visit=layerVisits.at(-1);
    if(context&&visit?.kind==='route'&&visit.viewScope===viewScopeId&&visit.landingDisplayId===previewReadingPlan?.subjectDisplayId)
      return {...context,previousRenderId:visit?.renderId};
    return context;
  },[previewReadingPlan,layerVisits,viewScopeId,authoredConfig,ws?.view.id]);
  const canvasSchema=panelData?.definitions;
  // Search and reading navigation can reveal a folded path without editing the view.
  const revealedTopics=useMemo(()=>{
    if(!authoredConfig?.nodeDisplays.some(n=>n.mailuoCollapsed))return;
    const ids=new Set(canvasSelection.flatMap(item=>item.nodeDisplayId?[item.nodeDisplayId]:[]));
    if(pendingReadingFocus?.nodeDisplayId)ids.add(pendingReadingFocus.nodeDisplayId);
    return ids;
  },[authoredConfig,canvasSelection,pendingReadingFocus?.nodeDisplayId]);
  const legacyCanvas=useAuthoredCanvas(authoredConfig&&!versionedDepth?viewScopeId:undefined,ws?.view,wsSnapshot,ws?.presentation,selected,canvasReveal,authoredSessionLayers,canvasSchema,scopedDisplays,displayedPlan?.relationDisplayIds,revealedTopics);
  const versionedCanvas=useVersionedAuthoredCanvas(authoredConfig&&versionedDepth?viewScopeId:undefined,ws??undefined,revision,panelData,selected,canvasReveal,authoredSessionLayers,scopedDisplays,displayedPlan?.relationDisplayIds,revealedTopics,
    layerWorkspaceMode==='preview'&&scopedReading(displayedPlan?.scope)&&!!displayedPlan?.subjectRenderId,
    !projectReadOnly&&workspaceCacheKey==='remote:'+projectSessionId?projectSessionId:undefined,
    !!ws&&historyRestores.current.has(ws));
  serviceHost.current.editArrangement=versionedCanvas.editArrangement;
  const authoredCanvas=versionedDepth?versionedCanvas:legacyCanvas;
  const spatialProjectionPending=!!(versionedDepth&&authoredConfig&&!versionedCanvas.scene);
  const projectRevision=projectService.historyState()?.revision;
  useLayoutEffect(()=>{
    dragQueue.reconcile(viewScopeId,projectRevision,authoredCanvas.scene?.positions,!!authoredCanvas.error);
  },[dragQueue,viewScopeId,projectRevision,authoredCanvas.scene,authoredCanvas.error]);
  const currentSpatialProjection=authoredCanvas.scene?.projection;
  const canvasLayerId=layerWorkspaceMode==='edit'&&currentSpatialProjection
    ?visibleFocusLayer(currentSpatialProjection.layers,authoringLayer?.id):null;
  // Hiding a layer does not silently retarget creation. Explicit interaction
  // with a foreground object transfers editing without fitting the camera.
  function adoptCanvasLayer(){
    if(canvasLayerId&&canvasLayerId!==authoringLayer?.id)focusLayerForTarget(canvasLayerId);
  }
  const renderIdForSelection=(item:CanvasSelectionItem)=>item.renderId??
    authoredCanvas.scene?.graph.nodes.find(node=>node.entityId===item.recordId&&node.layerId===authoringLayer?.id)?.renderId??
    authoredCanvas.scene?.graph.nodes.find(node=>node.entityId===item.recordId)?.renderId??`record:${item.recordId}`;
  const selectedCanvasRenderIds=useMemo(()=>new Set(canvasSelection.flatMap(item=>item.renderId?[item.renderId]:[])),[canvasSelection]);
  const focusedNodeRenderId=authoredCanvas.scene?.graph.nodes.some(node=>node.renderId===selectedNodeRenderId&&node.entityId===selected)
    ?selectedNodeRenderId:undefined;
  // planCanvas shares these two objects only after checking the published
  // graph, presentation, style inputs and display identities. Moving a node
  // or renaming a layer changes the view but not its field values or paint.
  const canvasRegistry=versionedCanvas.registry;
  const authoredNodeStyles=useMemo(()=>{
    if(!ws||!wsSnapshot||!authoredConfig)return undefined;
    try{return {value:resolveAuthoredNodePaint(ws.view,wsSnapshot,canvasSchema!,{
      recordName:id=>getName(wsSnapshot.records.get(id),ws.presentation)||'找不到原记录',
      sourceName:id=>referenceText(wsSnapshot.sources.get(id)?.title)||'找不到原来源',
    },canvasRegistry)};}
    catch(error){return {error:String(error)};}
  },[canvasRegistry?.projection??ws?.view,canvasRegistry?.styles??ws?.presentation,wsSnapshot,canvasSchema,!!authoredConfig]);
  const snapshot=wsSnapshot;
  useEffect(()=>{
    if(!editingSource||liveSourceGroup.current)return;
    const source=snapshot?.sources.get(editingSource.id);if(!source)return;
    const titleKey=JSON.stringify([draftSession,editingSource.id,'title']),locatorKey=JSON.stringify([draftSession,editingSource.id,editingSource.locator]);
    setSourceTitle(invalidSourceValues.current.get(titleKey)??String(source.title??''));
    setSourceUri(invalidSourceValues.current.get(locatorKey)??String(source[editingSource.locator]??''));
  },[snapshot,editingSource,draftSession]);
  const workspaceCitations=useMemo(()=>snapshot?readWorkspaceCitations(ws?.exchangeState,snapshot):undefined,[ws?.exchangeState,snapshot]);
  const contentRecordIds=useMemo(()=>{
    const ids=new Set<string>();
    if(ws)for(const record of snapshot?.records.values()??[])if(recordHasReadableContent(record,panelData?.recordTypes.get(record.typeId),
      ws.presentation.fieldRoles.label,ws.presentation.fieldRoles.date,undefined,
      {field:ws.presentation.fieldRoles.evidenceStatus,label:evidenceStatusLabel(record.fields[ws.presentation.fieldRoles.evidenceStatus],ws.presentation)}))ids.add(record.id);
    for(const citation of workspaceCitations?.evidence?.citations.values()??[])if(citation.target.kind==='record')ids.add(citation.target.id);
    return ids;
  },[snapshot,workspaceCitations,panelData,ws?.presentation]);
  const types=useMemo(()=>canvasSchema?.recordTypes??[],[canvasSchema]);
  const relationTypes=useMemo(()=>canvasSchema?.relationTypes??[],[canvasSchema]);
  const typeOptions=useMemo(()=>disambiguateOptions(types.map(type=>({id:type.id,label:type.label??'未命名类型',
    context:type.fields.map(field=>field.label??field.id).slice(0,4).join('、'),
  }))),[types]);
  const relationTypeOptions=useMemo(()=>disambiguateOptions(relationTypes.map(type=>({id:type.id,label:type.label??'未命名关系类型',
    context:Object.entries(type.roles).map(([role,definition])=>roleLabel(role,definition.label)).slice(0,4).join('、'),
  }))),[relationTypes]);
  const relationsList=useMemo(()=>wsSnapshot?[...wsSnapshot.relations.values()]:[],[wsSnapshot]);
  const relationTypeName=useMemo(()=>(typeId:string)=>relationTypes.find(type=>type.id===typeId)?.label??typeId,[relationTypes]);
  const canvasRoleName=useMemo(()=>(relationId:string,role:string,semanticId?:string)=>{
    const relation=wsSnapshot?.relations.get(relationId);
    const typeId=relation?.mailuoSemantics?.items.find(item=>item.id===semanticId)?.relationTypeId??relation?.typeId;
    return roleLabel(role,relationTypes.find(type=>type.id===typeId)?.roles[role]?.label);
  },[wsSnapshot,relationTypes]);
  const selectedRelation=snapshot?.relations.get(selectedRelationId);
  // Reader actions select a display and can open its relation in the same event.
  // Their explicit selection handlers already clear the previous inspector.
  useEffect(()=>{
    // Only a change of record or mode dismisses the current relation.
    // In the common case of moving from one node to another there is no
    // relation selection to publish and no reason for a second render.
    if(layerWorkspaceMode==='edit'&&relationSelection?.subject!==selected&&(selectedRelationId||relationLineChoices.length||
      removingBranch||latestLine.current||relationFinderSelection.current))clearRelationSelection();
  },[selected,layerWorkspaceMode]);
  const [contextId,setContextId]=useState('');
  const contextRestoreTarget=useRef('');
  contextRestoreTarget.current=JSON.stringify([draftSession,contextId,mode,ws?.view.id]);
  const [unitScope,setUnitScope]=useState<{contextId:string;sectionId:string}>();
  const [unitTrail,setUnitTrail]=useState<ContextVisit[]>([]);
  const [entryAnchor,setEntryAnchor]=useState('');
  const [contextEntry,setContextEntry]=useState<{scope:string;recordId:string;renderId?:string;selection:CanvasSelectionItem[];camera:SpatialCameraSnapshot}>();
  const context=ws?.contexts?.find(item=>item.context.id===contextId);
  const scopedSection=unitScope&&unitScope.contextId===contextId?context?.sections.find(section=>section.id===unitScope.sectionId):undefined;
  const contextPolicy=useMemo(()=>ws?.view.contextProjection?parseContextProjectionConfig(ws.view.contextProjection):null,[ws?.view]);
  const spatialControls=useRef<SpatialHandle|null>(null);
  const pendingPanelFocus=useRef<string|undefined>(undefined);
  const [spatialReady,setSpatialReady]=useState(false);
  // An initial file preview has no editor camera to restore. Resolve one
  // from the actual authored positions once the edit projection is ready.
  // Changing visibility, undoing, or opening a panel does not request a fit.
  const openEditingView=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(openEditingView.current!==viewScopeId){openEditingView.current=undefined;return;}
    if(!openEditingView.current||layerWorkspaceMode!=='edit'||!spatialReady||spatialProjectionPending||!spatialControls.current)return;
    openEditingView.current=undefined;
    spatialControls.current.openEditingView();
  },[viewScopeId,layerWorkspaceMode,spatialReady,spatialProjectionPending]);
  useEffect(()=>{
    const pending=pendingWorkCamera.current;
    if(!pending)return;
    if(pending.viewScope!==viewScopeId){pendingWorkCamera.current=undefined;return;}
    if(!spatialReady||spatialProjectionPending||!spatialControls.current||!authoredCanvas.scene||
      pending.reading!==previewReading?.scope)return;
    pendingWorkCamera.current=undefined;
    spatialControls.current.restoreCamera(pending.camera);
    setZoom(pending.camera.zoom);
  },[viewScopeId,spatialReady,spatialProjectionPending,authoredCanvas.scene,previewReading?.scope]);
  function saveWorkCamera(){
    if(!projectSessionId||projectReadOnly||startPage||!ws||workspaceCacheKey!==`remote:${projectSessionId}`||
      reveal||historyOutcome||spatialProjectionPending||pendingWorkCamera.current||!spatialReady)return;
    const camera=spatialControls.current?.snapshot().camera;
    if(!camera)return;
    versionedCanvas.saveArrangement();
    const displayId=canvasSelection.length===1&&!canvasLinkMode?rememberedDisplayId:undefined;
    if(previewReading||displayId)
      rememberWorkLocation(projectSessionId,{workspaceId:ws.id,viewId:ws.view.id,displayId,
        recordId:displayId?selected:undefined,reading:previewReading?.scope,camera,
        readingState:currentReadingState(),readingResume:readingResume(true)});
    else rememberWorkCamera(projectSessionId,ws.id,ws.view.id,undefined,camera);
  }
  useEffect(()=>{window.addEventListener('pagehide',saveWorkCamera);return()=>window.removeEventListener('pagehide',saveWorkCamera);});
  const overviewLevel=contextPolicy?.levels.find(level=>level.contextVisible&&level.sections==='headers')
    ??contextPolicy?.levels.find(level=>level.contextVisible&&level.sections!=='none');
  const hasContextAnchor=(item:ResearchContextDocument,recordId:string)=>item.context.macroAnchorIds.includes(recordId)||
    item.anchors.some(anchor=>anchor.macroRecordId===recordId);
  const entryContexts=mode==='explore'&&(!contextPolicy||overviewLevel)?(ws?.contexts??[]).filter(item=>
    snapshot?.records.has(selected)&&hasContextAnchor(item,selected)):[];
  const anchorDisplays=authoredConfig?(authoredCanvas.scene?.graph.nodes.filter(node=>node.entityId===selected&&
    authoredConfig.layers.some(layer=>layer.id===node.layerId&&layer.visible))??[]):[];
  const anchorDisplayResolved=!authoredConfig||(selectedNodeRenderId?
    anchorDisplays.some(node=>node.renderId===selectedNodeRenderId):anchorDisplays.length===1);
  useEffect(()=>{setContextEntry(undefined);},[viewScopeId]);
  useEffect(()=>{if(mode!=='context')setContextEntry(undefined);},[mode]);
  function openContextFromAnchor(id:string,discardDraft=false,afterLive=false){
    if(contextPolicy&&!overviewLevel||!viewScopeId||!spatialControls.current||!anchorDisplayResolved)return;
    const scope=viewScopeId,recordId=selected,renderId=selectedNodeRenderId,selection=structuredClone(canvasSelectionRef.current);
    const stillCurrent=()=>scope===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId,latestWorkspace.current?.id,latestWorkspace.current?.view.id])&&
      sameValue(selection,canvasSelectionRef.current)&&!!latestWorkspace.current?.contexts?.some(item=>item.context.id===id&&hasContextAnchor(item,recordId));
    if(!afterLive&&livePending){void liveQueue.current.then(()=>{if(stillCurrent())openContextFromAnchor(id,discardDraft,true);else setNotice('项目、视图或选择已变化，请重新进入专题。');});return;}
    if(!stillCurrent()){setNotice('项目、视图或选择已变化，请重新进入专题。');return;}
    if(!discardDraft&&id!==contextId&&(contextHistoryDraft||contextDraftDirtyRef.current)){
      requestDraftAction({kind:'context',session:draftSession,contextId:contextDraftTarget??contextId},true,'target',()=>openContextFromAnchor(id,true));return;
    }
    changeMode('context',false,()=>{
      const camera=spatialControls.current?.snapshot().camera;if(!camera)return;
      setContextEntry({scope,recordId,renderId,selection,camera});setContextId(id);
      setUnitScope(undefined);setUnitTrail([]);setEntryAnchor(recordId);
      if(overviewLevel)spatialControls.current?.zoomTo((overviewLevel.minScale+overviewLevel.maxScale)/2);
    },true);
  }
  function returnToContextEntry(afterLive=false){
    if(!contextEntry||contextEntry.scope!==viewScopeId)return;
    const stillCurrent=()=>contextEntry.scope===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId,latestWorkspace.current?.id,latestWorkspace.current?.view.id]);
    if(!afterLive&&livePending){void liveQueue.current.then(()=>{if(stillCurrent())returnToContextEntry(true);else setNotice('项目或视图已变化，无法返回原入口。');});return;}
    if(!stillCurrent()){setNotice('项目或视图已变化，无法返回原入口。');return;}
    changeMode('explore',false,()=>{
      spatialControls.current?.restoreCamera(contextEntry.camera);
      canvasSelectionRef.current=structuredClone(contextEntry.selection);setCanvasSelection(structuredClone(contextEntry.selection));
      setSelected(contextEntry.recordId);setSelectedNodeRenderId(contextEntry.renderId);
      setContextId('');setContextView(undefined);setUnitScope(undefined);setUnitTrail([]);setEntryAnchor('');setContextEntry(undefined);
    },true);
  }
  function focusContextRecord(recordId:string){
    setSelected(recordId);
    if(recordId===selected)spatialControls.current?.focus(recordId);
    else pendingPanelFocus.current=recordId;
  }
  function focusContextMember(recordId:string){
    if(!authoredConfig){
      const choices=projection?.nodes.filter(node=>node.entityId===recordId&&node.kind==='record')??[];
      if(choices.length!==1||!spatialControls.current?.locate(recordId,choices[0]?.renderId,undefined,{visibleOnly:true})){
        setNotice('当前视图没有可定位的唯一显示，画布保持原位。');return;
      }
      setSelected(recordId);return;
    }
    const choices=authoredCanvas.scene?.graph.nodes.filter(node=>node.entityId===recordId&&
      authoredConfig.layers.some(layer=>layer.id===node.layerId&&layer.visible))??[];
    if(choices.length!==1){setNotice(choices.length?'请在研究单元中选择要定位的具体显示。':'当前视图没有可定位的显示，画布保持原位。');return;}
    const target=choices[0]!;
    if(!spatialControls.current?.locate(recordId,target.renderId,undefined,{visibleOnly:true})){setNotice('此显示当前无法定位，画布保持原位。');return;}
    selectCanvasRecord(recordId,target.renderId);
  }
  function exploreContextMember(recordId:string,activity:boolean){
    setSelected(recordId);
    const level=contextPolicy?.levels.find(level=>level.memberships===(activity?'activities':'all'));
    if(!level||zoom>=level.minScale)return;
    const target=(level.minScale+Math.min(level.maxScale,level.minScale+.5))/2;
    spatialControls.current?.zoomTo(target);
  }
  function exploreSection(sectionId:string){
    if(!context)return;
    const active=contextView&&contextView.contextId===contextId?context.views.find(view=>view.id===contextView.viewId):undefined;
    if(active&&!active.visibleSectionIds.includes(sectionId))return;
    if(contextPolicy&&(!contextState?.contextVisible||!contextState.sections.some(section=>section.id===sectionId)))return;
    const members=context.memberships.filter(member=>member.sectionId===sectionId&&
      member.status!=='rejected'&&member.subject.kind!=='claim'&&(!active?.visibleMembershipIds||active.visibleMembershipIds.includes(member.id)));
    setUnitTrail([]);setUnitScope({contextId,sectionId});
    if(authoredConfig){
      const ids=new Set(members.map(member=>member.subject.id));
      const visible=authoredCanvas.scene?.graph.nodes.some(node=>!!node.entityId&&ids.has(node.entityId)&&
        authoredConfig.layers.some(layer=>layer.id===node.layerId&&layer.visible));
      setNotice(visible?'请选择要定位的成员显示。':'此单元没有当前视图中可定位的成员，画布保持当前视角。');
      return;
    }
    if(!contextPolicy){setNotice(members.length?'请选择要定位的成员。':'此单元没有可定位的成员，画布保持当前视角。');return;}
    const activity=members.find(member=>member.subject.kind==='activity'||context.context.activityRecordIds.includes(member.subject.id));
    if(members.length===1)exploreContextMember(members[0]!.subject.id,!!activity);
    else if(members.length>1){const level=contextPolicy?.levels.find(item=>item.memberships===(activity?'activities':'all'));if(level&&zoom<level.minScale)spatialControls.current?.zoomTo((level.minScale+level.maxScale)/2);setNotice('请选择要定位的成员。');}
    else setNotice('此单元没有可定位的成员，画布保持当前视角。');
  }
  function followSectionRecord(sectionId:string,recordId=selected){
    if(!scopedSection)return;
    const active=contextView&&contextView.contextId===contextId?context?.views.find(view=>view.id===contextView.viewId):undefined;
    if(active&&!active.visibleSectionIds.includes(sectionId))return;
    setUnitTrail(trail=>[...trail,{sectionId:scopedSection.id,recordId:selected,scope:viewScopeId,renderId:selectedNodeRenderId,
      selection:structuredClone(canvasSelectionRef.current),camera:spatialControls.current?.snapshot().camera}]);
    if(recordId!==selected){
      if(authoredConfig)focusContextMember(recordId);
      else if(!contextPolicy)focusContextMember(recordId);
      else{focusContextRecord(recordId);exploreContextMember(recordId,false);}
    }
    setUnitScope({contextId,sectionId});
  }
  function returnToPreviousSection(){
    const previous=unitTrail.at(-1);
    if(!previous||previous.scope&&previous.scope!==viewScopeId)return;
    setUnitScope({contextId,sectionId:previous.sectionId});
    if(previous.camera)spatialControls.current?.restoreCamera(previous.camera);
    if(previous.selection){canvasSelectionRef.current=structuredClone(previous.selection);setCanvasSelection(structuredClone(previous.selection));}
    setSelected(previous.recordId);setSelectedNodeRenderId(previous.renderId);
    setUnitTrail(trail=>trail.slice(0,-1));
  }
  function contextMacroTarget(recordId:string){
    if(!context?.memberships.some(member=>member.subject.kind!=='claim'&&member.subject.id===recordId&&member.status!=='rejected'))return;
    if(contextEntry?.scope===viewScopeId&&entryAnchor)return entryAnchor;
    const decision=resolveMacroRegion(context,{kind:'record',id:recordId});
    return decision.macroIds.length===1?decision.macroIds[0]:undefined;
  }
  function onSpatialZoom(scale:number){
    setZoom(scale);
  }
  const [contextView,setContextView]=useState<{contextId:string;viewId:string}>();
  const activeContextView=contextView&&contextView.contextId===contextId&&context?.views.some(view=>view.id===contextView.viewId)
    ?contextView.viewId:undefined;
  const contextState=context&&contextPolicy?projectContextAtScale(context,contextPolicy,zoom,selected,activeContextView):undefined;
  // This graph is already projected for the authored layers. Camera zoom
  // does not change its members; keep its identity until the scene changes.
  const sceneGraph=authoredConfig?authoredCanvas.scene?.graph:undefined;
  const authoredGraph=useMemo(()=>sceneGraph&&{...sceneGraph,level:'overview'},[sceneGraph]);
  const projection=useMemo(()=>{
    if(!snapshot)return null;
    if(authoredGraph)return authoredGraph;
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
  },[snapshot,relationsList,zoom,selected,projector,previewProjector,reveal,context,contextPolicy,scopedSection,activeContextView,ws?.view.semanticProjection,authoredGraph]);
  const needsInitialLayer=layerEditorOpen&&authoredView?.status==='absent'&&!!projection;
  useEffect(()=>{
    if(!needsInitialLayer||!ws||!projection||!viewScopeId){setInitialLayerPreview(undefined);return;}
    let active=true;const scope=viewScopeId,current=ws;
    void projectService.previewInitialLayer(ws.view.id,JSON.parse(JSON.stringify(projection))).then(result=>{
      if(active&&latestWorkspace.current===current)setInitialLayerPreview({...result,scope});
    },error=>{if(active){setNotice(error instanceof Error?error.message:String(error));setLayerEditor(undefined);}});
    return ()=>{active=false;};
  },[needsInitialLayer,viewScopeId,needsInitialLayer?projectRevision:undefined]);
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
  // The 3D adapter can apply an organization view after the graph projection. Inspect that same adapter
  // while searching, so a node dropped by the renderer is never described as present on the canvas.
  const searchAdapters=useMemo(()=>{
    if(!search||!ws||!snapshot||!projection||authoredConfig)return undefined;
    const input={view:renderView??ws.view,graph:projection,records:snapshot.records,relations:relationsList,
      selectedId:selected,level:projection.level??'overview',semanticZoom:zoom,presentation:ws.presentation};
    try{
      const organization=reveal?undefined:ws.organization;
      return {current:buildSpatialAdapter({...input,organization}),
        unrestricted:organization?buildSpatialAdapter({...input,organization:undefined}):undefined};
    }catch{return undefined;}
  },[search,ws,snapshot,projection,renderView,relationsList,selected,zoom,reveal,authoredConfig]);
  // In focused reading the projection is only a window on the authored view.
  // A search target outside it becomes the subject of the next projection.
  const searching=!!search.trim();
  const searchIndex=useMemo(()=>searching&&authoredConfig&&ws?indexSearchDisplays(authoredConfig,ws.view.id,
    !!previewReading,authoredNodeStyles?.value?.styles,id=>getName(snapshot?.records.get(id),ws.presentation)):undefined,
    [searching,authoredConfig,ws?.view.id,!!previewReading,authoredNodeStyles,snapshot,ws?.presentation]);
  const otherTargets=useMemo(()=>searching&&previewReading&&ws&&snapshot&&canvasSchema
    ?otherReadingTargets(availableViews,ws.view.id,snapshot,canvasSchema,{
      recordName:id=>getName(snapshot.records.get(id),ws.presentation)||'找不到原记录',
      sourceName:id=>referenceText(snapshot.sources.get(id)?.title)||'找不到原来源',
    }):undefined,[searching,!!previewReading,availableViews,ws?.view.id,ws?.presentation,snapshot,canvasSchema]);
  const searchTitles=useMemo(()=>allSearchTitles(searchIndex,otherTargets),[searchIndex,otherTargets]);
  const searchSceneIds=useMemo(()=>searchIndex&&authoredCanvas.scene&&new Set(authoredCanvas.scene.graph.nodes.map(node=>node.renderId)),
    [!!searchIndex,authoredCanvas.scene?.graph]);
  const foldedDisplays=useMemo(()=>searchIndex&&authoredConfig&&revealedTopics
    ?collapsedTopicDisplays(authoredConfig.nodeDisplays,revealedTopics):undefined,[authoredConfig,revealedTopics,searchIndex]);
  function canLocateDisplay(layerVisible:boolean,renderId:string,displayId:string){
    return !layerVisible||scopedReading(previewReadingPlan?.scope)||!!foldedDisplays?.has(displayId)||
      (searchSceneIds?.has(renderId)??!!authoredCanvas.scene?.graph.nodes.some(node=>node.renderId===renderId));
  }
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
      if(display&&foldedDisplays?.has(display.id))return {visible:false,label:'在折叠分支中',layerId:display.layerId};
      if(display&&previewReadingPlan?.scope==='layer')return {visible:false,label:'其他图层',layerId:display.layerId};
      if(display&&previewReadingPlan?.scope==='focus')return {visible:false,label:'聚焦范围外',layerId:display.layerId};
      const layer=display&&authoredConfig.layers.find(item=>item.id===display.layerId&&!item.visible);
      return layer?{visible:false,label:`已隐藏在「${layer.name}」图层`,layerId:layer.id}
        : {visible:false,label:'当前视图没有此对象的显示',locatable:false};
    }
    const spatialNode=searchAdapters?.current.projection.nodes.find(node=>node.entityId===record.id&&node.kind==='record');
    const layer=spatialNode&&searchAdapters?.current.projection.layers.find(item=>item.id===spatialNode.layerId);
    if(!searchAdapters)return {visible:false,label:'画布状态尚未就绪'};
    const visible=!!spatialNode&&!!layer&&layer.weightTarget>0;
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
    if(spatialNode&&layer?.weightTarget===0&&spatialNode.semanticLevel>=2)
      return {visible:false,label:'当前尺度尚未展开'};
    if(graphVisible&&!spatialNode&&searchAdapters?.unrestricted?.projection.nodes.some(node=>node.kind==='record'&&node.entityId===record.id))
      return {visible:false,label:'已被当前视角筛选'};
    return {visible:false,label:'当前未显示'};
  }
  function chooseSearchResult(record:RecordEntity,discardPosition=false,afterLive=false,discardLiterature=false){
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    if(authoredConfig){
      const displays=authoredConfig.nodeDisplays.filter(node=>node.entityId===record.id);
      if(displays.length>1){
        const hits=searchDisplayHits.get(record.id);
        const ownName=referenceRecordNames.get(record.id)?.toLocaleLowerCase();
        const matching=hits&&!ownName?.includes(search.trim().toLocaleLowerCase())
          ?searchIndex?.byRecord.get(record.id)?.filter(item=>hits.has(item.id))??[]:[];
        const destination=matching.length===1?matching[0]?.node:undefined;
        if(destination)chooseSearchDisplay(record,destination.id,false,afterLive,discardPosition,discardLiterature);
        else setNotice('请选择搜索结果中的具体显示。');
        return;
      }
      if(displays.length===1){chooseSearchDisplay(record,displays[0]!.id,false,afterLive,discardPosition,discardLiterature);return;}
    }
    if(!afterLive&&livePending){const session=draftSession,viewId=ws?.view.id,query=search,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));const current=latestWorkspace.current,latest=workspaceRecord(current,record.id);if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&current?.view.id===viewId&&currentSearch.current===query&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current)&&modeRef.current===sourceMode&&latest)chooseSearchResultRef.current?.(latest,discardPosition,true,discardLiterature);});return;}
    if(!discardLiterature&&mode==='record'&&Object.values(literatureDraftsRef.current).some(value=>!!value.trim())&&record.id!==selected){
      const session=draftSession,viewId=ws?.view.id,query=search,selection=selectedRecordRef.current,revision=draftClock.current;
      requestDraftAction({kind:'record',session,recordId:selected},true,'target',()=>{const latest=workspaceRecord(latestWorkspace.current,record.id);if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||currentSearch.current!==query||selectedRecordRef.current!==selection||draftClock.current!==revision||!latest)return;clearLiteratureDrafts();chooseSearchResultRef.current?.(latest,discardPosition,true,true);});return;
    }
    if(!discardPosition&&record.id!==selected&&positionHistoryDraft&&!hasActiveCoordinateInput()){
      const session=draftSession,viewId=ws?.view.id,query=search,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),revision=draftClock.current;
      requestDraftAction(positionOwner,true,'target',()=>{const latest=workspaceRecord(latestWorkspace.current,record.id);if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||currentSearch.current!==query||selectedRecordRef.current!==selection||!sameValue(canvas,canvasSelectionRef.current)||draftClock.current!==revision||!latest)return;setPositionHistoryDraft(false);if(modeRef.current==='position')setMode('explore');chooseSearchResultRef.current?.(latest,true,true,discardLiterature);});return;
    }
    const status=searchVisibility(record);
    if(status.locatable===false)return;
    if(!reveal&&status.visible){
      // Preserve the existing search selection behavior for semantic views; topic entry owns its camera move.
      if(ws?.view.semanticProjection!==undefined)setSelected(record.id);
      else focusContextRecord(record.id);
      setSearch('');return;
    }
    if(!spatialReady||!spatialControls.current||!authoredCanvas.scene&&!searchAdapters){setNotice('画布尚未就绪，请稍后重试');return;}
    const camera={mode:'3d' as const,state:spatialControls.current!.snapshot().camera};
    const previous=reveal??{recordId:record.id,selected,selectedRelationId,selectedRelationRenderId,relationPanelSide,contextId,contextView,unitScope,zoom,
      unitTrail:[...unitTrail],entryAnchor,camera};
    pendingRevealFocus.current=record.id;
    setReveal({...previous,recordId:record.id,layerId:status.layerId});
    setSelected(record.id);clearRelationSelection();setSearch('');
  }
  chooseSearchResultRef.current=chooseSearchResult;
  function chooseSearchDisplay(record:RecordEntity,displayId:string,additive:boolean,afterLive=false,discardPosition=false,discardLiterature=false){
    if(canvasLinkMode&&(canvasTargetRun.current||canvasTypeLocked||writingWorkspace.current))return;
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    const current=latestWorkspace.current,inspected=current&&inspectAuthoredDisplay(current.view),config=inspected?.status==='authored'?inspected.config:undefined;
    if(!current||!config||!workspaceHas(current,'records',record.id))return;
    const session=draftSession,query=search,viewId=current.view.id;
    if(!afterLive&&livePending){const selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{
      await new Promise(resolve=>setTimeout(resolve,0));const latest=workspaceRecord(latestWorkspace.current,record.id);
      if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&currentSearch.current===query&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current)&&modeRef.current===sourceMode&&latest)
        chooseSearchDisplayRef.current?.(latest,displayId,additive,true,discardPosition,discardLiterature);
    });return;}
    const display=config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===record.id);
    const layer=display&&config.layers.find(item=>item.id===display.layerId);
    if(!display||!layer)return;
    const renderId=JSON.stringify(['node-display',viewId,display.id]);
    if(!discardLiterature&&mode==='record'&&Object.values(literatureDraftsRef.current).some(value=>!!value.trim())&&record.id!==selected){
      const selection=selectedRecordRef.current,revision=draftClock.current;
      requestDraftAction({kind:'record',session,recordId:selected},true,'target',()=>{const latest=workspaceRecord(latestWorkspace.current,record.id);if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||currentSearch.current!==query||selectedRecordRef.current!==selection||draftClock.current!==revision||!latest)return;clearLiteratureDrafts();chooseSearchDisplayRef.current?.(latest,displayId,additive,true,discardPosition,true);});return;
    }
    if(!discardPosition&&positionHistoryDraft&&!hasActiveCoordinateInput()&&record.id!==selected){
      const selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),revision=draftClock.current;
      requestDraftAction(positionOwner,true,'target',()=>{const latest=workspaceRecord(latestWorkspace.current,record.id);if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||currentSearch.current!==query||selectedRecordRef.current!==selection||!sameValue(canvas,canvasSelectionRef.current)||draftClock.current!==revision||!latest)return;setPositionHistoryDraft(false);chooseSearchDisplayRef.current?.(latest,displayId,additive,true,true,discardLiterature);});return;
    }
    if(!canLocateDisplay(layer.visible,renderId,display.id)){setNotice('该显示当前不可见。');return;}
    if(canvasCreateDraftRef.current&&layer.id!==authoringLayerRef.current){
      setNotice('请先完成当前的画布建点命名，或按 Esc 取消后再切换目标图层。');return;
    }
    const unchecking=additive&&layerWorkspaceMode==='edit'&&!canvasLinkMode&&!pickingRelationRole&&
      canvasSelectionRef.current.some(item=>item.renderId===renderId);
    if(!unchecking&&layerWorkspaceMode!=='preview')focusLayerForTarget(layer.id);
    // The old renderer cannot locate a folded descendant. Use the same
    // deferred centering intent as double-click, keyed by the new occurrence.
    const centerAfterReveal=!additive&&layerWorkspaceMode==='edit'&&foldedDisplays?.has(display.id);
    selectCanvasRecord(record.id,renderId,additive,{discardPosition:true,afterLive:true,discardLiterature:true,fromSearch:true,
      ...(centerAfterReveal?{pick:'center' as const}:{})});
    if(unchecking&&viewScopeId){
      const lead=canvasSelectionRef.current.at(-1);
      const remaining=config.nodeDisplays.find(node=>node.id===lead?.nodeDisplayId)?.layerId;
      const target=layerAfterTemporaryExit(config.layers,remaining??wholeEditingLayerId,
        lastVisibleLayer.current?.scope===viewScopeId?lastVisibleLayer.current.id:undefined);
      if(target)focusLayerForTarget(target);
      else setAuthoringLayerId('');
    }
    if(!additive&&!centerAfterReveal&&layer.visible&&layerWorkspaceMode==='edit'){
      spatialControls.current?.locate(record.id,renderId,undefined,{visibleOnly:true});
    }
  }
  chooseSearchDisplayRef.current=chooseSearchDisplay;
  function endReveal(){
    if(!reveal)return;
    pendingRevealFocus.current=undefined;
    spatialControls.current?.restoreCamera(reveal.camera.state);
    pendingRevealRestore.current=reveal;
    setReveal(undefined);setSelected(reveal.selected);setContextId(reveal.contextId);setContextView(reveal.contextView);
    setUnitScope(reveal.unitScope);setUnitTrail(reveal.unitTrail);setEntryAnchor(reveal.entryAnchor);
    setRelationPanelSide(reveal.relationPanelSide);setZoom(reveal.zoom);
  }
  useEffect(()=>{
    const id=pendingRevealFocus.current;
    if(!id||!reveal||reveal.recordId!==id||selected!==id||!spatialReady)return;
    pendingRevealFocus.current=undefined;
    if(!spatialControls.current?.locate(id)){
      setNotice('无法在当前画布定位该对象，已返回原视图');
      endReveal();
    }
  },[reveal,selected,spatialReady,projection,renderView]);
  useEffect(()=>{
    const previous=pendingRevealRestore.current;
    if(!previous||reveal||selected!==previous.selected||contextId!==previous.contextId)return;
    pendingRevealRestore.current=undefined;
    spatialControls.current?.restoreCamera(previous.camera.state);
    openRelationLine(previous.selectedRelationId,previous.selectedRelationRenderId);
  },[reveal,selected,contextId,renderView]);
  async function commitUnifiedHistory(current:Workspace,action:HistoryAction,canCommit?:()=>boolean,positionIntent?:BatchPositionGroup,batchIntent?:SearchBatchGroup,inputIntent?:LiveInputReceipt,singlePositionIntent?:SinglePositionIntent,plannedCommit?:()=>ReturnType<ProjectService['commitCanvasNode']>,origin?:{kind:'record'|'relation'|'source';id:string;typeId:string;fieldIds:string[];wasNew?:boolean}|{kind:'writer';id:string}){
    const recoveryTarget=origin?.kind==='writer'?undefined:origin;
    if(!inputIntent){await liveInputs.current.idle();if(liveInputs.current.hasUnprocessed(JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])))throw Error('请先核对并处理已接受的输入。');}
    if(projectReadOnly)throw Error('当前工作区不能使用统一操作历史');
    if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
    const comparison=(action.kind==='undo'||action.kind==='redo')&&fusionSelection&&fusionSelection.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&fusionSelection.viewId===current.view.id&&fusionSelection.revision===revisionClock.current&&sameValue(canvasSelectionRef.current,fusionSelection.items)?fusionSelection:undefined;
    const editSession=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
    const draftRevision=draftClock.current;
    const batchGroup=action.kind==='edit'&&action.groupId&&(batchIntent?.historyId??batchIntent?.id)===action.groupId?batchIntent:action.kind==='edit'&&action.groupId&&(searchBatchGroup.current?.historyId??searchBatchGroup.current?.id)===action.groupId?searchBatchGroup.current:undefined;
    const contextGroup=action.kind==='edit'&&action.groupId?liveContextGroups.current.get(action.groupId):undefined;
    const contextOperation=action.kind==='edit'&&action.groupId?action.operations.find(item=>item&&typeof item==='object'&&'type' in item&&item.type==='context.upsert'&&'document' in item) as {document?:{context?:{id?:unknown}}}|undefined:undefined;
    const positionGroup=action.kind==='edit'&&action.groupId&&(positionIntent?.historyId??positionIntent?.id)===action.groupId?positionIntent:action.kind==='edit'&&action.groupId&&(batchPositionGroup.current?.historyId??batchPositionGroup.current?.id)===action.groupId?batchPositionGroup.current:undefined;
    const batchSelection=batchGroup?structuredClone(batchGroup.selection):undefined;
    const batchTargets=batchGroup&&action.kind==='edit'?action.cancelGroup||action.operations.length===0?[...new Set(batchGroup.options.flatMap(option=>option.recordIds))].map(id=>({kind:'record' as const,id,fields:[...new Set(batchGroup.options.filter(option=>option.recordIds.includes(id)).map(option=>option.field.id))]})):action.operations.flatMap(value=>{
      if(!value||typeof value!=='object'||!('type' in value)||!('value' in value))return [];
      const op=value as {type:unknown;value?:{id?:unknown}};if(op.type!=='record.upsert'||typeof op.value?.id!=='string')return [];
      const fields=[...new Set(batchGroup.options.filter(option=>option.recordIds.includes(op.value!.id as string)).map(option=>option.field.id))];
      return [{kind:'record' as const,id:op.value.id,fields}];
    }):[];
    const canvasDraft=modeRef.current==='explore'?canvasCreateDraftRef.current:undefined;
    // Each writer owns its pending note. An underlying record form must not
    // claim that upsert as a change to one of its fields during recovery.
    const draftOperation=action.kind==='edit'&&origin?.kind!=='writer'?action.operations.find(value=>{
      if(!value||typeof value!=='object'||!('type' in value)||!('value' in value))return false;
      const op=value as {type:unknown;value?:{id?:unknown}};
      return typeof op.value?.id==='string'&&((modeRef.current==='record'&&(editorDraftDirtyRef.current||recordDraftTargetRef.current?.record.id===op.value.id)||!!canvasDraft)&&op.type==='record.upsert'||
        modeRef.current==='relation'&&op.type==='relation.upsert'&&(editorDraftDirtyRef.current||editingRelationRef.current?.id===op.value.id)||
        modeRef.current==='source'&&op.type==='source.upsert'&&editingSourceRef.current?.id===op.value.id);
    }) as {type:'record.upsert'|'relation.upsert'|'source.upsert';value:{id:string;fields?:Record<string,unknown>;[key:string]:unknown}}|undefined:undefined;
    const draftKind=draftOperation?.type==='record.upsert'?'record':draftOperation?.type==='relation.upsert'?'relation':draftOperation?.type==='source.upsert'?'source':undefined;
    const draftTypeId=draftKind==='record'?typeIdRef.current:draftKind==='relation'?relationTypeRef.current:editingSourceRef.current?.locator??'';
    const draftGraph=draftKind?editorData(current).snapshot:undefined;
    const wasNew=draftKind==='record'?!draftGraph!.records.has(draftOperation!.value.id):draftKind==='relation'?!draftGraph!.relations.has(draftOperation!.value.id):false;
    const oldFields=draftKind==='record'?draftGraph!.records.get(draftOperation!.value.id)?.fields:draftKind==='relation'?draftGraph!.relations.get(draftOperation!.value.id)?.fields:draftKind==='source'?draftGraph!.sources.get(draftOperation!.value.id) as Record<string,unknown>|undefined:undefined;
    const newFields=draftKind==='source'?draftOperation?.value??{}:draftOperation?.value.fields??{},fieldIds=[...new Set([...Object.keys(oldFields??{}),...Object.keys(newFields)])].filter(id=>!sameValue(oldFields?.[id],newFields[id]));
    writingWorkspace.current=true;clearTimeout(autoSaveTimer.current);
    try{
      if(current!==latestWorkspace.current)throw Error('工作区已变化，请保留输入并重新操作');
      const before=comparison?await materializeWorkspace(current):undefined;
      if(canCommit&&!canCommit())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
      const result=plannedCommit?await plannedCommit():canCommit?await projectService.edit(action,canCommit):await projectService.edit(action);
      if(action.kind==='undo'||action.kind==='redo'){
        historyRestores.current.add(result.workspace);
        const next=result.workspace.view;
        // Only read the two layer lists. Re-inspecting both complete graphs
        // on every undo would duplicate validation and copy display data.
        const layers=(view:ViewDefinition)=>(view[AUTHORED_DISPLAY_KEY] as Partial<AuthoredDisplayConfig>|undefined)?.layers;
        setNotice(layerHistoryNotice(action.kind,current.view.id===next.id?layers(current.view):undefined,layers(next)),'confirmation');
      }
      setWs(result.workspace);
      setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
      if(comparison&&before){
        // Rebase a comparison only when the history action changed separation decisions alone.
        // All other content changes retain the stale-preview guard and the author's inputs.
        try{const after=await materializeWorkspace(result.workspace),oldValue=before as unknown as Record<string,unknown>,newValue=after as unknown as Record<string,unknown>;
          delete oldValue.mailuoRecordSeparation;delete newValue.mailuoRecordSeparation;
          if(latestWorkspace.current===result.workspace&&sameValue(oldValue,newValue)&&sameValue(canvasSelectionRef.current,comparison.items)&&comparison.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])){
            const separated=(readRecordSeparation((after as unknown as Record<string,unknown>).mailuoRecordSeparation,new Set(after.records.map(record=>record.id)))??[]).some(pair=>pair.includes(comparison.items[0]!.recordId)&&pair.includes(comparison.items[1]!.recordId));
            setFusionSelection(previous=>previous===comparison?{...previous,revision:revisionClock.current,separated}:previous);
          }
        }catch{/* History has already committed; retain the stale guard if rebasing cannot be verified. */}
      }
      return result.workspace;
    }catch(error){
      if(error instanceof ProjectEditOutcomeError&&editSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])){
        if(error.originating&&recoveryTarget&&(!outcomeDraft.current||outcomeDraft.current.session!==editSession))outcomeDraft.current={session:editSession,viewId:current.view.id,...recoveryTarget,draftRevision,wasNew:recoveryTarget.wasNew??false,groupId:action.kind==='edit'?action.groupId:undefined,input:inputIntent,...(canvasDraft?{canvasDraft}:{})};
        if(error.originating&&draftOperation&&draftKind&&(!outcomeDraft.current||outcomeDraft.current.session!==editSession))outcomeDraft.current={session:editSession,viewId:current.view.id,kind:draftKind,id:draftOperation.value.id,typeId:draftTypeId,draftRevision,wasNew,fieldIds,groupId:action.kind==='edit'?action.groupId:undefined,input:inputIntent,...(canvasDraft?{canvasDraft}:{})};
        if(error.originating&&action.kind==='edit'&&inputIntent&&['record','relation','source'].includes(inputIntent.target.kind)&&(!outcomeDraft.current||outcomeDraft.current.session!==editSession)){
          const kind=inputIntent.target.kind as 'record'|'relation'|'source',id=inputIntent.target.path[0],field=inputIntent.target.path[1];if(typeof id==='string'&&typeof field==='string'){
            const entity=kind==='record'?editorData(current).snapshot.records.get(id):kind==='relation'?workspaceRelation(current,id):undefined;
            outcomeDraft.current={session:editSession,viewId:current.view.id,kind,id,typeId:entity?.typeId??(kind==='source'?editingSourceRef.current?.locator??'':''),draftRevision,wasNew:false,fieldIds:[field],groupId:action.groupId,input:inputIntent};}}
        if(error.originating&&batchGroup&&batchSelection&&batchTargets.length&&(!outcomeBatch.current||outcomeBatch.current.session!==editSession))outcomeBatch.current={session:editSession,viewId:current.view.id,query:batchGroup.query,group:batchGroup,selection:batchSelection,draftRevision,targets:batchTargets,input:inputIntent as LiveInputReceipt<string>|undefined};
        const contextTarget=contextOperation?.document?.context?.id??(inputIntent?.target.kind==='context'?inputIntent.target.path[0]:undefined);
        if(error.originating&&contextGroup&&action.kind==='edit'&&action.groupId&&typeof contextTarget==='string'&&(!outcomeContext.current||outcomeContext.current.session!==editSession))outcomeContext.current={session:editSession,viewId:current.view.id,id:contextTarget,draftRevision,groupId:action.groupId,group:contextGroup,input:inputIntent as LiveInputReceipt<string>|undefined};
        if(error.originating&&positionGroup&&(!outcomePosition.current||outcomePosition.current.session!==editSession))outcomePosition.current={session:editSession,viewId:positionGroup.viewId,group:positionGroup,draftRevision,input:inputIntent as LiveInputReceipt<string>|undefined};
        if(error.originating&&singlePositionIntent&&(!outcomeSinglePosition.current||outcomeSinglePosition.current.session!==editSession))outcomeSinglePosition.current=singlePositionIntent;
        if(error.originating&&action.kind==='edit'&&action.groupId&&inputIntent){
          const {kind,path}=inputIntent.target;
          const outcome={session:editSession,viewId:String(path[0]),historyId:action.groupId,input:inputIntent as LiveInputReceipt<string>};
          if(kind==='layer'&&outcomeView.current?.session!==editSession)outcomeView.current={...outcome,layerId:String(path[1])};
          if(kind==='style'&&outcomeStyle.current?.session!==editSession)outcomeStyle.current=outcome;
          if(kind==='context-pin'&&outcomePin.current?.session!==editSession)outcomePin.current=outcome;
        }
        setHistoryOutcome(previous=>!error.originating&&previous?.session===editSession?previous:
          {session:editSession,message:error.message,writerId:origin?.kind==='writer'?origin.id:undefined});
      }
      throw error;
    }finally{writingWorkspace.current=false;}
  }
  async function recoverHistoryOutcome(fail:(message:string)=>void=setNotice){
    if(livePendingRef.current){fail('请等待当前输入处理完成。');return;}
    const session=draftSession,draftRevision=draftClock.current,current=latestWorkspace.current;
    if(!current)return;
    const originalInput=liveInputs.current.uncertain(session),originalKind=originalInput?.target.kind,originalId=originalInput?.target.path[0],originalField=originalInput?.target.path[1];
    const pending=outcomeDraft.current??(originalInput&&(originalKind==='record'||originalKind==='relation'||originalKind==='source')&&typeof originalId==='string'&&typeof originalField==='string'?{
      session,viewId:current.view.id,kind:originalKind,id:originalId,typeId:'',draftRevision,wasNew:false,fieldIds:[originalField],groupId:liveInputs.current.group(originalInput.groupId)?.historyId??originalInput.groupId,input:originalInput,
    }:undefined);
    const batch=outcomeBatch.current;
    const viewDraft=outcomeView.current,styleDraft=outcomeStyle.current,pinDraft=outcomePin.current,positionDraft=outcomePosition.current,singlePosition=outcomeSinglePosition.current,contextDraft=outcomeContext.current;
    const styleInputs=liveInputs.current.pending(session).filter((item):item is LiveInputReceipt<string>=>item.target.kind==='style'&&typeof item.value==='string');
    const pendingPins=liveInputs.current.pending(session).filter((item):item is LiveInputReceipt<string>=>item.target.kind==='context-pin'&&typeof item.value==='string');
    const pinMatches=()=>!!pinDraft&&pinDraft.session===session&&current.viewEditors.some(item=>item.view.id===pinDraft.viewId)&&(pendingPins.some(item=>LiveInputCoordinator.key(item.target)===LiveInputCoordinator.key(pinDraft.input.target))||liveInputs.current.uncertain(session)?.sequence===pinDraft.input.sequence);
    const trackedPin=pinMatches();
    const styleMatches=()=>!!styleDraft&&styleDraft.session===session&&current.viewEditors.some(item=>item.view.id===styleDraft.viewId)&&(styleInputs.some(item=>LiveInputCoordinator.key(item.target)===LiveInputCoordinator.key(styleDraft.input.target))||liveInputs.current.uncertain(session)?.sequence===styleDraft.input.sequence);
    const trackedStyle=styleMatches();
    const contextMatches=()=>!!contextDraft&&contextDraft.session===session&&contextDraft.viewId===current.view.id&&contextRestoreTarget.current===JSON.stringify([session,contextDraft.id,'context',contextDraft.viewId]);
    const trackedContext=contextMatches();
    const positionRaw=positionDraft&&batchPositionDrafts.current.get(batchPositionDraftKey(session,positionDraft.viewId,positionDraft.group.selection,positionDraft.group.axis));
    const allBatchPositions=[...new Map([...(positionDraft?[positionDraft.group]:[]),...blockedPositionGroups.current.values()].filter(group=>group.session===session&&batchPositionDrafts.current.has(batchPositionDraftKey(session,group.viewId,group.selection,group.axis))).map(group=>[batchPositionDraftKey(session,group.viewId,group.selection,group.axis),group])).entries()];
    const relatedPositions=positionDraft?[...new Map([positionDraft.group,...blockedPositionGroups.current.values()].filter(group=>group.session===session&&group.viewId===positionDraft.viewId&&sameValue(group.selection,positionDraft.group.selection)&&batchPositionDrafts.current.has(batchPositionDraftKey(session,group.viewId,group.selection,group.axis))).map(group=>[batchPositionDraftKey(session,group.viewId,group.selection,group.axis),group])).entries()]:[];
    const positionRaws=relatedPositions.map(([key])=>[key,batchPositionDrafts.current.get(key)] as const);
    const positionMatches=()=>!!positionDraft&&positionDraft.session===session&&current.viewEditors.some(item=>item.view.id===positionDraft.viewId)&&batchPositionDrafts.current.get(batchPositionDraftKey(session,positionDraft.viewId,positionDraft.group.selection,positionDraft.group.axis))===positionRaw&&relatedPositions.every(([key],index)=>batchPositionDrafts.current.has(key)&&batchPositionDrafts.current.get(key)===positionRaws[index]?.[1]);
    const trackedPosition=positionMatches();
    const singleKey=singlePosition&&JSON.stringify([session,singlePosition.viewId,singlePosition.recordId,singlePosition.displayId]);
    const allPositionInputs=liveInputs.current.pending(session).filter((item):item is LiveInputReceipt<string>=>item.target.kind==='position'&&typeof item.value==='string');
    const singleInputs=singleKey?(['x','y'] as const).flatMap(axis=>{const item=invalidPositionValues.current.receipt(singleKey,axis);return item?[item]:[]}):[];
    const singleMatches=()=>!!singlePosition&&singlePosition.session===session&&!!singleKey&&singleInputs.length>0&&singleInputs.every(item=>invalidPositionValues.current.receipt(singleKey,item.target.path.at(-1) as 'x'|'y')?.sequence===item.sequence);
    const trackedSingle=singleMatches();
    const viewMatches=()=>!!viewDraft&&viewDraft.session===session&&current.viewEditors.some(item=>item.view.id===viewDraft.viewId)&&liveInputs.current.pending(session).some(item=>item.target.kind==='layer'&&item.target.path[0]===viewDraft.viewId&&item.target.path[1]===viewDraft.layerId);
    const trackedView=viewMatches();
    const batchMatches=()=>!!batch&&batch.session===session&&batch.viewId===current.view.id&&modeRef.current==='explore'&&currentSearch.current===batch.query&&
      sameValue(canvasSelectionRef.current,batch.selection)&&sameValue(activeBatchRef.current?.options,batch.group.options);
    const trackedBatch=batchMatches();
    const targetMatches=()=>!!pending&&pending.session===session&&pending.viewId===current.view.id&&(pending.canvasDraft?
      modeRef.current==='explore'&&canvasCreateDraftRef.current===pending.canvasDraft:
      modeRef.current===pending.kind&&pending.typeId===(pending.kind==='record'?typeIdRef.current:pending.kind==='relation'?relationTypeRef.current:editingSourceRef.current?.locator??'')&&
      (pending.kind==='record'?(pending.wasNew?!recordDraftTargetRef.current:recordDraftTargetRef.current?.record.id===pending.id):
        pending.kind==='relation'?(pending.wasNew?!editingRelationRef.current:editingRelationRef.current?.id===pending.id):pending.wasNew?!editingSourceRef.current:editingSourceRef.current?.id===pending.id));
    const tracked=targetMatches();
    const trackedDetached=!!pending&&!tracked&&!pending.wasNew&&!pending.canvasDraft&&pending.session===session&&!!pending.input&&liveInputs.current.pending(session).some(item=>item.target.kind===pending.kind&&item.target.path[0]===pending.id);
    const hasOtherDraft=()=>{const draft=recoveryOtherDraftRef.current;return draft.positionHistoryDraft&&!allPositionInputs.length||draft.contextHistoryDraft&&!trackedContext&&(!pendingPins.length||liveInputs.current.pending(session).some(item=>item.target.kind==='context'))||draft.nodeHistoryDraft||draft.edgeHistoryDraft||draft.hasBatchPositionDraft&&[...batchPositionDrafts.current.keys()].some(key=>key.startsWith(`[${JSON.stringify(session)},`)&&!allBatchPositions.some(([draftKey])=>draftKey===key))||
      draft.layerHistoryDraft&&draft.layerUntrackedDraft||!!draft.canvasCreateDraft&&!(tracked&&pending?.canvasDraft);};
    if((pending&&!tracked&&!trackedDetached)||(batch&&!trackedBatch)||(viewDraft&&!trackedView)||(styleDraft&&!trackedStyle)||(pinDraft&&!trackedPin)||(positionDraft&&!trackedPosition)||(singlePosition&&!trackedSingle)||(contextDraft&&!trackedContext)||(editorDraftDirtyRef.current&&!tracked&&!trackedBatch&&!trackedView&&!trackedStyle&&!trackedPin&&!trackedPosition&&!trackedSingle&&!trackedContext)||hasOtherDraft()){fail('请保留当前输入；此操作的草稿目标无法安全核对。');return;}
    const recoveryMode=modeRef.current,recoverySelection=structuredClone(canvasSelectionRef.current),recoverySelected=selectedRecordRef.current;
    const canAdopt=()=>session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&draftClock.current===draftRevision&&latestWorkspace.current===current&&modeRef.current===recoveryMode&&selectedRecordRef.current===recoverySelected&&sameValue(canvasSelectionRef.current,recoverySelection)&&
      (!tracked||targetMatches())&&(!trackedBatch||batchMatches())&&(!trackedView||viewMatches())&&(!trackedStyle||styleMatches())&&(!trackedPin||pinMatches())&&(!trackedPosition||positionMatches())&&(!trackedSingle||singleMatches())&&(!trackedContext||contextMatches())&&!hasOtherDraft();
    try{
      const sourceField= pending?.kind==='source'&&pending.fieldIds.length===1&&['title','url','uri','archive_id'].includes(pending.fieldIds[0]!)?pending.fieldIds[0]:undefined;
      const desiredFields=(kind:'record'|'relation'|'source',id:string,fields:readonly string[])=>{
        const channel=kind==='record'?invalidRecordValues.current:kind==='relation'?invalidRelationValues.current:invalidSourceValues.current;
        return recoveryFieldValues(kind,fields,field=>channel.get(JSON.stringify([session,id,field])),()=>{
          const entity=kind==='record'?editorData(current).snapshot.records.get(id):workspaceRelation(current,id);
          const type=entity&&(kind==='record'?current.editor.schema.getRecordType(entity.typeId):current.editor.schema.getRelationType(entity.typeId));
          return type?.fields;
        },parseFieldValue);
      };
      const literature=outcomeLiterature.current;
      const positionTarget=trackedPosition&&positionDraft?{kind:'batch-position' as const,viewId:positionDraft.viewId,axis:positionDraft.group.axis,items:positionDraft.group.selection.map(item=>{const inspection=inspectAuthoredDisplay(positionDraft.group.baseView!);const node=inspection.status==='authored'&&inspection.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId);if(!node)throw Error('位移目标无法核对，请保留输入。');return {id:node.id,entityId:node.entityId,layerId:node.layerId};})}:undefined;
      const contextPendingInputs=trackedContext&&contextDraft?contextInputs.current.entries().map(entry=>entry.receipt as LiveInputReceipt<string>).filter(item=>item.target.session===session&&item.target.path[0]===contextDraft.id):[];
      const batchRaw=trackedBatch&&batch?invalidSearchBatchValues.current.get(batchDraftKey(batch.session,batch.viewId,batch.group.options)):undefined;
      const singleTarget=trackedSingle&&singlePosition?{kind:'node-position' as const,viewId:singlePosition.viewId,recordId:singlePosition.recordId,displayId:singlePosition.displayId,axes:singleInputs.map(item=>{const axis=item.target.path.at(-1) as 'x'|'y';let desired:number|undefined;try{const raw=JSON.parse(item.value) as {x:string;y:string};if(raw[axis].trim()&&Number.isFinite(Number(raw[axis])))desired=Number(raw[axis]);}catch{/* Invalid intermediate numbers remain drafts. */}return {axis,desired};})}:undefined;
      const targets=positionTarget?[positionTarget]:singleTarget?[singleTarget]:trackedContext&&contextDraft?[{kind:'context' as const,id:contextDraft.id,inputs:contextPendingInputs.map(item=>({value:item.value,previous:item.previous}))}]:(tracked||trackedDetached)&&pending?[{kind:pending.kind,id:pending.id,...(sourceField?{field:sourceField}:{}),...(!pending.wasNew&&pending.kind!=='source'&&pending.fieldIds.length?{fields:pending.fieldIds}:{}),desired:desiredFields(pending.kind,pending.id,pending.fieldIds)},
        ...(literature&&literature.session===session&&pending.kind==='record'&&literature.recordId===pending.id?[{kind:'source' as const,id:literature.sourceId}]:[])]:trackedBatch&&batch?batch.targets.map(target=>({...target,desired:batchRaw===undefined?[]:batch.group.options.filter(option=>option.recordIds.includes(target.id)&&target.fields.includes(option.field.id)).flatMap(option=>{try{if(option.field.required&&!batchRaw.trim())return [];const value=parseFieldValue(option.field,batchRaw);return [{field:option.field.id,present:value!==undefined,value}];}catch{return [];}})})):trackedView&&viewDraft?[{kind:'layer-name' as const,id:viewDraft.layerId,viewId:viewDraft.viewId,desired:invalidLayerNames.current.get(JSON.stringify([session,viewDraft.viewId,viewDraft.layerId]))}]:[];
      const blockedPositions=new Map<string,{kind:'node-position';viewId:string;recordId:string;displayId?:string;blocked:true;axes:{axis:'x'|'y';desired?:number}[]}>();
      for(const item of allPositionInputs){const [viewId,recordId,displayId,axis]=item.target.path;
        if(typeof viewId!=='string'||typeof recordId!=='string'||displayId!==undefined&&typeof displayId!=='string'||axis!=='x'&&axis!=='y')throw Error('节点位置草稿无法核对，请保留输入。');
        if(singleTarget&&singleTarget.viewId===viewId&&singleTarget.recordId===recordId&&singleTarget.displayId===displayId)continue;
        const key=JSON.stringify([viewId,recordId,displayId]),target=blockedPositions.get(key)??{kind:'node-position' as const,viewId,recordId,displayId,blocked:true as const,axes:[]};
        let desired:number|undefined;try{const raw=JSON.parse(item.value) as {x:string;y:string};if(raw[axis].trim()&&Number.isFinite(Number(raw[axis])))desired=Number(raw[axis]);}catch{/* Invalid intermediate numbers remain drafts. */}
        target.axes.push({axis,desired});blockedPositions.set(key,target);
      }
      const blockedBatches=allBatchPositions.flatMap(([key,group])=>{
        if(positionDraft&&group===positionDraft.group)return [];
        const view=current.viewEditors.find(item=>item.view.id===group.viewId)?.view,inspection=view&&inspectAuthoredDisplay(view),raw=batchPositionDrafts.current.get(key),amount=raw?.trim()?Number(raw):NaN;
        if(!view||inspection?.status!=='authored')throw Error('原位移视图已变化，请保留输入。');
        return [{kind:'batch-position' as const,viewId:group.viewId,axis:group.axis,blocked:true as const,items:group.selection.map(item=>{const node=inspection.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId),seen=node&&group.scenePositions.get(node.id);if(!node||!seen)throw Error('原位移目标已变化，请保留输入。');return {id:node.id,entityId:node.entityId,layerId:node.layerId,...(Number.isFinite(amount)?{desired:seen[group.axis]+amount}:{})};})}];
      });
      const blockedLayers=liveInputs.current.pending(session).filter((item):item is LiveInputReceipt<string>=>item.target.kind==='layer'&&typeof item.value==='string').flatMap(item=>{
        const [viewId,id]=item.target.path;if(typeof viewId!=='string'||typeof id!=='string')throw Error('图层名称草稿无法核对，请保留输入。');
        if(viewDraft&&viewDraft.viewId===viewId&&viewDraft.layerId===id)return [];
        return [{kind:'layer-name' as const,viewId,id,blocked:true as const,desired:item.value.trim()?item.value:undefined}];
      });
      // Only still-present later drafts need their independently captured baseline.
      const blockedSourceFields=[...invalidSourceValues.current.keys()].flatMap(key=>{
        try{const [owner,id,field]=JSON.parse(key) as string[];return owner===session&&typeof id==='string'&&['title','url','uri','archive_id'].includes(field)?[{id,field,desired:desiredFields('source',id,[field])[0]}]:[];}catch{return [];}
      });
      const blockedEntities=([['record',invalidRecordValues.current],['relation',invalidRelationValues.current]] as const).flatMap(([kind,values])=>{
        const groups=new Map<string,string[]>();for(const key of values.keys())try{const [owner,id,field]=JSON.parse(key) as string[];
          if(owner===session&&typeof id==='string'&&typeof field==='string'){const fields=groups.get(id)??[];fields.push(field);groups.set(id,fields);}}catch{/* Invalid draft keys cannot identify a target. */}
        return [...groups].map(([id,fields])=>({kind,id,fields,desired:desiredFields(kind,id,fields)}));});
      for(const input of liveInputs.current.pending(session).filter(item=>item.target.kind==='batch-field')){const group=batchGroups.current.get(input.groupId);if(!group||typeof input.value!=='string')continue;
        for(const option of group.options)for(const id of option.recordIds){let active=blockedEntities.find(item=>item.kind==='record'&&item.id===id);
          if(!active){active={kind:'record',id,fields:[],desired:[]};blockedEntities.push(active);}if(!active.fields.includes(option.field.id))active.fields.push(option.field.id);
          try{if(option.field.required&&!input.value.trim())continue;const value=parseFieldValue(option.field,input.value);active.desired.push({field:option.field.id,present:value!==undefined,value});}catch{/* Invalid input remains pending. */}}
      }
      const blockedStyles=styleInputs.map(item=>{const value=JSON.parse(item.value) as {operation:LiveStyleOperation;before:unknown;anchor:LiveStyleAnchor;invalid?:boolean;effectiveBefore?:unknown};return {kind:'style' as const,operation:value.operation,before:value.before,anchor:value.anchor,invalid:value.invalid,effectiveBefore:value.effectiveBefore};});
      const blockedPins=pendingPins.map(item=>{const value=JSON.parse(item.value) as {pin:LiveContextPin;before:unknown};return {kind:'context-pin' as const,pin:value.pin,before:value.before};});
      const refreshed=await projectService.recoverEditOutcome(canAdopt,[...targets,...blockedPositions.values(),...blockedBatches,...blockedLayers,...blockedStyles,...blockedPins],blockedSourceFields,blockedEntities);
      if(!canAdopt())throw Error('项目或输入已变化，请重新操作。');
      if(pending?.groupId)liveInputs.current.recoverHistory(pending.groupId,refreshed.outcome==='committed'&&refreshed.focusContinues);
      if(pending?.input&&refreshed.outcome==='committed')liveInputs.current.settle(pending.input,'applied');
      if(tracked&&pending&&refreshed.outcome==='committed'){
        if(pending.draftRevision===draftRevision){const invalid=pending.kind==='record'?invalidRecordValues.current:pending.kind==='relation'?invalidRelationValues.current:invalidSourceValues.current;
          for(const id of pending.fieldIds)invalid.delete(JSON.stringify([session,pending.id,id]));}
        if(pending.kind==='record'){
          const record=workspaceRecord(refreshed.workspace,pending.id);if(!record)throw Error('已提交节点已变化，请保留输入并检查历史。');
          if(pending.canvasDraft){setCanvasCreateConfirmed(true);setSelected(record.id);}
          else{const loaded=Object.fromEntries(Object.entries(record.fields).map(([key,value])=>[key,fieldText(value)]));
            if(pending.draftRevision!==draftRevision)preserveRecoveredRecordDraft.current={session,id:record.id};
            setRecordDraftTarget({session,record:structuredClone(record),values:loaded});setTypeId(record.typeId);setSelected(record.id);}
        }else if(pending.kind==='relation'){
          const relation=workspaceRelation(refreshed.workspace,pending.id);if(!relation)throw Error('已提交关系已变化，请保留输入并检查历史。');
          setEditingRelation(structuredClone(relation));setRelationType(relation.typeId);
        }else if(pending.kind==='source'&&pending.wasNew){
          const source=workspaceSource(refreshed.workspace,pending.id);if(!source)throw Error('已提交来源已变化，请保留输入并检查历史。');
          // A newer creation draft must not start editing the source
          // whose earlier receipt was lost.
          if(pending.draftRevision===draftRevision){
            const locator=typeof source.url==='string'?'url':typeof source.uri==='string'?'uri':'archive_id';
            setEditingSource({id:pending.id,locator});
            clearEditorDraft();
          }
        }
        if(!pending.canvasDraft&&pending.kind!=='source'&&pending.draftRevision===draftRevision)clearEditorDraft();
      }
      if(tracked&&pending){if(pending.kind==='record')liveRecordGroup.current=undefined;else if(pending.kind==='relation')liveRelationGroup.current=undefined;else liveSourceGroup.current=undefined;}
      if(trackedPosition&&positionDraft){
        if(refreshed.outcome==='committed'&&positionDraft.input)liveInputs.current.settle(positionDraft.input,'applied');
        const group=positionDraft.group,view=refreshed.workspace.viewEditors.find(item=>item.view.id===group.viewId)?.view,inspection=view&&inspectAuthoredDisplay(view);
        if(!view||!inspection||inspection.status!=='authored'||!group.positions)throw Error('位移目标无法核对，请保留输入。');
        const selected=group.selection.map(item=>inspection.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId));
        if(selected.some(item=>!item))throw Error('位移目标已变化，请保留输入。');
        const first=selected[0]!,base=group.positions.get(first.id),latest=first.position??(refreshed.outcome==='not-committed'?base:undefined);if(!base||!latest)throw Error('位移位置无法核对，请保留输入。');
        const offset=group.axis==='x'?latest.x-base.x:latest.y-base.y;
        group.baseView=structuredClone(view);group.expected=selected.map(item=>structuredClone(item));group.signature=undefined;
        group.baselineAmount=refreshed.outcome==='committed'&&!refreshed.focusContinues?offset:0;
        group.committed=refreshed.outcome==='committed'&&refreshed.focusContinues;group.invalid=true;group.focused=false;group.pending=0;
        recoveredPositionGroups.current.clear();
        for(const [key,other] of relatedPositions){
          if(other!==group){other.baseView=structuredClone(view);other.expected=selected.map(item=>structuredClone(item));other.positions=new Map(selected.map(item=>{const node=item!,seen=other.scenePositions.get(node.id)??node.position,point=node.position??seen;if(!seen||!point)throw Error('位移位置无法核对，请保留输入。');return [node.id,other.axis==='x'?{x:seen.x,y:point.y}:{x:point.x,y:seen.y}];}));other.baselineAmount=0;other.committed=false;other.signature=undefined;other.invalid=true;other.focused=false;other.pending=0;}
          recoveredPositionGroups.current.set(key,other);blockedPositionGroups.current.delete(key);
        }
        batchPositionGroup.current=group;
      }
      if(trackedContext&&contextDraft){liveContextGroups.current.clear();resumedContext.current=undefined;
        if(refreshed.outcome==='committed'&&contextDraft.input)liveInputs.current.settle(contextDraft.input,'applied');
        if(refreshed.outcome==='committed'&&refreshed.focusContinues){const latest=refreshed.workspace.contexts?.find(item=>item.context.id===contextDraft.id),base=contextDraft.group.base;if(!latest||!base)throw Error('专题目标无法核对，请保留输入。');contextDraft.group.committed=true;if(contextDraft.input)liveInputs.current.bindFocus(contextDraft.input.groupId,liveContextGroups.current,contextDraft.groupId,contextDraft.group);
          else liveContextGroups.current.set(contextDraft.groupId,contextDraft.group);
          if(!contextDraft.input)resumedContext.current={session,id:contextDraft.id,groupId:contextDraft.groupId,latest:structuredClone(latest),paths:contextChangedPaths(base,latest)};}}
      if(blockedEntities.some(item=>item.kind==='record'))liveRecordGroup.current=undefined;
      if(blockedEntities.some(item=>item.kind==='relation'))liveRelationGroup.current=undefined;
      livePositionGroups.current.clear();
      if(trackedSingle&&singlePosition){if(refreshed.outcome==='committed'&&singlePosition.input){const view=refreshed.workspace.viewEditors.find(item=>item.view.id===singlePosition.viewId)?.view,inspection=view&&inspectAuthoredDisplay(view),published=singlePosition.displayId&&inspection?.status==='authored'?inspection.config.nodeDisplays.find(item=>item.id===singlePosition.displayId&&item.entityId===singlePosition.recordId)?.position:view?.positions[singlePosition.recordId];if(published)invalidPositionValues.current.confirmIncluded(singlePosition.input,published);liveInputs.current.settle(singlePosition.input,'applied');}
        if(refreshed.outcome==='committed'&&refreshed.focusContinues){singlePosition.group.committed=true;if(singlePosition.input)liveInputs.current.bindFocus(singlePosition.input.groupId,livePositionGroups.current,singlePosition.groupId,singlePosition.group);
          else livePositionGroups.current.set(singlePosition.groupId,singlePosition.group);}else liveInputs.current.rebase(singlePosition.groupId);}
      if(trackedView&&viewDraft)recoverViewInput(liveInputs.current,viewDraft,refreshed);
      if(trackedStyle&&styleDraft)recoverViewInput(liveInputs.current,styleDraft,refreshed);
      if(trackedPin&&pinDraft)recoverViewInput(liveInputs.current,pinDraft,refreshed);
      if(trackedBatch&&batch){searchBatchGroup.current=undefined;if(refreshed.outcome==='committed'&&batch.input)liveInputs.current.settle(batch.input,'applied');
        if(refreshed.outcome==='committed'&&refreshed.focusContinues)batch.group.committed=true;else{batch.group.bases=undefined;batch.group.committed=false;}
        recoveredBatchGroup.current=batch.group;}
      if(tracked&&pending&&literature&&literature.session===session&&pending.kind==='record'&&literature.recordId===pending.id&&refreshed.outcome==='committed'){
        const key=JSON.stringify([session,literature.recordId,literature.fieldId]);setConfirmedLiterature(previous=>({...previous,[key]:literature.title}));
      }
      setWs(refreshed.workspace);
      setExternalRevision(false);setServiceUnavailable(false);
      setHistoryState({key:refreshed.state.key,canUndo:refreshed.state.canUndo,canRedo:refreshed.state.canRedo});
      outcomeDraft.current=undefined;
      outcomeBatch.current=undefined;
      outcomeView.current=undefined;
      outcomeStyle.current=undefined;
      outcomePin.current=undefined;
      outcomePosition.current=undefined;
      outcomeSinglePosition.current=undefined;
      outcomeContext.current=undefined;
      outcomeLiterature.current=undefined;
      setHistoryOutcome(undefined);invalidateRelationChoice();setCanvasTypeChoice(undefined);
      if(!tracked||refreshed.outcome==='committed'){setCanvasLinkCompletion(undefined);setCanvasLinkStart(undefined);setCanvasLinkRetry(undefined);setCanvasLinkReveal(undefined);}
      setNotice((refreshed.outcome==='committed'?'已确认操作提交':'已确认操作未提交')+(refreshed.previewExpired?'；原预览已失效，请重新预览。':liveInputs.current.pending(session).length?'；正在按顺序处理保留的输入。':'，可以继续操作。'));refreshLiveInputs();
      inputResume.current={session,workspace:refreshed.workspace,original:pending?.input??batch?.input??singlePosition?.input??positionDraft?.input??contextDraft?.input??viewDraft?.input??styleDraft?.input??pinDraft?.input,outcome:refreshed.outcome};
      return {outcome:refreshed.outcome,revision:revisionClock.current,superseded:refreshed.superseded,
        graphEmpty:refreshed.workspace.editor.snapshot.records.size===0&&refreshed.workspace.editor.snapshot.relations.size===0,
        config:refreshed.workspace.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined};
    }catch(error){fail(error instanceof Error?error.message:String(error));}
  }
  useLayoutEffect(()=>{
    const resume=inputResume.current;if(!resume||workspace!==resume.workspace)return;
    if(resume.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))return;
    inputResume.current=undefined;liveInputs.current.resume(resume.session,resume.original,resume.outcome);
    setLivePending(count=>count+1);liveQueue.current=liveInputs.current.idle().finally(()=>setLivePending(count=>count-1));
  },[workspace]);
  useEffect(()=>{
    setHistoryState(undefined);
    if(!ws||projectReadOnly)return;
    const key=workspaceCacheKey;let active=true;setHistoryError('');
    void projectService.activateHistory().then(state=>{
      if(!active||cacheKeyRef.current!==key)return;
      setHistoryState({key,canUndo:state.canUndo,canRedo:state.canRedo});
    }).catch(error=>{
      if(active)setHistoryError(`无法准备操作历史：${error instanceof Error?error.message:String(error)}`);
    });
    return ()=>{active=false;};
  },[workspaceCacheKey,workspace?.id,readExchange(workspace?.exchangeState)?.formatVersion,projectReadOnly,historyRetry]);
  function canvasCreationTarget(current:Workspace):CanvasNodeTarget{
    const config=readAuthoredDisplay(current.view);
    if(!Object.hasOwn(current.view,AUTHORED_DISPLAY_KEY)){
      const graph=editorData(current).snapshot;
      if(!graph.records.size&&!graph.relations.size)return {kind:'initial'};
    }
    if(!config)throw Error('请先在当前视图创建图层。');
    const layer=config.layers.find(item=>item.id===authoringLayerRef.current);
    if(!layer)throw Error('请先选择当前编辑层。');
    if(!layer.visible&&layer.id!==revealedEditingLayer)throw Error('目标图层已隐藏，请先显示图层。');
    return {kind:'existing',layerId:layer.id,visible:true,revealed:!layer.visible};
  }
  const appendPlacement=!!canvasCreateDraft&&!autoCanvasCreation&&canvasCreateDraft.target.kind==='existing'&&!historyOutcome;
  const blankCreation:CanvasBlankCreation|undefined=canvasCreateMode&&(!canvasCreateDraft||appendPlacement)&&!projectReadOnly?{
    depth:versionedDepth&&authoringLayer?authoredCanvas.scene?.projection.layers.find(layer=>layer.id===authoringLayer.id)?.depth??0:0,
    layerId:versionedDepth?authoringLayer?.id:undefined,
    onPlace:(position,anchor,project)=>{
      const current=latestWorkspace.current;
      if(!current||!viewScopeId||writingWorkspace.current&&!appendPlacement){setNotice('工作区尚未准备好，请稍后重试。');return;}
      if(versionedDepth&&authoringLayer&&!authoredCanvas.scene?.projection.layers.some(layer=>layer.id===authoringLayer.id)){
        setNotice('图层场景正在准备，请稍后重试。');return;
      }
      if(!position){setNotice('无法在当前图层确定位置，请调整视角后重试。');return;}
      try{
        const target=canvasCreationTarget(current);
        const revision=projectService.historyState()?.revision;if(revision===undefined)throw Error('项目服务尚未连接');
        const draft={viewScope:viewScopeId,position,anchor,target,revision,project};
        if(appendPlacement)creationSession.current?.place(draft);
        else setCanvasCreateDraft(draft);
      }catch(error){setNotice(error instanceof Error?error.message:String(error));}
    },
  }:undefined;
  async function commitCanvasNode(draft:CanvasCreateDraft,name:string,input?:LiveInputReceipt<string>){
    const scope=viewScopeId,session=draftSession,viewId=latestWorkspace.current?.view.id,prior=liveQueue.current;
    let renderId:string;
    const execute=async()=>{if(!input)await prior;const current=latestWorkspace.current;
      if(!draft||!current||projectReadOnly||draft.viewScope!==scope||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||current.view.id!==viewId||writingWorkspace.current)throw Error('工作区已变化，请重新选择位置。');
      const target=canvasCreationTarget(current);
      if(!sameValue(target,draft.target))throw Error('当前图层已变化，请重新选择位置。');
      const ownsInput=()=>{
        try{return current===latestWorkspace.current&&!projectWriteContext.current.readOnly&&modeRef.current==='explore'&&
          session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&current.view.id===viewId&&
          (!input||liveInputs.current.isPublishing(input))&&sameValue(canvasCreationTarget(current),draft.target);}
        catch{return false;}
      };
      const plan=await projectService.previewCanvasNode(current.view.id,{target,position:draft.position,name},draft.revision,ownsInput);
      await commitUnifiedHistory(current,{kind:'edit',operations:[]},ownsInput,undefined,undefined,input,undefined,()=>projectService.commitCanvasNode(plan),{kind:'record',id:plan.record.id,typeId:plan.record.typeId,fieldIds:Object.keys(plan.record.fields),wasNew:true});
      if(input)liveInputs.current.settle(input,'applied');refreshLiveInputs();setFocusContextRenderIds(undefined);setAuthoringLayerId(plan.layerId);setTypeId(plan.typeId);
      renderId=selectSingleDisplay(current.view.id,plan.recordId,plan.displayId);
      setNotice('已创建节点');};
    await (input?liveInputs.current.schedule(input,execute):execute());
    return renderId!;
  }
  function layerForCreation(layerId?:string){
    const layer=layerId?authoredConfig?.layers.find(item=>item.id===layerId):authoringLayer;
    if(!layer)throw Error(layerId?'原目标图层已不存在，请重新选择图层。':'请先创建一个图层。');
    // A focus layer revealed by navigation is the effective target even though its persisted
    // visibility is still false. Pure navigation must not write that flag.
    if(!layer.visible&&layer.id!==revealedEditingLayer)throw Error('请先显示目标图层，或选择一个可见图层。');
    return layer.id;
  }
  async function persistViewChange(edit:WorkspaceViewEdit){
    if(!ws)return;
    await commitUnifiedHistory(ws,edit==='undo'||edit==='redo'?{kind:edit}:
      {kind:'edit',operations:[{type:'view.edit',viewId:ws.view.id,operations:[edit]}]});
    if(mode==='position')clearEditorDraft();
    if(edit!=='undo'&&edit!=='redo')setNotice('已保存布局','confirmation');
  }
  async function commitCitation(edit:CitationEdit){
    const session=draftSession;await liveQueue.current;const current=latestWorkspace.current;
    if(!current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||projectReadOnly||writingWorkspace.current)throw Error('当前工作区暂时不能保存引文，请稍后重试。');
    setSavingCitation(true);
    try{
      const sameSession=()=>session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
      await commitUnifiedHistory(current,{kind:'edit',operations:[edit]},()=>sameSession()&&current===latestWorkspace.current);
      if(!sameSession())return;
      if(edit.type==='source.version.upsert')clearEditorDraft();
      setNotice(edit.type==='source.version.upsert'?'已保存正文版本':'已保存引文');
    }finally{setSavingCitation(false);}
  }
  const selectedAppearances=appearances.get(selected)??0;
  const selectedRecord=snapshot?.records.get(selected),selectedName=getName(selectedRecord,ws?.presentation),chosenType=types.find(x=>x.id===typeId),chosenRelation=relationTypes.find(x=>x.id===relationType);
  useEffect(()=>{
    if(mode!=='record'||!selectedRecord)return;
    if(recordDraftTarget?.session===draftSession&&recordDraftTarget.record.id===selectedRecord.id)return;
    const cached=focusDraftCache.current.get(focusDraftKey(draftSession,selectedRecord.id));
    if(cached&&cached.session===draftSession){
      liveRecordGroup.current=undefined;
      setRecordDraftTarget({session:draftSession,record:cached.record,values:cached.values});
      setTypeId(cached.record.typeId);setValues(cached.values);
      if(cached.dirtyBase)markEditorDraft();else clearEditorDraft();
      return;
    }
    const record=structuredClone(selectedRecord),loaded=Object.fromEntries(Object.entries(record.fields).map(([key,value])=>[key,fieldText(value)]));
    for(const field of types.find(type=>type.id===record.typeId)?.fields??[]){
      const pending=invalidRecordValues.current.get(JSON.stringify([draftSession,record.id,field.id]));if(pending!==undefined)loaded[field.id]=pending;
    }
    liveRecordGroup.current=undefined;setRecordDraftTarget({session:draftSession,record,values:loaded});setTypeId(record.typeId);setValues(loaded);clearEditorDraft();
  },[mode,selected,draftSession]);
  useEffect(()=>{
    const target=recordDraftTargetRef.current;
    if(mode!=='record'||!target||target.session!==draftSession||!editorDraftDirtyBaseRef.current)return;
    focusDraftCache.current.set(focusDraftKey(draftSession,target.record.id),{session:draftSession,record:target.record,values,dirtyBase:true});
  },[values,recordDraftTarget,draftSession,editorDraftRevision,mode]);
  useEffect(()=>{
    if(mode!=='record'||!selectedRecord||!recordDraftTarget||recordDraftTarget.session!==draftSession||recordDraftTarget.record.id!==selectedRecord.id||liveRecordGroup.current||livePending)return;
    if(preserveRecoveredRecordDraft.current?.session===draftSession&&preserveRecoveredRecordDraft.current.id===selectedRecord.id){preserveRecoveredRecordDraft.current=undefined;return;}
    const loaded=Object.fromEntries(Object.entries(selectedRecord.fields).map(([key,value])=>[key,fieldText(value)]));
    for(const field of types.find(type=>type.id===selectedRecord.typeId)?.fields??[]){const pending=invalidRecordValues.current.get(JSON.stringify([draftSession,selectedRecord.id,field.id]));if(pending!==undefined)loaded[field.id]=pending;}
    setRecordDraftTarget({session:draftSession,record:structuredClone(selectedRecord),values:loaded});setTypeId(selectedRecord.typeId);setValues(loaded);
  },[mode,selectedRecord,recordDraftTarget?.record.id,draftSession,livePending]);
  useEffect(()=>{
    if(mode!=='relation'||!editingRelation||liveRelationGroup.current||livePending||editorDraftDirty)return;
    const relation=snapshot?.relations.get(editingRelation.id);if(!relation)return;
    const loaded=Object.fromEntries(Object.entries(relation.fields).map(([key,value])=>[key,fieldText(value)]));
    for(const field of relationTypes.find(type=>type.id===relation.typeId)?.fields??[]){const pending=invalidRelationValues.current.get(JSON.stringify([draftSession,relation.id,field.id]));if(pending!==undefined)loaded[field.id]=pending;}
    setEditingRelation(structuredClone(relation));setRelationValues(loaded);setRelRoles(structuredClone(relation.roles));
  },[mode,editingRelation?.id,snapshot,livePending,editorDraftDirty,draftSession]);
  const defaultRelation:RelationTypeDefinition={id:'relation.default.pending',version:1,label:'待分类关系',
    roles:{source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}},fields:[]};
  const relationDraftType=chosenRelation??(!relationType&&!editingRelation?defaultRelation:undefined);
  function buildFieldReferenceOptions(project:Workspace|null|undefined,data?:EditorPanelData,config?:AuthoredDisplayConfig){
    const graph=data?.snapshot,recordTypes=data?.recordTypes;
    const layerNames=new Map(config?.layers.map(layer=>[layer.id,layer.name])),recordLayers=new Map<string,Set<string>>();
    for(const display of config?.nodeDisplays??[]){const name=layerNames.get(display.layerId);if(!name)continue;const names=recordLayers.get(display.entityId)??new Set<string>();names.add(name);recordLayers.set(display.entityId,names);}
    return {
      'source-reference':disambiguateOptions([...graph?.sources.values()??[]].map(source=>{const locator=[source.archive_id,source.uri,source.url].find(value=>typeof value==='string'&&value.trim());return {id:source.id,label:referenceText(source.title)||'未命名来源',context:[referenceText(source.date),referenceText(locator,96)].filter(Boolean).join(' · ')};})),
      'record-reference':disambiguateOptions([...graph?.records.values()??[]].map(record=>{const label=getName(record,project?.presentation)||'未命名记录',type=recordTypes?.get(record.typeId);const details=(type?.fields??[]).flatMap(field=>{if(['record-reference','source-reference','source-reference-list'].includes(field.dataType))return [];const value=referenceText(record.fields[field.id],48);return value&&value!==label?[value]:[];});const layers=[...recordLayers.get(record.id)??[]].slice(0,2);return {id:record.id,label,context:[type?.label,...layers,...new Set(details)].filter(Boolean).slice(0,5).join(' · ')};})),
    };
  }
  const fieldReferences=useMemo(()=>buildFieldReferenceOptions(ws,panelData,authoredConfig),[panelData,ws?.presentation,authoredConfig]);
  const referenceRecordNames=useMemo(()=>new Map(fieldReferences['record-reference'].map(option=>[option.id,option.label])),[fieldReferences]);
  const referenceSourceNames=useMemo(()=>new Map(fieldReferences['source-reference'].map(option=>[option.id,option.label])),[fieldReferences]);
  async function editFieldLiterature(recordId:string,fieldId:string,action:{kind:'add'|'remove';sourceId:string}|{kind:'create';title:string}){
    const session=draftSession;
    let createdSourceId:string|undefined;
    setLivePending(count=>count+1);
    const pending=liveQueue.current.then(async()=>{
    const current=latestWorkspace.current;
    if(!current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||selectedRecordRef.current!==recordId)throw Error('项目或选中对象已变化，请重新操作');
    if(projectWriteContext.current.readOnly)throw Error('当前项目不可编辑');
    const record=workspaceRecord(current,recordId);
    if(!record)throw Error('资料已变化，请重新操作');
    const plan=await projectService.previewSourceAuthoring({kind:'field-literature',value:{recordId,fieldId,action}});
    if(action.kind==='create')createdSourceId=plan.summary.sourceId;
    liveRecordGroup.current=undefined;
    await commitUnifiedHistory(current,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitSourceAuthoring(plan),{kind:'record',id:recordId,typeId:record.typeId,fieldIds:[fieldId]});
    if(action.kind==='create')changeLiteratureDraft(JSON.stringify([session,recordId,fieldId]),'');
    });
    liveQueue.current=pending.catch(()=>{});
    try{await pending;}catch(error){if(error instanceof ProjectEditOutcomeError&&error.originating&&action.kind==='create'&&createdSourceId&&(!outcomeLiterature.current||outcomeLiterature.current.session!==session)&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))outcomeLiterature.current={session,recordId,fieldId,sourceId:createdSourceId,title:action.title.trim()};throw error;}finally{setLivePending(count=>count-1);}
  }
  function referencesFor(field:FieldDefinition){
    if(field.dataType==='source-reference-list')return fieldReferences['source-reference'];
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
  const pickedOrigin=linkPick&&linkPick.selection===canvasSelection&&linkPick.scope===viewScopeId&&linkPick.revision===revision
    ?canvasSelection[0]:undefined;
  function startCanvasLink(){
    if(canvasLinkMode)return;
    changeMode('explore',false,()=>{
      setCanvasLinkMode(true);
      setLinkPick(undefined);
      // Changing mode can wait for a write or a draft dialog. Recheck the
      // original click against the live selection before adopting either end.
      if(!pickedOrigin?.nodeDisplayId||!ws||canvasSelectionRef.current!==canvasSelection||
        canvasSelectionScope.current!==viewScopeId||revisionClock.current!==revision){
        resetCanvasLink(false);
        return;
      }
      setCanvasLinkStart({session:draftSession,viewId:ws.view.id,recordId:pickedOrigin.recordId,nodeDisplayId:pickedOrigin.nodeDisplayId,
        name:referenceRecordNames.get(pickedOrigin.recordId)??'未命名节点'});
    });
  }
  function selectCanvasRecord(id:string|null,renderId?:string,additive=false,options:SelectOptions={}){
    const {discardPosition=false,afterLive=false,discardLiterature=false,fromSearch=false}=options;
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    if(!afterLive&&livePending){const session=draftSession,viewId=ws?.view.id,selection=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&sameValue(selection,canvasSelectionRef.current)&&modeRef.current===sourceMode)selectCanvasRecordRef.current?.(id,renderId,additive,{...options,afterLive:true});});return;}
    if(!discardLiterature&&mode==='record'&&Object.values(literatureDraftsRef.current).some(value=>!!value.trim())&&id!==selected){
      const session=draftSession,viewId=ws?.view.id,selection=structuredClone(canvasSelectionRef.current),revision=draftClock.current;
      requestDraftAction({kind:'record',session,recordId:selected},true,'target',()=>{if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||!sameValue(selection,canvasSelectionRef.current)||draftClock.current!==revision||id&&!workspaceHas(latestWorkspace.current,'records',id))return;clearLiteratureDrafts();selectCanvasRecordRef.current?.(id,renderId,additive,{...options,afterLive:true,discardLiterature:true});});return;
    }
    if(!discardPosition&&positionHistoryDraft&&!hasActiveCoordinateInput()&&id!==selected){
      const session=draftSession,viewId=ws?.view.id,selection=structuredClone(canvasSelectionRef.current),revision=draftClock.current;
      requestDraftAction(positionOwner,true,'target',()=>{if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||!sameValue(selection,canvasSelectionRef.current)||draftClock.current!==revision||id&&!workspaceHas(latestWorkspace.current,'records',id))return;setPositionHistoryDraft(false);selectCanvasRecordRef.current?.(id,renderId,additive,{...options,afterLive:true,discardPosition:true});});return;
    }
    if(canvasLinkMode){
      if(!id||!renderId||!ws||writingWorkspace.current||canvasTargetRun.current||canvasTypeLocked)return;
      const current=latestWorkspace.current,inspected=current&&inspectAuthoredDisplay(current.view);
      const node=inspected?.status==='authored'&&current?.view.id===ws.view.id?inspected.config.nodeDisplays.find(candidate=>
        candidate.entityId===id&&JSON.stringify(['node-display',current.view.id,candidate.id])===renderId):undefined;
      if(!node||!current){setNotice('请点选当前视图中的具体节点显示。');return;}
      if(canvasLinkStart&&(canvasLinkStart.session!==draftSession||canvasLinkStart.viewId!==current.view.id||
        inspected?.status!=='authored'||!inspected.config.nodeDisplays.some(candidate=>candidate.id===canvasLinkStart.nodeDisplayId&&candidate.entityId===canvasLinkStart.recordId))){
        setCanvasLinkStart(undefined);setNotice('原起点已变化，请重新选择。');return;
      }
      if(canvasLinkStart?.recordId===id){
        setNotice('请选择另一个节点作为终点。');return;
      }
      if(!canvasLinkStart||canvasLinkStart.recordId===id){
        invalidateRelationChoice();setCanvasLinkRetry(undefined);setCanvasLinkReveal(undefined);
        setCanvasLinkStart({session:draftSession,viewId:current.view.id,recordId:id,nodeDisplayId:node.id,name:referenceRecordNames.get(id)??'未命名节点'});
        const next=[{recordId:id,renderId,nodeDisplayId:node.id}];canvasSelectionRef.current=next;setCanvasSelection(next);
        setSearchPicked(fromSearch?[renderId]:[]);setSelected(id);setSelectedNodeRenderId(renderId);setNotice('');
      }else{
        invalidateRelationChoice();setCanvasLinkRetry(undefined);
        if(viewScopeId&&fromSearch&&inspected?.status==='authored'&&inspected.config.layers.some(layer=>layer.id===node.layerId&&!layer.visible))
          setCanvasLinkReveal({viewScope:viewScopeId,layerId:node.layerId,nodeDisplayId:node.id});
        void finishCanvasLink(current,canvasLinkStart.nodeDisplayId,node.id);
      }
      return;
    }
    if(!relationRolePick||activeRelationRole===null){
      const current=canvasSelectionRef.current.length?canvasSelectionRef.current:selected?[{recordId:selected,...(selectedNodeRenderId?{renderId:selectedNodeRenderId}:{})}]:[];
      const previous=authoredConfig?current.filter(item=>!!item.renderId):current;
      const selectedDisplay=renderId?authoredCanvas.scene?.graph.nodes.find(node=>node.renderId===renderId&&'nodeDisplayId' in node):undefined;
      const configuredDisplay=renderId&&ws?authoredConfig?.nodeDisplays.find(node=>JSON.stringify(['node-display',ws.view.id,node.id])===renderId&&node.entityId===id):undefined;
      const next=updateCanvasSelection(previous,id?{recordId:id,...(renderId?{renderId}:{}),
        ...(selectedDisplay&&'nodeDisplayId' in selectedDisplay?{nodeDisplayId:selectedDisplay.nodeDisplayId}:configuredDisplay?{nodeDisplayId:configuredDisplay.id}:{})}:null,additive?'toggle':'replace');
      const lead=next.at(-1),leadId=lead?.recordId??null,leadRenderId=lead?.renderId;
      if(layerWorkspaceMode==='preview'&&authoredConfig){
        if(pendingLayerFocus.current||pendingLayerReturn.current)return;
        const target=lead&&authoredConfig.nodeDisplays.find(node=>node.id===lead.nodeDisplayId&&node.entityId===lead.recordId);
        if(lead&&!target)return;
        if(!inspectReadingDisplay(target,fromSearch,!!options.pick))return;
      }
      if(!fromSearch&&configuredDisplay&&configuredDisplay.layerId===canvasLayerId&&leadRenderId===renderId)adoptCanvasLayer();
      if(options.pick&&leadRenderId){
        // Picking a peer in focus mode must not rebuild its fan under the
        // pointer. In overhead, a preview on the rim is not a dive.
        const holdFocus=displayedPlan?.scope==='focus'&&authoredCanvas.scene?.graph.nodes.some(n=>n.renderId===leadRenderId);
        const holdPlane=displayedPlan?.scope==='overhead'&&displayedPlan.layerId!==configuredDisplay?.layerId;
        const held=options.pick==='select'&&(holdFocus||holdPlane)?displayedPlan:undefined;
        setPick({view:viewScopeId,scope:previewReading?.scope,selection:next,held,
          intent:{renderId:leadRenderId,center:options.pick==='center',layout:held?.scope==='focus'?readingContextOf(held):undefined}});
      }else setPick(undefined);
      setLinkPick(layerWorkspaceMode==='edit'&&viewScopeId&&(options.pick||fromSearch)&&!additive&&next.length===1&&lead?.nodeDisplayId
        ?{selection:next,revision:revisionClock.current,scope:viewScopeId}:undefined);
      canvasSelectionRef.current=next;setCanvasSelection(next);
      setSearchPicked(prior=>fromSearch&&renderId?(additive?(next.some(item=>item.renderId===renderId)?[...new Set([...prior,renderId])]:prior.filter(item=>item!==renderId)):[renderId]):[]);
      const display=leadRenderId?authoredCanvas.scene?.graph.nodes.find(node=>node.renderId===leadRenderId):undefined;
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
  selectCanvasRecordRef.current=selectCanvasRecord;
  async function offerRelationChoice(current:Workspace,layerId:string,candidates:RelationEntity[],detail:Pick<RelationChoiceState,'canvas'|'form'>,verified?:Readonly<Record<string,unknown>>){
    const key=cacheKeyRef.current,draftRevision=draftClock.current,activeLayerId=authoringLayerRef.current,generation=relationChoiceGeneration.current,
      baseline=verified??await projectService.verifiedSnapshot();
    if(latestWorkspace.current!==current||key!==cacheKeyRef.current||draftClock.current!==draftRevision||!detail.canvas&&authoringLayerRef.current!==activeLayerId||relationChoiceGeneration.current!==generation||writingWorkspace.current)throw Error('工作区或输入已变化，请重新操作。');
    const single=candidates.length===1?candidates[0]:undefined;
    const bindings=single&&detail.form?referenceBindingsFor(detail.form.draft.roles,relationDisplayChoices,single.roles):{};
    const choice:RelationChoiceState={workspace:current,baseline,key,layerId,activeLayerId,draftRevision,generation,
      candidates:structuredClone(candidates),selected:single?.id??'',bindings,...detail};
    setRelationChoice(choice);
    const only=choice.candidates.length===1?choice.candidates[0]:undefined;
    // An exact pair already present here has no second reference action.
    // Keep the submitted roles and fields in the one remaining decision.
    if(only&&canExtendPair(choice,only)&&matchingDisplays(choice,only).length===1)
      editCandidate(choice,only,true);
  }
  function canExtendPair(choice:RelationChoiceState,candidate:RelationEntity){
    return choice.form?samePair(candidate,choice.form.draft):!!directPair(candidate);
  }
  const directChoices=relationChoice?.candidates.filter(candidate=>canExtendPair(relationChoice,candidate))??[];
  const choiceTarget=directChoices.find(candidate=>candidate.id===relationChoice?.selected);
  const choiceDisplays=choiceTarget?authoredConfig?.relationDisplays.filter(display=>
    display.relationId===choiceTarget.id&&display.layerId===relationChoice?.layerId)??[]:[];
  const alreadyShown=choiceDisplays.length>0;
  const referenceCandidate=relationChoice?.candidates.find(candidate=>candidate.id===relationChoice.selected);
  const referenceBindings=relationChoice&&referenceCandidate&&authoredConfig?
    relationDisplayBindings(authoredConfig,referenceCandidate,relationChoice):[];
  const referenceUnready=referenceBindings.filter(binding=>!binding.nodeDisplayId);
  function relationLocations(relationId:string):SemanticLocation[]{
    const rows=(ws?.viewEditors??[]).flatMap(editor=>{
      const inspected=inspectAuthoredDisplay(editor.view);
      if(inspected.status!=='authored')return [];
      const {layers,relationDisplays}=inspected.config;
      return relationDisplays.filter(item=>item.relationId===relationId).map(display=>{
        const layer=layers.find(item=>item.id===display.layerId);
        return {id:JSON.stringify([editor.view.id,display.id]),viewId:editor.view.id,display,
          label:`${editor.view.label||'未命名视图'} / ${layer?.name??'未命名图层'}`};
      });
    });
    return disambiguateOptions(rows).map(({viewId,display,label})=>({viewId,display,name:label}));
  }
  function matchingDisplays(choice:RelationChoiceState,relation:RelationEntity){
    const canvas=choice.canvas;
    return authoredConfig?.relationDisplays.filter(display=>
      display.relationId===relation.id&&display.layerId===choice.layerId&&(!canvas||
      [canvas.sourceDisplayId,canvas.targetDisplayId].every(id=>display.branches.some(branch=>branch.nodeDisplayId===id))))??[];
  }
  function editCandidate(choice:RelationChoiceState,relation:RelationEntity,direct=false){
    const canvas=choice.canvas;
    const source=canvas&&authoredConfig?.nodeDisplays.find(node=>node.id===canvas.sourceDisplayId)?.entityId;
    const target=canvas&&authoredConfig?.nodeDisplays.find(node=>node.id===canvas.targetDisplayId)?.entityId;
    const seed=choice.form?.draft;
    // Drawing implies a visible line at the picked endpoints. A form can
    // also add a judgment without drawing. Keep both intentions explicit.
    const offerReference=!direct&&authoredConfig&&
      !authoredConfig.relationDisplays.some(d=>d.layerId===choice.layerId&&d.relationId===relation.id)&&
      relationDisplayBindings(authoredConfig,relation,choice).every(binding=>binding.nodeDisplayId);
    setSemanticDraft({workspace:choice.workspace,relation,choice,direct,
      reference:offerReference?{layerName:layerName(choice.layerId),checked:!!canvas}:undefined,
      seed,pair:source&&target?[source,target]:seed&&directPair(seed)});
  }
  function cancelSemantic(){
    if(semanticDraft?.direct){
      invalidateRelationChoice();
      setCanvasLinkReveal(undefined);
    }
    setSemanticDraft(undefined);
  }
  async function saveSemantic(value:RelationSemantic,publish?:RelationTypeDefinition,reference=false,visibility?:VisibilityChoice){
    if(!semanticDraft||projectReadOnly||layerWorkspaceMode!=='edit')throw Error('请切换到编辑模式。');
    const {workspace:current,relation,choice,remove,item}=semanticDraft;
    if(choice)await checkRelationChoice(choice);
    const guard=()=>latestWorkspace.current===current&&sameValue(workspaceRelation(current,relation.id),relation);
    if(!guard())throw Error('关系已变化，请取消后重新打开。');
    const target={relationId:relation.id,expectedRevision:relation.revision??0};
    const operation=remove?{type:'relation.semantic.remove',...target,semanticId:value.id}:
      {type:'relation.semantic.upsert',...target,value};
    const operations:unknown[]=publish?[{type:'schema.relation.publish',value:publish},operation]:[operation];
    if(visibility?.toggled.size){
      operations.push(...changedAppearances(relation,relationLocations(relation.id),value.id,visibility));
    }
    let addedDisplayId:string|undefined;
    if(reference){
      if(!choice||!semanticDraft.reference||!authoredConfig)throw Error('目标图层已变化，请重新选择。');
      const display=referenceDisplay(relation.id,choice.layerId,relationDisplayBindings(authoredConfig,relation,choice),()=>crypto.randomUUID());
      const appearance=visibility?.onlyAdded?{...display,semanticIds:[value.id]}:display;
      operations.push({type:'view.edit',viewId:current.view.id,operations:[appearance]});
      addedDisplayId=display.id;
    }
    await commitUnifiedHistory(current,{kind:'edit',operations},guard);
    setSemanticDraft(undefined);
    if(choice){
      invalidateRelationChoice();
      if(choice.canvas)resetCanvasLink(true);
      if(choice.form){showRelation('',true,true);clearEditorDraft();setMode('explore');}
      // The edit is shared. Keep the inspection local to the concrete
      // occurrence that the author used to start the operation.
      const occurrences=matchingDisplays(choice,relation);
      const displayId=addedDisplayId??(occurrences.length===1?occurrences[0]!.id:undefined);
      openRelationLine(relation.id,displayId?relationDisplayRenderId(current.view.id,displayId):undefined);
    }
    setNotice((remove?'已移除这条判断':item?'已更新这条判断':addedDisplayId&&choice?'已添加判断并引用到「'+layerName(choice.layerId)+'」':'已在原关系上添加判断')+'，可撤销。','confirmation');
  }
  async function checkRelationChoice(choice:RelationChoiceState){
    const current=latestWorkspace.current;
    if(!current||current!==choice.workspace||cacheKeyRef.current!==choice.key||draftClock.current!==choice.draftRevision||!choice.canvas&&authoringLayerRef.current!==choice.activeLayerId||relationChoiceGeneration.current!==choice.generation||projectReadOnly||layerWorkspaceMode!=='edit'||
      !sameValue(readExchange(current.exchangeState),choice.baseline))throw Error('工作区或候选关系已变化，请取消后重新选择；输入仍然保留。');
    if(latestWorkspace.current!==current||draftClock.current!==choice.draftRevision||!choice.canvas&&authoringLayerRef.current!==choice.activeLayerId||relationChoiceGeneration.current!==choice.generation||cacheKeyRef.current!==choice.key)throw Error('工作区或输入已变化，请取消后重新选择；输入仍然保留。');
    return current;
  }
  // Naming always works on the committed placeholder. A failed write must
  // leave the participant draft alone, and a typed relation needs no prompt.
  function nameNewLink(workspace:Workspace,relation:RelationEntity|undefined){
    if(!relation||!isBlankCanvasLink(relation,workspace.editor.schema.getRelationType(relation.typeId)))return false;
    setSemanticDraft({workspace,relation,pair:[relation.roles.source![0]!,relation.roles.target![0]!],replacePlaceholder:true});
    return true;
  }
  function canvasRelationNotice(current:Workspace,sourceDisplayId:string,targetDisplayId:string,reference:boolean,naming=false){
    const inspection=inspectAuthoredDisplay(current.view);
    if(inspection.status==='authored'){
      const hidden=[sourceDisplayId,targetDisplayId].some(id=>{
        const node=inspection.config.nodeDisplays.find(item=>item.id===id);
        return node&&inspection.config.layers.some(layer=>layer.id===node.layerId&&!layer.visible);
      });
      if(hidden)return `${reference?'已引用已有关系':'已建立关系'}；端点所在图层已隐藏，显示该图层后可查看完整连线。`;
    }
    return reference?'已引用已有关系':naming?'已建立关系，尚未命名':'已建立关系，可继续选择下一条线的起点。';
  }
  async function acceptRelationChoice(kind:'reference'|'new'){
    const choice=relationChoice;if(!choice||writingWorkspace.current||relationChoiceBusyRef.current)return;
    relationChoiceBusyRef.current=true;setRelationChoiceBusy(true);
    try{
      const current=await checkRelationChoice(choice);
      if(kind==='new'){
        if(choice.canvas){
          const endpoints=choice.canvas;invalidateRelationChoice();
          await beginCanvasNew(current,endpoints.sourceDisplayId,endpoints.targetDisplayId,{previous:choice.baseline});return;
        }
        else if(choice.form){await commitNewRelation(current,choice.form.draft,choice.form.defaultType);}
      }else{
        const relation=choice.candidates.find(item=>item.id===choice.selected),live=relation&&workspaceRelation(current,relation.id);
        if(!relation||!live||!sameValue(live,relation))throw Error('候选关系已变化，请重新选择。');
        await liveInputs.current.idle();
        if(liveInputs.current.hasUnprocessed(JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])))throw Error('请先核对并处理已接受的输入。');
        const preview=await projectService.previewRelationReference({viewId:current.view.id,relationId:relation.id,layerId:choice.layerId,bindings:choice.bindings,...(choice.canvas?{canvas:choice.canvas}:{})});
        await checkRelationChoice(choice);
        if(writingWorkspace.current)throw Error('请等待当前工作区操作完成。');
        writingWorkspace.current=true;
        try{const result=await projectService.commitRelationReference(preview);setWs(result.workspace);
          setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});}
        finally{writingWorkspace.current=false;}
        if(choice.canvas){setCanvasLinkStart(undefined);setCanvasLinkReveal(undefined);}
        else{showRelation('',true,true);clearEditorDraft();}
      }
      invalidateRelationChoice();setNotice(choice.canvas?canvasRelationNotice(current,choice.canvas.sourceDisplayId,choice.canvas.targetDisplayId,kind==='reference'):kind==='reference'?'已引用已有关系':'已建立关系');
    }catch(error){const message=error instanceof Error?error.message:String(error);
      if(cacheKeyRef.current===choice.key&&latestWorkspace.current?.view.id===choice.workspace.view.id)
        setRelationChoice({...choice,error:/stale|baseline changed|其他标签页|缓存已变化/i.test(message)?'工作区已变化，请取消后重新选择；输入仍然保留。':message,
          ...(error instanceof ProjectEditOutcomeError?{outcome:error.outcome}:{})});}
    finally{relationChoiceBusyRef.current=false;setRelationChoiceBusy(false);}
  }
  async function checkCanvasPending(pending:CanvasLinkPending,verified?:Readonly<Record<string,unknown>>){
    const current=latestWorkspace.current;
    if(!current||pending.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||current.view.id!==pending.viewId||pending.generation!==relationChoiceGeneration.current||projectReadOnly)
      throw Error('项目或视图已变化，请重新选择两端。');
    const inspected=inspectAuthoredDisplay(current.view);
    if(inspected.status!=='authored'||!inspected.config.nodeDisplays.some(node=>node.id===pending.sourceDisplayId&&node.entityId===pending.sourceRecordId&&node.layerId===pending.layerId)||
      !inspected.config.nodeDisplays.some(node=>node.id===pending.targetDisplayId&&node.entityId===pending.targetRecordId))
      throw Error('选中的节点显示已变化，请重新选择两端。');
    // Only the uninterrupted default selection can use the verified target
    // read. Retries, explicit choices and detail forms always read again.
    const baseline=verified??await projectService.verifiedSnapshot();
    if(pending.generation!==relationChoiceGeneration.current||pending.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||
      latestWorkspace.current!==current||!sameValue(baseline,pending.baseline))
      throw Error('工作区已变化，请保留输入并重新选择两端。');
    return current;
  }
  async function commitCanvasTyped(current:Workspace,pending:CanvasLinkPending,selection:{kind:'type';id:string}|{kind:'new'},automatic=false){
    await liveInputs.current.idle();
    if(liveInputs.current.hasUnprocessed(pending.session))throw Error('请先核对并处理已接受的输入。');
    const draftRevision=draftClock.current;
    const ownsInput=()=>pending.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&
      !projectWriteContext.current.readOnly&&pending.generation===relationChoiceGeneration.current&&latestWorkspace.current===current&&
      current.view.id===pending.viewId&&modeRef.current==='explore'&&draftClock.current===draftRevision&&
      !liveInputs.current.hasUnprocessed(pending.session)&&canvasLinkStartRef.current?.nodeDisplayId===pending.sourceDisplayId&&
      canvasLinkStartRef.current?.recordId===pending.sourceRecordId;
    if(!ownsInput())throw Error('项目或输入已变化，请重新选择两端。');
    const preview=await projectService.previewCanvasLink({viewId:pending.viewId,sourceDisplayId:pending.sourceDisplayId,targetDisplayId:pending.targetDisplayId,selection},automatic?{ownsInput}:undefined);
    if(!ownsInput())throw Error('项目或输入已变化，请重新选择两端。');
    if(preview.requiresDetails){
      if(selection.kind!=='type')throw Error('关系类型尚未准备好');
      setCanvasTypeChoice(undefined);setCanvasLinkCompletion(pending);setCanvasLinkMode(false);setRelationType(selection.id);
      setEditingRelation(undefined);setRelRoles(preview.roles);setRelationValues({});setRelationDisplayChoices({});setMode('relation');
      setNotice('');return;
    }
    if(writingWorkspace.current)throw Error('请等待当前工作区操作完成。');
    writingWorkspace.current=true;setCanvasCommitPending(true);
    let naming=false;
    try{const result=await projectService.commitCanvasLink(preview);setWs(result.workspace);
      if(selection.kind==='new'||selection.id.startsWith('relation.default.')){
        const added=[...result.workspace.editor.snapshot.relations.values()].filter(r=>!current.editor.snapshot.relations.has(r.id));
        naming=added.length===1&&nameNewLink(result.workspace,added[0]);
      }
      setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});}
    finally{writingWorkspace.current=false;setCanvasCommitPending(false);}
    if(pending.generation===relationChoiceGeneration.current){setCanvasTypeChoice(undefined);setCanvasLinkStart(undefined);setCanvasLinkReveal(undefined);setNotice(canvasRelationNotice(current,pending.sourceDisplayId,pending.targetDisplayId,false,naming));}
  }
  async function runCanvasTyped(pending:CanvasLinkPending,selection:{kind:'type';id:string}|{kind:'new'},verified?:Readonly<Record<string,unknown>>){
    if(canvasTypeBusyRef.current)return;
    const run=Symbol('canvas-link');canvasTypeRun.current=run;canvasTypeBusyRef.current=true;setCanvasTypeBusy(true);
    try{
      const current=await checkCanvasPending(pending,verified);
      await commitCanvasTyped(current,pending,selection,verified!==undefined);
    }
    catch(error){if(pending.generation===relationChoiceGeneration.current&&pending.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===pending.viewId)
      setCanvasTypeChoice({pending,selection,error:error instanceof Error?error.message:String(error),...(error instanceof ProjectEditOutcomeError?{outcome:error.outcome}:{})});}
    finally{if(canvasTypeRun.current===run){canvasTypeRun.current=undefined;canvasTypeBusyRef.current=false;setCanvasTypeBusy(false);}}
  }
  async function beginCanvasNew(current:Workspace,sourceDisplayId:string,targetDisplayId:string,
    targetRead:{previous:unknown}|{verified:Readonly<Record<string,unknown>>}){
    const config=readAuthoredDisplay(current.view);
    if(!config)throw Error('当前图层不可用');
    const source=config.nodeDisplays.find(node=>node.id===sourceDisplayId),target=config.nodeDisplays.find(node=>node.id===targetDisplayId);
    if(!source||!target)throw Error('节点显示已变化，请重新选择。');
    const session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]),viewId=current.view.id,generation=relationChoiceGeneration.current;
    const captured='verified' in targetRead?targetRead.verified:targetRead.previous;
    if(latestWorkspace.current!==current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||current.view.id!==viewId||generation!==relationChoiceGeneration.current)throw Error('项目或视图已变化，请重新选择。');
    const pending:CanvasLinkPending={session,viewId,generation,sourceDisplayId,targetDisplayId,sourceRecordId:source.entityId,targetRecordId:target.entityId,layerId:source.layerId,baseline:captured};
    const pref=readExchange(current.exchangeState)?.mailuoEditorPreferences;
    const preference=pref&&typeof pref==='object'&&!Array.isArray(pref)?pref as Record<string,unknown>:undefined;
    if(pref!==undefined&&(!preference||preference.format!=='mailuo-editor-preferences'||preference.version!==1||
      preference.defaultCanvasRelationTypeId!==undefined&&(typeof preference.defaultCanvasRelationTypeId!=='string'||!preference.defaultCanvasRelationTypeId.trim()))){
      setCanvasTypeChoice({pending,selection:null,error:'项目连线设置包含无法识别的数据，请先检查。'});return;
    }
    const saved=typeof preference?.defaultCanvasRelationTypeId==='string'?preference.defaultCanvasRelationTypeId:undefined;
    const selected=saved;
    if(selected&&!current.editor.schema.getRelationType(selected)){
      setCanvasTypeChoice({pending,selection:null,error:'项目原来的默认关系类型已不存在，请明确选择类型。'});return;
    }
    const selection=selected?{kind:'type' as const,id:selected}:{kind:'new' as const};
    // The project has a valid default, or this is an unnamed new link.
    // Only ask for a choice when the saved preference cannot be used.
    await runCanvasTyped(pending,selection,'verified' in targetRead?targetRead.verified:undefined);
  }
  async function finishCanvasLink(current:Workspace,sourceDisplayId:string,targetDisplayId:string){
    if(canvasTargetRun.current)return;
    const run=Symbol('canvas-target');canvasTargetRun.current=run;setCanvasTargetChecking(true);
    const session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]),viewId=current.view.id,generation=relationChoiceGeneration.current;
    let sourceRecordId:string|undefined,targetRecordId:string|undefined;
    try{
      const config=readAuthoredDisplay(current.view);
      if(!config)throw Error('当前图层不可用');
      const source=config.nodeDisplays.find(node=>node.id===sourceDisplayId),target=config.nodeDisplays.find(node=>node.id===targetDisplayId);
      if(!source||!target)throw Error('节点显示已变化，请重新选择。');
      const sourceLayerId=source.layerId;
      sourceRecordId=source.entityId;targetRecordId=target.entityId;setCanvasLinkRetry(undefined);
      const {candidates,baseline}=await projectService.verifiedCanvasTarget(source.entityId,target.entityId);
      if(canvasTargetRun.current!==run||generation!==relationChoiceGeneration.current)return;
      if(candidates.length){await offerRelationChoice(current,sourceLayerId,candidates,{canvas:{sourceDisplayId,targetDisplayId}},baseline);return;}
      await beginCanvasNew(current,sourceDisplayId,targetDisplayId,{verified:baseline});
    }catch(error){const message=error instanceof Error?error.message:String(error);
      if(session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&generation===relationChoiceGeneration.current){
        if(sourceRecordId&&targetRecordId)setCanvasLinkRetry({session,viewId,sourceDisplayId,targetDisplayId,sourceRecordId,targetRecordId,error:message});
        setNotice(`关系未建立：${message}`);
      }}
    finally{if(canvasTargetRun.current===run){canvasTargetRun.current=undefined;setCanvasTargetChecking(false);}}
  }
  function retryCanvasLink(){
    const pending=canvasLinkRetry,current=latestWorkspace.current,inspection=current&&inspectAuthoredDisplay(current.view);
    if(!pending||!current||pending.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||pending.viewId!==current.view.id||
      canvasLinkStart?.nodeDisplayId!==pending.sourceDisplayId||canvasLinkStart.recordId!==pending.sourceRecordId||inspection?.status!=='authored'||
      !inspection.config.nodeDisplays.some(node=>node.id===pending.sourceDisplayId&&node.entityId===pending.sourceRecordId)||
      !inspection.config.nodeDisplays.some(node=>node.id===pending.targetDisplayId&&node.entityId===pending.targetRecordId)){
      setNotice('原来的节点显示已变化，请重新选择两端。');return;
    }
    void finishCanvasLink(current,pending.sourceDisplayId,pending.targetDisplayId);
  }
  async function previewSelectionDelete(mode:'display'|'shared'){
    if(selectionDeleteBusy.current||selectionDelete||deletePrompt||!ws||!authoredConfig||projectReadOnly)return;
    const key=cacheKeyRef.current,session=draftSession,viewId=ws.view.id,selection=structuredClone(canvasSelectionRef.current);
    selectionDeleteBusy.current=selection;
    try{
      if(!selection.length)throw Error('请先选择节点显示。');
      const displayIds=resolveEditSelection(authoredConfig,authoredCanvas.scene?.graph.nodes,selection).map(node=>node.id);
      const recordIds=[...new Set(selection.map(item=>item.recordId))];
      const request={mode,key,session,viewId,selection,displayIds,recordIds};
      setSelectionDelete({...request,pending:'preview'});
      await liveQueue.current;
      if(selectionDeleteBusy.current!==selection)return;
      const current=latestWorkspace.current;
      if(!current||current.view.id!==viewId||cacheKeyRef.current!==key||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||!sameValue(canvasSelectionRef.current,selection))throw Error('项目、视图或选择已变化，请重新预览。');
      if(current.view!==ws.view){
        const config=inspectAuthoredDisplay(current.view);
        if(config.status!=='authored')throw Error('选中的显示已变化，请重新选择。');
        resolveEditSelection(config.config,undefined,selection.map((item,i)=>({...item,nodeDisplayId:displayIds[i]})));
      }
      let displayPreview,sharedPreview;
      if(mode==='display'){
        displayPreview=await projectService.previewDeletion('display',{viewId,displayIds});
      }else{
        const records=editorData(current).snapshot.records;
        const items=recordIds.map(id=>{
          const record=records.get(id);
          if(!record)throw Error('选中的节点已不存在。');
          return {id,expectedRevision:record.revision??0};
        });
        sharedPreview=await projectService.previewDeletion('records',{type:'record.delete-linked.batch',items});
      }
      if(selectionDeleteBusy.current!==selection)return;
      if(latestWorkspace.current!==current||!sameValue(canvasSelectionRef.current,selection))throw Error('工作区或选择已变化，请重新预览。');
      setSelectionDelete({...request,displayPreview,sharedPreview});
    }catch(error){
      if(selectionDeleteBusy.current!==selection)return;
      const message=error instanceof Error?error.message:String(error);
      setSelectionDelete(previous=>previous?{...previous,pending:undefined,error:message}:undefined);
      setNotice(`无法准备删除：${message}`);
    }finally{if(selectionDeleteBusy.current===selection)selectionDeleteBusy.current=undefined;}
  }
  function cancelSelectionDelete(){
    if(selectionDeleteBusy.current==='commit')return;
    selectionDeleteBusy.current=undefined;setSelectionDelete(undefined);
  }
  async function confirmSelectionDelete(){
    const preview=selectionDelete;if(!preview||preview.pending||selectionDeleteBusy.current||writingWorkspace.current)return;
    if(preview.mode==='shared'&&!preview.sharedPreview?.canCommit||preview.mode==='display'&&!preview.displayPreview)return;
    selectionDeleteBusy.current='commit';setSelectionDelete({...preview,pending:'commit',error:undefined});let writing=false;
    try{
      const current=latestWorkspace.current;
      await liveInputs.current.idle();
      if(!current||writingWorkspace.current||current.view.id!==preview.viewId||cacheKeyRef.current!==preview.key||preview.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||!sameValue(canvasSelectionRef.current,preview.selection)||
        liveInputs.current.hasUnprocessed(preview.session)||latestWorkspace.current!==current)throw Error('项目、工作区或选择已变化，请重新预览。');
      writingWorkspace.current=true;writing=true;
      const result=await projectService.commitDeletion(preview.mode==='display'?preview.displayPreview!:preview.sharedPreview!);
      setWs(result.workspace);setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
      canvasSelectionRef.current=[];setCanvasSelection([]);setSelected('');setSelectedNodeRenderId(undefined);clearRelationSelection();setSelectionDelete(undefined);
      setNotice(preview.mode==='display'
        ?'已从图层移除节点显示，项目保留记录和关系。可撤销。'
        :'已从项目删除记录及其各处显示。可撤销。','confirmation');
    }catch(error){setSelectionDelete({...preview,pending:undefined,error:error instanceof Error?error.message:String(error)});}
    finally{if(writing)writingWorkspace.current=false;selectionDeleteBusy.current=undefined;}
  }
  function openLayerCopy(){
    if(!ws||!authoredConfig||writingWorkspace.current)return;
    try{
      const selected=canvasSelectionRef.current;
      if(!selected.length)throw Error('请先选择节点。');
      const ids=resolveEditSelection(authoredConfig,authoredCanvas.scene?.graph.nodes,selected).map(node=>node.id);
      cancelPendingCanvasLink();setCanvasLinkMode(false);setCanvasLinkStart(undefined);setCanvasMoveMode(false);
      dragQueue.cancel();setCopyDisplayIds(ids);
    }catch(error){setNotice(`无法复制：${error instanceof Error?error.message:String(error)}`);}
  }
  async function markSelectionForCut(){
    if(!ws||!authoredConfig||projectReadOnly||projectPreparing||cutPanelOpen||layerWorkspaceMode==='preview')return;
    const release=branchActivity.acquire(canvasSelection);
    if(!release)return;
    try{
      const selection=structuredClone(canvasSelectionRef.current),session=draftSession,viewId=ws.view.id;
      if(!selection.length)throw Error('请先在画布中选择节点显示。');
      await liveQueue.current;
      await liveInputs.current.idle();
      if(liveInputs.current.hasUnprocessed(session))throw Error('请先核对并处理已接受的输入。');
      const current=latestWorkspace.current;
      if(!current||current.view.id!==viewId||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||!sameValue(selection,canvasSelectionRef.current))
        throw Error('画布或选择已更新，请重新选择后剪切。');
      const inspected=inspectAuthoredDisplay(current.view);if(inspected.status!=='authored')throw Error('当前图层不可用。');
      const config=inspected.config,scene=current===ws?authoredCanvas.scene:undefined;
      const records=editorData(current).snapshot.records;
      const selected=resolveEditSelection(config,scene?.graph.nodes,selection);
      const layerNames=new Map(config.layers.map(layer=>[layer.id,layer.name]));
      const nodes=selected.map(node=>{
        const position=node.position??scene?.positions.get(nodeDisplayRenderId(viewId,node.id));
        if(!position||!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error('节点位置尚未准备好，请稍后重试。');
        return {id:node.id,name:getName(records.get(node.entityId),current.presentation)||'未命名节点',
          layerName:layerNames.get(node.layerId)??node.layerId,x:position.x,y:position.y};
      });
      await projectService.markCut(viewId,nodes.map(node=>node.id),JSON.stringify(selection));
      const first=selected[0]!;
      topicTools.clear();setCutMark({session,revision,viewId,initialLayerId:first.layerId,nodes});setCutPanelOpen(false);setNotice('已标记剪切，选择粘贴位置后再确认。');
    }catch(error){setNotice(`无法剪切：${error instanceof Error?error.message:String(error)}`);}
    finally{release();}
  }
  function openCutPaste(){
    if(layerWorkspaceMode==='preview'||projectReadOnly||projectPreparing||branchActivity.pending())return;
    if(!cutMark||cutMark.session!==draftSession||!projectService.cutSelection()){setNotice('请先剪切节点显示。');return;}
    if(!ws?.view.id||!authoredConfig){setNotice('目标视图没有可编辑图层。');return;}
    cutPreviewView.current=ws.view.id;
    setCutPanelOpen(true);
  }
  async function previewLayerCopy(request:CitationPreservingCopyRequest){
    const current=latestWorkspace.current,key=cacheKeyRef.current,selection=structuredClone(canvasSelectionRef.current);
    copyPlanRef.current=undefined;
    if(!current||writingWorkspace.current)throw Error('工作区已变化，请重新预览。');
    const plan=await projectService.previewCopy(request);
    if(latestWorkspace.current!==current||key!==cacheKeyRef.current||!sameValue(canvasSelectionRef.current,selection))throw Error('工作区已变化，请重新预览。');
    copyPlanRef.current={key,plan,selection};
    return plan;
  }
  async function applyLayerCopy(plan:ProjectCopyPreview){
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current)throw Error('工作区正在更新，请稍后重试。');
    const prepared=copyPlanRef.current;
    await liveInputs.current.idle();
    if(liveInputs.current.hasUnprocessed(JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])))throw Error('请先核对并处理已接受的输入。');
    if(!prepared||prepared.plan!==plan||prepared.key!==cacheKeyRef.current||!sameValue(prepared.selection,canvasSelectionRef.current)||latestWorkspace.current!==current)
      throw Error('工作区已变化，请重新预览。');
    writingWorkspace.current=true;
    try{const result=await projectService.commitCopy(plan);setWs(result.workspace);
      setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});setNotice(`已复制 ${plan.nodes.length} 个节点显示和 ${plan.relations.length} 处关系显示`);}
    finally{writingWorkspace.current=false;}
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
    markEditorDraft();setRelationError('');setNotice('');
    setRelationParticipantNotice(`已为「${roleLabel(role,rule.label)}」选择「${label}」`);
  }
  const semanticConfig=authoredConfig?undefined:ws?.view.semanticProjection as SemanticConfig|undefined;
  const authoredSelection=authoredCanvas.scene?.graph.nodes.flatMap(node=>
    'nodeDisplayId' in node&&node.entityId===selected?[node]:[])??[];
  const selectedNodeDisplay=authoredSelection.find(node=>node.renderId===selectedNodeRenderId)??
    (authoredSelection.length===1?authoredSelection[0]:undefined);
  const routes=useMemo(()=>{
    if(!authoredConfig||!ws||!snapshot||!selectedNodeDisplay||reveal)return [];
    const nodeDisplayId=selectedNodeDisplay.nodeDisplayId;
    // Navigation may still target an incoming selection. Reuse its routes
    // only when both panels are describing the same occurrence.
    if(nodeDisplayId===(pendingReadingFocus?.nodeDisplayId??readingSelectedDisplay?.id))return readingRoutes;
    return authoredReadingRoutes({config:authoredConfig,viewId:ws.view.id,nodeDisplayId,
      graph:snapshot,schema:panelData!.schema,allowIncompleteRelations:true});
  },[authoredConfig,ws,snapshot,selectedNodeDisplay?.nodeDisplayId,!!reveal,pendingReadingFocus?.nodeDisplayId,readingSelectedDisplay?.id,readingRoutes,panelData]);
  const routeOptions=useMemo(()=>disambiguateOptions(routes.map(item=>{
    const name=authoredNodeDisplayName(item.node,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名记录');
    const prefix=`${item.direction==='enter'?'进入':'缩回到'} ${item.layer.name} · `;
    return {...item,id:JSON.stringify([item.node.id,item.direction]),renderId:nodeDisplayRenderId(ws!.view.id,item.node.id),prefix,label:prefix+name};
  })),[routes,authoredConfig,referenceRecordNames,ws?.view.id]);
  const showLayerReturn=!!previousLayerVisit&&!reveal&&
    (previousLayerVisit.viewScope===viewScopeId||!!(previewReading&&previousLayerVisit.reader));
  const layerNavigationAllowed=canUseLayerNavigation({mode:layerWorkspaceMode,
    tool:canvasLinkMode?'link':canvasMoveMode?'move':'select',
    dialogOpen:mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!selectedRelation,
    temporaryReveal:!!reveal});

  function canTravelLayer(replace?:'relation'|'reading-selection'){
    return mode==='explore'&&!canvasLinkMode&&!canvasMoveMode&&!canvasCreateMode&&!canvasCreateDraft&&!reveal&&
      !layerEditorOpen&&!stylePanelOpen&&!nodeStyleOpen&&!copyPanelOpen&&!cutPanelOpen&&!fusionSelection&&
      (!!replace||!selectedRelation)&&(replace==='reading-selection'||!relationLineChoices.length)&&!deletePrompt&&!selectionDelete&&!pendingDraftAction&&!projectPreparing&&!historyOutcome&&
      !historyDraftBlocked&&!recoveredLiveDraft&&!hasBatchPositionDraft&&!fusionDraftDirty&&!writingWorkspace.current&&!livePendingRef.current;
  }
  // A single click can inspect the exposed landing without moving the camera.
  // Finish that step before offering any of the landing's own destinations.
  const nextNode=heldPlane
    ?(heldPlane.nextRenderId===selectedNodeRenderId?readingSelectedDisplay:undefined)
    :authoredConfig&&selectedNodeDisplay&&nextReadingRoute(authoredConfig,selectedNodeDisplay.layerId,routes)?.node;
  function handleSpatialLayerZoomInput(factor:number,_anchor:{x:number;y:number},departure?:SpatialCameraSnapshot,ratio?:number){
    if(inspection.panel||!authoredConfig||!layerNavigationAllowed||!viewScopeId||!selectedNodeDisplay||
      pendingLayerFocus.current||pendingLayerReturn.current||!canTravelLayer())return;
    if(spatialReading(readingContext?.scope)){
      // The camera can already be close to a book when its neighbour is selected.
      // Measure new input since that selection, never re-use the previous landing depth.
      const direction=ratio&&ratio>=SPACE_ZOOM_THRESHOLD?'enter':ratio&&ratio<=1/SPACE_ZOOM_THRESHOLD?'exit':undefined;
      if(!direction)return;
      if(direction==='exit')returnToPreviousLayerVisit();
      else if(nextNode)followLayerRoute(nextNode,'enter',departure?.zoom,departure);
      return;
    }
    // The wheel zoom is applied to the camera first, so the post-zoom distance is the reading
    // position. It drives traversal statelessly: crossing below the current layer's near edge
    // enters along the selected display, crossing above its far edge returns — no timing guess.
    const camera=spatialControls.current?.snapshot().camera;
    if(!camera)return;
    const layer=authoredCanvas.scene?.projection.layers.find(item=>item.id===selectedNodeDisplay.layerId);
    const band=readingContext
      ?focusReadingBand(camera.fitDistance)
      :layerReadingBand(layer?.worldExtent??0,{fitDistance:camera.fitDistance});
    const advance=advanceLayerReading({distance:camera.distance,factor,band,
      hasEnter:!!nextNode,hasExit:canReturn});
    if(advance.direction==='enter'&&nextNode)followLayerRoute(nextNode,'enter',camera.zoom,departure);
    if(advance.direction==='exit')returnToPreviousLayerVisit();
  }
  function routeContextIds(sourceRenderId:string|undefined){
    const ids=new Set<string>();
    for(const item of canvasSelectionRef.current)if(item.renderId)ids.add(item.renderId);
    if(sourceRenderId)ids.add(sourceRenderId);
    if(sourceRenderId){
      for(const edge of authoredCanvas.scene?.graph.edges??[])if(edge.source===sourceRenderId||edge.target===sourceRenderId){
        if(edge.source)ids.add(edge.source);
        if(edge.target)ids.add(edge.target);
      }
    }
    return ids;
  }
  function enterPreviewReadingLayer(layerId:string){
    if(layerWorkspaceMode!=='preview'||!viewScopeId)return;
    setPreviewReading(previous=>previous?.viewScope===viewScopeId?{...previous,layerId}:previous);
  }
  function focusLayerForTarget(layerId:string){
    if(!viewScopeId||!authoredConfig?.layers.some(layer=>layer.id===layerId))return;
    if(authoringLayer?.id===layerId){setFocusContextRenderIds(undefined);return;}
    skipAuthoringFocus.current=true;
    pendingAuthoringLayerFocus.current=undefined;
    setAuthoringLayerId(layerId);
    setEditingReveal(undefined);
    setFocusContextRenderIds(undefined);
    setRouteReveal(undefined);
    enterPreviewReadingLayer(layerId);
    if(layerWorkspaceMode!=='preview')setLayerVisits(previous=>previous.filter(visit=>visit.viewScope!==viewScopeId));
  }
  // Save the dock before typing changes its tab or query. Typing alone never adds history.
  function rememberLookupOrigin(){
    if(layerWorkspaceMode!=='preview'||!viewScopeId)return;
    const origin=lookupOrigin.current;
    if(origin?.viewScope===viewScopeId&&origin.renderId===selectedNodeRenderId)return;
    lookupOrigin.current={viewScope:viewScopeId,renderId:selectedNodeRenderId,dock:{search,dockTab}};
  }
  function visitFrame(viewScope:string,camera:LayerCamera,fromSearch=false):VisitFrame{
    const origin=lookupOrigin.current;
    const dock=fromSearch&&origin?.viewScope===viewScope&&origin.renderId===selectedNodeRenderId?origin.dock:{search,dockTab};
    const location=previewReading&&readingLayerLabel(ws!.view,selectedNodeDisplay?.layerId??authoringLayer?.id??'',selectedNodeDisplay?.nodeDisplayId);
    return {viewScope,viewId:ws!.view.id,reader:previewReading,location,expanded:!!selectedNodeRenderId&&expandedSummary===selectedNodeRenderId,
      recordId:selected,renderId:selectedNodeRenderId,layerId:authoringLayer?.id??'',camera,
      selection:canvasSelectionRef.current,searchPicked,wholeEditingLayerId,revealedLayerId:revealedRouteLayer,
      sourceDisplayId:readingSelectedDisplay?.id??selectedNodeDisplay?.nodeDisplayId,
      focus:heldReadingFocus(),
      ...(layerWorkspaceMode==='preview'?{dock,focusContextRenderIds}:{})};
  }
  function rememberVisit(visit:LayerVisit){
    lookupOrigin.current=undefined;
    setPendingSearchEnter(undefined);
    // The reader owns one stack across views. Editor history stays view-local.
    setLayerVisits(previous=>[...(visit.reader?previous:previous.filter(item=>item.viewScope===visit.viewScope)),visit]);
  }
  function inspectReadingDisplay(node:AuthoredViewNodeDisplay|undefined,fromSearch:boolean,picked:boolean){
    const spatial=spatialControls.current;
    if(!viewScopeId||previewReading?.viewScope!==viewScopeId||!canTravelLayer('reading-selection')||
      !spatialReady||!spatial||spatialProjectionPending)return false;
    // A different occurrence is a new stop, even on the same layer.
    // Repeated picks, the second half of a double-click and an empty
    // canvas must never add a duplicate or a synthetic return path.
    if(readingSelectedDisplay&&readingSelectedDisplay.id!==node?.id){
      const frame=visitFrame(viewScopeId,{mode:'3d',state:spatial.snapshot().camera},fromSearch);
      const step=picked&&!fromSearch&&layeredReading(previewReading.scope)&&node&&node.id===nextNode?.id;
      rememberVisit(step?{...frame,kind:'route',direction:'enter',landingDisplayId:node.id}:
        {...frame,kind:fromSearch?'lookup':'inspect'});
    }else{
      lookupOrigin.current=undefined;
      // Re-selecting the occurrence just cleared resumes it. Going up
      // again should lead to the stop before it, never to itself.
      if(!readingSelectedDisplay&&node&&node.id===returnDisplayId)
        setLayerVisits(previous=>previous.slice(0,-1));
    }
    if(!node){setFocusContextRenderIds(undefined);return true;}
    focusLayerForTarget(node.layerId);
    if(fromSearch){
      showReadingDock('details',true);
      if(overviewReading(previewReading.scope))spatial.fitMacro();
    }
    return true;
  }
  function followLayerRoute(node:AuthoredViewNodeDisplay,direction:'enter'|'exit',requestedZoom?:number,departure?:SpatialCameraSnapshot){
    // An explicit reading click replaces a relation inspector as any node click does.
    // Wheel navigation still requires an unobstructed canvas.
    const replace=layerWorkspaceMode==='preview'&&requestedZoom===undefined?'reading-selection':undefined;
    if(!canTravelLayer(replace)||!viewScopeId||!snapshot?.records.has(node.entityId)||pendingLayerFocus.current||pendingLayerReturn.current)return;
    const spatial=spatialControls.current;
    // The current camera still supplies the landing anchor. History remembers the frame
    // the reader left, before continuous wheel input zoomed it to the edge of the layer.
    const camera=spatial?{mode:'3d' as const,state:departure??spatial.snapshot().camera}:undefined;
    if(!camera){setNotice('画布正在准备，请稍后继续。');return;}
    if(heldPlane&&node.id===readingSelectedDisplay?.id){
      // The pick already recorded the departure. Releasing the held plane
      // lets the usual layer transition run without adding a second stop.
      setPick(undefined);
      return;
    }
    const sourceRenderId=selectedNodeDisplay?.renderId;
    const current=visitFrame(viewScopeId,camera);
    rememberVisit({...current,kind:'route',direction,landingDisplayId:node.id});
    pendingLayerFocus.current={viewScope:viewScopeId,layerId:node.layerId,sourceLayerId:selectedNodeDisplay?.layerId??current.layerId,nodeDisplayId:node.id,direction,zoom:requestedZoom,
      anchor:sourceRenderId?spatial?.screenAnchorForDisplay(sourceRenderId):undefined};
    pendingAuthoringLayerFocus.current=undefined;
    skipAuthoringFocus.current=true;
    setFocusContextRenderIds(routeContextIds(sourceRenderId));
    setAuthoringLayerId(node.layerId);
    setEditingReveal(undefined);
    setRouteReveal({viewScope:viewScopeId,layerId:node.layerId});
    enterPreviewReadingLayer(node.layerId);
    clearRelationSelection();setDeletePrompt(undefined);
  }
  function returnToPreviousLayerVisit(){returnToVisit(layerVisits.length-1);}
  function returnToVisit(index:number){
    const previousLayerVisit=layerVisits[index];
    if(!canReturn||!previousLayerVisit||!ws||!previousLayerVisit.layerId||pendingLayerFocus.current||pendingLayerReturn.current)return;
    const target=selectWorkspaceView(ws,previousLayerVisit.viewId);
    const scope=workspaceViewScope(workspaceCacheKey,projectSessionId,target);
    if(scope!==previousLayerVisit.viewScope)return;
    if(target!==ws){
      if(!previewReading||!previousLayerVisit.reader)return;
      setWorkspace(target);
      canvasSelectionScope.current=scope;
    }
    lookupOrigin.current=undefined;
    setPendingSearchEnter(undefined);
    if(previousLayerVisit.dock){
      setSearch(previousLayerVisit.dock.search);
      setDockTab(previousLayerVisit.dock.dockTab);
    }
    pendingAuthoringLayerFocus.current=undefined;
    skipAuthoringFocus.current=true;
    setPick(undefined);
    if(previousLayerVisit.reader)restoreReadingPick(scope,target,previousLayerVisit.reader.scope,previousLayerVisit.focus,previousLayerVisit.selection);
    pendingLayerReturn.current=previousLayerVisit;
    setLayerVisits(previous=>previous.slice(0,index));
    setFocusContextRenderIds(previousLayerVisit.focusContextRenderIds);
    setAuthoringLayerId(previousLayerVisit.layerId);
    setEditingReveal(previousLayerVisit.wholeEditingLayerId?{viewScope:scope,layerId:previousLayerVisit.wholeEditingLayerId}:undefined);
    setRouteReveal(previousLayerVisit.revealedLayerId?{viewScope:scope,layerId:previousLayerVisit.revealedLayerId}:undefined);
    setSelected(previousLayerVisit.recordId);setSelectedNodeRenderId(previousLayerVisit.renderId);
    canvasSelectionRef.current=previousLayerVisit.selection;setCanvasSelection(previousLayerVisit.selection);
    setSearchPicked(previousLayerVisit.searchPicked);
    // Within a view, keep the reader's current panel choices. A different
    // view brings back its own panel layout along with its saved camera.
    const reader=previousLayerVisit.reader;
    if(reader)setPreviewReading(previewReading?.viewScope===reader.viewScope?
      {...previewReading,scope:reader.scope,layerId:reader.layerId}:reader);
    setExpandedSummary(previousLayerVisit.expanded?previousLayerVisit.renderId:undefined);
    clearRelationSelection();setDeletePrompt(undefined);
  }
  function chooseReadingScope(scope:ReadingScope){
    if(!previewReading||pendingLayerFocus.current||pendingLayerReturn.current)return;
    if(previewReading.scope===scope){
      if(scope==='focus'&&activePick?.held&&activePick.held.subjectDisplayId!==readingSelectedDisplay?.id){
        const spatial=spatialControls.current;
        if(!viewScopeId||!spatial||!spatialReady||spatialProjectionPending||!canTravelLayer('reading-selection'))return;
        rememberVisit({...visitFrame(viewScopeId,{mode:'3d',state:spatial.snapshot().camera}),kind:'inspect'});
        clearRelationSelection();setPick(undefined);
      }
      return;
    }
    clearRelationSelection();
    setPick(undefined);
    setPreviewReading({...previewReading,scope});
  }
  function selectEditingDisplay(target:Workspace,node:AuthoredViewNodeDisplay|undefined,locate=false){
    const scope=workspaceViewScope(workspaceCacheKey,projectSessionId,target);
    const renderId=node&&nodeDisplayRenderId(target.view.id,node.id);
    const selection=node&&renderId?[{recordId:node.entityId,nodeDisplayId:node.id,renderId}]:[];
    canvasSelectionScope.current=scope;
    canvasSelectionRef.current=selection;setCanvasSelection(selection);
    latestNodeDisplay.current=node?.id;
    setSelected(node?.entityId??'');setSelectedNodeRenderId(renderId);
    if(node)setAuthoringLayerId(node.layerId);
    if(locate&&renderId)setPick({view:scope,selection,intent:{renderId,center:true,frameLayer:true}});
  }
  // An explicit location promises the context in that layer. Use the same
  // temporary whole-layer reveal as a layer click, with the chosen occurrence
  // as the only selection. No layer visibility or fold changes are persisted.
  function locateSharedRecord(viewId:string,displayId:string){
    if(!ws||ws!==latestWorkspace.current||!canTravelLayer()||layerWorkspaceMode!=='edit'||
      selected!==selectedRecordRef.current||relationChoiceBusyRef.current||restoringContext.current)return;
    const next=selectWorkspaceView(ws,viewId);
    const config=next.view.id===viewId?readAuthoredDisplay(next.view):undefined;
    const node=config?.nodeDisplays.find(n=>n.id===displayId&&n.entityId===selected);
    const layer=node&&config?.layers.find(l=>l.id===node.layerId);
    if(!node||!layer)return;
    ++transitionIntent.current;
    pendingLayerFocus.current=undefined;pendingLayerReturn.current=undefined;pendingAuthoringLayerFocus.current=undefined;
    lookupOrigin.current=undefined;setPendingSearchEnter(undefined);
    setFocusContextRenderIds(undefined);setRouteReveal(undefined);
    if(next!==ws){
      enterEditorView(next);
      setLayerVisits([]);
    }else if(node.layerId!==authoringLayer?.id)focusLayerForTarget(node.layerId);
    setEditingReveal(layer.visible?undefined:{
      viewScope:workspaceViewScope(workspaceCacheKey,projectSessionId,next),layerId:layer.id,
    });
    setSearchPicked([]);
    selectEditingDisplay(next,node,true);
  }
  function setPreviewMode(enter:boolean,requestedScope?:ReadingScope,target?:PreviewEditTarget){
    if(!viewScopeId||cutPanelOpen)return;
    setPick(undefined);
    lookupOrigin.current=undefined;
    setPendingSearchEnter(undefined);
    pendingLayerFocus.current=undefined;pendingLayerReturn.current=undefined;pendingAuthoringLayerFocus.current=undefined;
    if(enter){
      const camera=spatialControls.current&&spatialReady?{mode:'3d' as const,state:spatialControls.current.snapshot().camera}:undefined;
      previewEditSnapshot.current={viewId:ws!.view.id,dock:{search,dockTab},authoringLayerId:authoringLayer?.id??'',selected,selectedNodeRenderId,
        canvasSelection:structuredClone(canvasSelectionRef.current),searchPicked:[...searchPicked],
        editingReveal,routeReveal,layerVisits:[...layerVisits],focusContextRenderIds,camera,zoom};
      // Keep the author's real selection (or an empty one): only a concrete selected display draws
      // reading edges. Without one the current authoring layer (else the first author-visible one)
      // stays the reading layer.
      const readingLayerId=readingSelectedDisplay?.layerId??authoringLayer?.id??(authoredConfig?.layers.find(layer=>layer.visible)??authoredConfig?.layers[0])?.id;
      setLayerVisits([]);setRouteReveal(undefined);setEditingReveal(undefined);setFocusContextRenderIds(undefined);setSearchPicked([]);
      const scope=requestedScope??(authoredConfig&&hasReadingStack(authoredConfig)?'pyramid':'space');
      setPreviewReading({viewScope:viewScopeId,scope,layerId:readingLayerId,fromFile:false,hierarchy:editorHierarchy,details:true});
      setAuthoringLayerId(readingLayerId??'');
      setLayerWorkspaceMode('preview');
      return;
    }
    const snapshot=previewEditSnapshot.current;
    if(previewReading?.fromFile)openEditingView.current=viewScopeId;
    setExpandedSummary(undefined);
    previewEditSnapshot.current=undefined;
    setPreviewReading(undefined);
    setLayerVisits([]);setRouteReveal(undefined);setEditingReveal(undefined);setFocusContextRenderIds(undefined);
    if(target&&ws){
      // Transfer only the chosen object. A line never implies a choice of
      // participant, and revealing a hidden authoring layer is temporary.
      const node='node' in target?target.node:undefined;
      selectEditingDisplay(ws,node);
      setSearchPicked([]);setSearch('');setDockTab('layers');
      if('relationId' in target){
        setAuthoringLayerId(target.layerId);
        if(authoredConfig?.layers.some(layer=>layer.id===target.layerId&&!layer.visible))
          setEditingReveal({viewScope:viewScopeId,layerId:target.layerId});
        setRelationSelection({id:target.relationId,renderId:target.renderId,subject:''});
        if(inspectorPlace==='hidden')setInspectorPlace('docked');
        editors.showSelection();
      }
    }else if(snapshot){
      // Returning from an author preview restores the original editing view.
      if(ws&&snapshot.viewId!==ws.view.id){
        const original=selectWorkspaceView(ws,snapshot.viewId);
        const scope=workspaceViewScope(workspaceCacheKey,projectSessionId,original);
        setWorkspace(original);
        canvasSelectionScope.current=scope;
        if(snapshot.camera)pendingLayerReturn.current={viewScope:scope,camera:snapshot.camera};
      }else if(snapshot.camera&&spatialControls.current&&spatialReady)spatialControls.current.restoreCamera(snapshot.camera.state);
      setAuthoringLayerId(snapshot.authoringLayerId);
      setSelected(snapshot.selected);setSelectedNodeRenderId(snapshot.selectedNodeRenderId);
      canvasSelectionRef.current=snapshot.canvasSelection;setCanvasSelection(snapshot.canvasSelection);
      setSearchPicked(snapshot.searchPicked);
      setSearch(snapshot.dock.search);setDockTab(snapshot.dock.dockTab);
      setEditingReveal(snapshot.editingReveal);
      setRouteReveal(snapshot.routeReveal);
      setLayerVisits(snapshot.layerVisits);
      setFocusContextRenderIds(snapshot.focusContextRenderIds);
      setZoom(snapshot.zoom);
    }
    setLayerWorkspaceMode('edit');
  }
  useEffect(()=>{
    const pending=pendingLayerFocus.current,previous=pendingLayerReturn.current;
    if(previous&&previous.viewScope!==viewScopeId)pendingLayerReturn.current=undefined;
    if(pending&&pending.viewScope!==viewScopeId){pendingLayerFocus.current=undefined;return;}
    if(previous&&previous.viewScope===viewScopeId&&!pending){
      if(!spatialReady||!spatialControls.current||spatialProjectionPending)return;
      spatialControls.current.restoreCamera(previous.camera.state);
      pendingLayerReturn.current=undefined;
      return;
    }
    if(!pending||routeReveal?.layerId!==pending.layerId)return;
    const target=authoredCanvas.scene?.graph.nodes.find(node=>'nodeDisplayId' in node&&node.nodeDisplayId===pending.nodeDisplayId);
    if(!target?.entityId)return;
    if(!spatialReady||!spatialControls.current)return;
    if(overviewReading(readingContext?.scope)){
      // Keep the same stable overview between subjects. When the wheel took
      // us off the overview, reveal the new destination before continuing.
      const camera=spatialControls.current.snapshot().camera;
      if(pending.zoom!==undefined||camera.distance<camera.fitDistance*.92||camera.distance>camera.fitDistance*1.08)
        spatialControls.current.fitMacro();
    }else if(!readingContext&&authoredConfig&&authoredConfig.layers.filter(layer=>layer.visible).length>1){
      if(!spatialControls.current.locate(target.entityId,target.renderId))return;
    }else if(!readingContext){
      // Land at the far/near edge of the target layer's reading band so every layer keeps a
      // continuous near-reading region: entering (deeper) starts at the far edge, exiting
      // (shallower) at the near edge. Never use `instant` — it caused the cross-layer target
      // jump; and never pull back to fit adjacent-layer endpoints (world-space reading lines
      // already show them). The camera moves smoothly through its current actual state.
      const camera=spatialControls.current.snapshot().camera;
      const targetLayer=authoredCanvas.scene?.projection.layers.find(item=>item.id===pending.layerId);
      const band=layerReadingBand(targetLayer?.worldExtent??0,{fitDistance:camera.fitDistance});
      const landingDistance=pending.direction==='enter'?band.farDistance:band.nearDistance;
      if(!spatialControls.current.locate(target.entityId,target.renderId,undefined,{distance:landingDistance,anchor:pending.anchor}))return;
    }
    pendingLayerFocus.current=undefined;
    setSelected(target.entityId);setSelectedNodeRenderId(target.renderId);
    const selection=[{recordId:target.entityId,renderId:target.renderId,nodeDisplayId:pending.nodeDisplayId}];
    canvasSelectionRef.current=selection;setCanvasSelection(selection);setSearchPicked([]);
    setRouteReveal(undefined);
  },[authoredCanvas.scene,routeReveal,spatialReady,viewScopeId,selected,selectedNodeRenderId,layerWorkspaceMode,spatialProjectionPending,previewReading?.scope]);
  const selectedStyleNode=authoredSelection.find(node=>node.renderId===selectedNodeRenderId);
  if(selectedStyleNode)latestNodeDisplay.current=selectedStyleNode.nodeDisplayId;
  else if(!nodeStyleOpen)latestNodeDisplay.current=undefined;
  const selectionStyle=selectedStyleNode?authoredNodeStyles?.value?.styles.get(selectedStyleNode.renderId):undefined;
  const selectionTitle=selectionStyle?authoredNodeLabel(selectionStyle,'selected',selectedName):selectedName;
  const readingTitle=previewReading?authoredNodeHeading(selectionStyle,selectedName,true):selectionTitle;
  const positionDisplay=positionDisplayId?authoredConfig?.nodeDisplays.find(node=>node.id===positionDisplayId&&node.entityId===selected):undefined;
  const positionRenderId=positionDisplay?authoredSelection.find(node=>node.nodeDisplayId===positionDisplay.id)?.renderId:undefined;
  const positionLayer=positionDisplay&&authoredConfig?.layers.find(layer=>layer.id===positionDisplay.layerId);
  const positionAuto=!!positionLayer&&authoredLayerLayoutMode(positionLayer,authoredConfig?.nodeDisplays.filter(node=>node.layerId===positionLayer.id))==='auto';
  const effectivePosition=positionAuto&&positionRenderId?authoredCanvas.scene?.positions.get(positionRenderId):positionDisplay?.position;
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
    if(edit.type==='position.remove')throw Error('请在图层设置中启用自动排布');
    if(!ws||!positionRenderId)throw Error('节点的当前排布尚未计算完成');
    const base=authoredCanvas.scene?.positions.get(positionRenderId);if(!base)throw Error('节点的当前排布尚未计算完成');
    const delta={x:edit.x-base.x,y:edit.y-base.y};if(!delta.x&&!delta.y)return;
    const plan=await projectService.previewPositionOffset({viewId:ws.view.id,items:[{node:positionDisplay,position:base}],delta});
    const accepted=await confirmPositionChange(plan,ws);if(!accepted)return;
    await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitPositionOffset(plan,accepted));
  }
  function batchPositionDraftKey(session:string,viewId:string,selection:CanvasSelectionItem[],axis:'x'|'y'){
    return JSON.stringify([session,viewId,selection.map(item=>[item.recordId,item.nodeDisplayId,item.renderId]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),axis]);
  }
  function setBatchPositionText(axis:'x'|'y',value:string){if(axis==='x')setBatchOffsetX(value);else setBatchOffsetY(value);}
  function batchPositionStillCurrent(group:BatchPositionGroup){
    return group.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===group.viewId&&sameValue(canvasSelectionRef.current,group.selection);
  }
  function beginBatchPosition(axis:'x'|'y'){
    if(!ws)return;
    const selection=structuredClone(canvasSelectionRef.current),positions=new Map<string,Point>();
    for(const item of selection){const node=authoredCanvas.scene&&resolveSelectedDisplay(authoredCanvas.scene.graph.nodes,item),position=node&&authoredCanvas.scene?.positions.get(node.renderId);if(node&&position)positions.set(node.nodeDisplayId,{...position});}
    const key=batchPositionDraftKey(draftSession,ws.view.id,selection,axis),raw=batchPositionDrafts.current.get(key)??'';
    const group:BatchPositionGroup={id:crypto.randomUUID(),session:draftSession,viewId:ws.view.id,axis,selection,scenePositions:positions,waitedForEdit:livePending,committed:false,focused:true,composing:false,pending:0,invalid:batchPositionDrafts.current.has(key)};
    batchPositionGroup.current=group;setBatchPositionText(axis,raw);
  }
  function finishBatchPosition(group:BatchPositionGroup){
    group.focused=false;liveInputs.current.close(group.id);if(batchPositionGroup.current===group)batchPositionGroup.current=undefined;
    if(!group.pending&&!group.invalid&&batchPositionStillCurrent(group))setBatchPositionText(group.axis,'');
  }
  function queueBatchPosition(axis:'x'|'y',raw:string,retry?:LiveInputReceipt<string>){
    const retryKey=retry&&JSON.stringify([retry.target.session,...retry.target.path]);
    let group=retryKey?recoveredPositionGroups.current.get(retryKey)??blockedPositionGroups.current.get(retryKey):batchPositionGroup.current;
    if(!group&&!retry){beginBatchPosition(axis);group=batchPositionGroup.current;}if(!group||group.axis!==axis){setNotice('原位移选择已变化，请保留输入并重新选择。');return;}
    const captured=group,key=batchPositionDraftKey(group.session,group.viewId,group.selection,axis),input=retry??batchPositionDrafts.current.accept(key,group.id,raw,group.composing);setBatchPositionText(axis,raw);setBatchPositionDraftRevision(value=>value+1);
    if(captured.composing){captured.invalid=true;return;}
    captured.pending++;setLivePending(count=>count+1);
    const prior=liveQueue.current;let reported:unknown;
    const report=(error:unknown)=>{if(reported===error)return;reported=error;if(liveInputs.current.settle(input,error instanceof ProjectEditOutcomeError?'unknown':'failed'))captured.invalid=true;if(error instanceof ProjectEditOutcomeError)blockedPositionGroups.current.set(key,captured);setBatchPositionDraftRevision(value=>value+1);setNotice(editFailureMessage(error,`位移尚未生效：${error instanceof Error?error.message:String(error)}`));};
    const execute=async()=>{try{
      await new Promise(resolve=>setTimeout(resolve,0));const current=latestWorkspace.current;
      if(!current||captured.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目已变化，请保留输入');
      const targetView=current.viewEditors.find(item=>item.view.id===captured.viewId)?.view;if(!targetView)throw Error('原视图已不存在，请保留输入');
      const amount=Number(raw);if(!raw.trim()||!Number.isFinite(amount))throw Error('请输入有效位移');
      const inspected=inspectAuthoredDisplay(targetView);if(inspected.status!=='authored')throw Error('原视图没有可编辑的图层');
      const nodes=captured.selection.map(item=>inspected.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId));
      if(nodes.length<2||nodes.some(node=>!node))throw Error('请重新选择具体节点显示');
      if(!captured.baseView){
        const positions=new Map<string,Point>();
        const automatic=new Set(inspected.config.layers.filter(layer=>layer.mailuoLayoutMode==='auto').map(layer=>layer.id));
        for(const node of nodes){
          const saved=automatic.has(node!.layerId)?undefined:node!.position;
          const seen=captured.scenePositions.get(node!.id)??saved,currentPoint=saved??seen;
          if(!seen||!currentPoint)throw Error('选中节点的位置尚未计算完成');
          positions.set(node!.id,axis==='x'?{x:seen.x,y:currentPoint.y}:{x:currentPoint.x,y:seen.y});
        }
        captured.baseView=structuredClone(targetView);captured.expected=nodes.map(node=>structuredClone(node));captured.positions=positions;
      }else if(!sameValue(nodes,captured.expected)){
        const safe=!!input&&nodes.every((node,index)=>{const old=captured.expected?.[index] as {position?:Point;layerId?:string}|undefined,point=old?.position??(node?captured.scenePositions.get(node.id):undefined);return !!node&&!!node.position&&!!point&&node.layerId===old?.layerId&&node.position[axis]===point[axis];});
        if(!safe||!captured.positions)throw Error('选中节点的位置已变化，请重新输入');
        const old=captured.positions;captured.positions=new Map(nodes.map(item=>{const node=item!,base=old.get(node.id)!;return [node.id,axis==='x'?{x:base.x,y:node.position!.y}:{x:node.position!.x,y:base.y}];}));
        const first=nodes[0]!,base=captured.positions.get(first.id)!;captured.baselineAmount=first.position![axis]-base[axis];captured.baseView=structuredClone(targetView);captured.expected=nodes.map(item=>structuredClone(item));captured.historyId=crypto.randomUUID();captured.committed=false;captured.signature=undefined;
      }
      let historyId=captured.historyId??captured.id;
      if(captured.committed&&!await projectService.canCancelGroup(historyId)){
        const offsets=nodes.map(node=>{const base=captured.positions!.get(node!.id),point=node!.position??captured.scenePositions.get(node!.id);if(!base||!point)throw Error('位移目标无法核对，请保留输入。');return point[axis]-base[axis];});
        captured.baselineAmount=offsets.every(value=>value===offsets[0])?offsets[0]:Number.NaN;
        captured.baseView=structuredClone(targetView);captured.expected=nodes.map(node=>structuredClone(node));captured.committed=false;captured.signature=undefined;
        historyId=crypto.randomUUID();captured.historyId=historyId;
      }
      if(amount===(captured.baselineAmount??0)){projectService.requireResolvedGroupForRevert(historyId);if(captured.committed){await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,cancelGroup:true,operations:[]},undefined,captured,undefined,input);captured.committed=false;captured.signature=undefined;}}
      else{
        const items=nodes.map(node=>({node:node!,position:captured.positions!.get(node!.id)!})),delta=axis==='x'?{x:amount,y:0}:{x:0,y:amount},signature=JSON.stringify([items.map(item=>[item.node.id,item.position]),delta]);
        if(signature!==captured.signature){const plan=await projectService.previewPositionOffset({viewId:captured.viewId,items,delta,groupId:historyId},publishingInput(current,input));
          const accepted=await confirmPositionChange(plan,current);if(!accepted)throw Error('已取消移动');
          await commitUnifiedHistory(current,{kind:'edit',groupId:historyId,operations:[]},undefined,captured,undefined,input,undefined,()=>projectService.commitPositionOffset(plan,accepted));captured.committed=true;captured.signature=signature;}
        else projectService.requireResolvedGroupForRevert(historyId);
      }
      const updatedView=latestWorkspace.current?.viewEditors.find(item=>item.view.id===captured.viewId)?.view,updated=updatedView&&inspectAuthoredDisplay(updatedView);
      if(updated?.status==='authored')captured.expected=captured.selection.map(item=>structuredClone(updated.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId)));
      if(liveInputs.current.settle(input,'applied')){captured.invalid=false;blockedPositionGroups.current.delete(key);recoveredPositionGroups.current.delete(key);setBatchPositionDraftRevision(value=>value+1);}setNotice('');
    }catch(error){report(error);throw error;}};
    liveQueue.current=liveInputs.current.schedule(input,execute,report).catch(report)
      .finally(()=>{captured.pending--;setLivePending(count=>count-1);if(!captured.pending&&!captured.focused&&!captured.invalid&&batchPositionStillCurrent(captured)&&batchPositionGroup.current?.axis!==axis)setBatchPositionText(axis,'');});
  }
  function canvasDragTargets(recordId:string,renderId:string){
    if(!authoredCanvas.scene)throw Error('画布尚未准备完成。');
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
    return {chosenItems,chosen};
  }
  function canCanvasNodeDrag(recordId:string,renderId:string):boolean{
    // Both tools preview the current positions. Only a released move can
    // request permission to convert an automatic layer to manual layout.
    const positions=authoredCanvas.scene?.positions;
    if(!positions||!viewScopeId||projectRevision===undefined||writingWorkspace.current&&!dragQueue.pending)return false;
    try{
      return canvasDragTargets(recordId,renderId).chosen.every(node=>positions.has(node.renderId));
    }catch{return false;}
  }
  const canvasReparentDrag=useRef<{sourceId:string;scope:string;revision:number}|undefined>(undefined);
  function canCanvasReparent(renderId:string):boolean{
    const drag=canvasReparentDrag.current,scene=authoredCanvas.scene;
    if(!drag||!scene||!authoredConfig||dragQueue.pending)return false;
    const source=authoredConfig.nodeDisplays.find(node=>node.id===drag.sourceId);
    const hit=scene.graph.nodes.find(node=>node.renderId===renderId);
    const target=hit&&'nodeDisplayId' in hit?authoredConfig.nodeDisplays.find(node=>node.id===hit.nodeDisplayId):undefined;
    if(!source||!target||source.layerId!==target.layerId||source.mailuoParentDisplayId===target.id)return false;
    const nodes=new Map(authoredConfig.nodeDisplays.map(node=>[node.id,node]));
    const seen=new Set<string>();
    for(let current:typeof target|undefined=target;current;current=current.mailuoParentDisplayId?nodes.get(current.mailuoParentDisplayId):undefined){
      if(current.id===source.id||seen.has(current.id))return false;
      seen.add(current.id);
    }
    return true;
  }
  function beginCanvasNodeDrag(recordId:string,renderId:string,point:Point):boolean{
    if(!ws||!viewScopeId||!authoredCanvas.scene||projectRevision===undefined)return false;
    if(writingWorkspace.current&&!dragQueue.pending)return false;
    try{
      const {chosenItems,chosen}=canvasDragTargets(recordId,renderId);
      const targets=chosen.map(node=>{
        const position=authoredCanvas.scene!.positions.get(node.renderId);
        if(!position)throw Error('选中节点的位置尚未计算完成。');
        return {renderId:node.renderId,nodeDisplayId:node.nodeDisplayId,position};
      });
      dragQueue.begin(viewScopeId,projectRevision,point,targets);
      canvasReparentDrag.current=targets.length===1&&!dragQueue.pending?{sourceId:targets[0]!.nodeDisplayId,scope:viewScopeId,revision:projectRevision}:undefined;
      canvasSelectionRef.current=chosenItems;setCanvasSelection(chosenItems);
      const lead=chosenItems.at(-1)!;setSelected(lead.recordId);setSelectedNodeRenderId(lead.renderId);
      return true;
    }catch(error){setNotice(`不能移动：${error instanceof Error?error.message:String(error)}`);return false;}
  }
  function previewCanvasNodeDrag(point:Point){
    try{dragQueue.move(point);}
    catch(error){dragQueue.cancel();setNotice(`无法预览移动：${error instanceof Error?error.message:String(error)}`);}
  }
  function endCanvasNodeDrag(commit:boolean,target?:string|null){
    const captured=canvasReparentDrag.current;
    const eligible=target!=null&&canCanvasReparent(target);
    canvasReparentDrag.current=undefined;
    if(target!==undefined){
      dragQueue.cancel();
      if(!commit||!target||!eligible||!captured){if(commit)setNotice('已取消更改上级');return;}
      const current=latestWorkspace.current;
      const node=authoredCanvas.scene?.graph.nodes.find(item=>item.renderId===target);
      const valid=()=>!!current&&current===latestWorkspace.current&&
        workspaceViewScope(cacheKeyRef.current,projectWriteContext.current.sessionId,current)===captured.scope&&
        projectService.historyState()?.revision===captured.revision;
      if(!current||!node||!('nodeDisplayId' in node)||writingWorkspace.current||!valid()){setNotice('工作区已变化，请重新拖动。');return;}
      void commitUnifiedHistory(current,{kind:'edit',operations:[{type:'topic.edit',viewId:current.view.id,
        displayId:captured.sourceId,action:'parent',parentId:node.nodeDisplayId}]},valid)
        .then(()=>setNotice('已更改上级主题'))
        .catch(error=>setNotice(editFailureMessage(error,`未更改上级：${error instanceof Error?error.message:String(error)}`)));
      return;
    }
    void dragQueue.end(commit,async({targets,delta},scope,revision,owns)=>{
      const current=latestWorkspace.current;
      const valid=()=>owns()&&!!current&&current===latestWorkspace.current&&
        workspaceViewScope(cacheKeyRef.current,projectWriteContext.current.sessionId,current)===scope&&
        projectService.historyState()?.revision===revision;
      if(!current||writingWorkspace.current||!valid())throw Error('工作区已变化，请重新移动。');
      const inspection=inspectAuthoredDisplay(current.view);
      if(inspection.status!=='authored')throw Error('当前视图没有可编辑的图层');
      const items=targets.map(({nodeDisplayId,position})=>{
        const node=inspection.config.nodeDisplays.find(item=>item.id===nodeDisplayId);
        if(!node)throw Error('选中的节点显示已不存在');
        return {node,position};
      });
      const plan=await projectService.previewPositionOffset({viewId:current.view.id,items,delta});
      if(!valid())throw Error('工作区已变化，请重新移动。');
      const accepted=await confirmPositionChange(plan,current);
      if(!accepted){setNotice('已取消移动');return false;}
      await commitUnifiedHistory(current,{kind:'edit',operations:[]},valid,undefined,undefined,undefined,undefined,()=>projectService.commitPositionOffset(plan,accepted));
      if(owns())setNotice(`已移动 ${targets.length} 个节点显示`);
      return true;
    }).catch(error=>setNotice(editFailureMessage(error,`节点未移动：${error instanceof Error?error.message:String(error)}`)));
  }
  const canvasDragEnabled=!!authoredConfig&&layerWorkspaceMode==='edit'&&mode==='explore'&&!canvasLinkMode&&!canvasCreateMode&&
    !projectReadOnly&&!projectPreparing&&!restoreWriting&&!canvasCreateDraft&&!layerEditorOpen&&!stylePanelOpen&&
    !nodeStyleOpen&&!copyPanelOpen&&!cutPanelOpen&&!fusionSelection&&!hasBatchPositionDraft&&!reveal;
  const canvasNodeDrag:CanvasNodeDrag|undefined=canvasDragEnabled?{tool:canvasMoveMode?'move':'select',
    canBegin:canCanvasNodeDrag,begin:beginCanvasNodeDrag,move:previewCanvasNodeDrag,targeting:()=>!!canvasReparentDrag.current,canDrop:canCanvasReparent,end:endCanvasNodeDrag}:undefined;
  const activeLine=selectedRelationRenderId?authoredBranchFor(selectedRelationRenderId):undefined;
  const selectedWholeDisplay=selectedRelationRenderId&&!activeLine&&ws&&authoredConfig?authoredConfig.relationDisplays.find(display=>
    display.relationId===selectedRelationId&&relationDisplayRenderId(ws.view.id,display.id)===selectedRelationRenderId):undefined;
  const inspectedDisplay=activeLine??selectedWholeDisplay;
  const appearance=selectedWholeDisplay??(activeLine&&authoredConfig?.relationDisplays.find(item=>
    item.id===activeLine.displayId&&item.relationId===selectedRelationId));
  const pinned=appearance?.mailuoVisibleSemanticIds;
  const onCanvas=selectedRelation&&pinned?relationAtDisplay(selectedRelation,pinned):selectedRelation;
  async function saveAppearance(ids:readonly string[]|null){
    if(!ws||!appearance||projectReadOnly||layerWorkspaceMode!=='edit')throw Error('请在画布上重新选择这处连线。');
    const current=ws;
    await commitUnifiedHistory(current,{kind:'edit',operations:[
      {type:'view.edit',viewId:current.view.id,operations:[scopeEdit(appearance,ids)]},
    ]},()=>latestWorkspace.current===current);
    // The segment originally picked may now be hidden. Keep the inspector
    // attached to the stable appearance, not an omitted role branch.
    openRelationLine(appearance.relationId,relationDisplayRenderId(current.view.id,appearance.id));
  }
  const readingRelation:PreviewRelationTarget|undefined=previewReading&&selectedRelation&&selectedRelationRenderId&&
    inspectedDisplay?.relationId===selectedRelation.id
    ?{relationId:selectedRelation.id,renderId:selectedRelationRenderId,layerId:inspectedDisplay.layerId}:undefined;
  function transferReadingRelation(target:PreviewRelationTarget){
    if(!previewReading||projectReadOnly||pendingLayerFocus.current||pendingLayerReturn.current||!canTravelLayer('relation'))return;
    changeMode('explore',false,()=>setPreviewMode(false,undefined,target));
  }
  const lineStyleTarget=activeLine?{displayId:activeLine.displayId,branchId:activeLine.branchId}:
    selectedWholeDisplay?.branches.length?{displayId:selectedWholeDisplay.id}:undefined;
  // A view may name the same relation differently on different displays.
  // Resolve against the selected display, including the legacy canvas path.
  const readingCaption=useMemo(()=>{
    if(!previewReading||!lineStyleTarget||!selectedRelation||!onCanvas||!ws||!snapshot)return;
    const styles=canvasRegistry?.styles??prepareAuthoredStyles(ws.view,snapshot);
    if(styles.status==='ready'){
      const paint=styles.edgePaint?styles.edgePaint(lineStyleTarget):edgePaintOf(styles.resolveEdge(lineStyleTarget));
      if(paint?.name?.trim())return paint.name.trim();
    }
    const item=onCanvas?.mailuoSemantics?.items;
    if(item&&item.length!==1)return;
    const name=(item?.[0]??selectedRelation).fields[ws.presentation.fieldRoles.label];
    return typeof name==='string'?name.trim():undefined;
  },[!!previewReading,lineStyleTarget?.displayId,lineStyleTarget?.branchId,selectedRelation,pinned,canvasRegistry?.styles,ws?.view,ws?.presentation,snapshot]);
  const latestLine=useRef<{displayId:string;branchId?:string}|undefined>(undefined);
  if(lineStyleTarget)latestLine.current=lineStyleTarget;
  else if(!stylePanelOpen||!selectedRelationRenderId)latestLine.current=undefined;
  // Selecting a source owns both the metadata form and the catalog. Keep
  // the last import as a fallback only when no explicit selection exists.
  const catalogTarget=editingSource??(recentSource?.session===draftSession?recentSource:undefined);
  const sourceCatalog=useMemo(()=>{
    if(mode!=='source'||!snapshot)return [];
    const target=catalogTarget&&snapshot.sources.get(catalogTarget.id);
    const entries=target?[target]:[];
    for(const source of snapshot.sources.values())if(source!==target)entries.push(source);
    return entries;
  },[mode,snapshot?.sources,catalogTarget]);
  const catalogVersions=useMemo(()=>{
    const groups=new Map<string,SourceVersionEntity[]>();
    if(mode==='source'&&workspaceCitations?.evidence){
      for(const v of workspaceCitations.evidence.sourceVersions.values()){
        const versions=groups.get(v.sourceId);
        if(versions)versions.push(v);
        else groups.set(v.sourceId,[v]);
      }
    }
    return groups;
  },[mode,workspaceCitations?.evidence]);
  const empty=!!snapshot&&!snapshot.records.size;
  const emptyTitle=snapshot?.sources.size?'空白画布':'空工作区';
  const firstNodeForm=empty&&!types.length&&!recordDraftTarget;
  function layerName(id:string){
    return authoredConfig?.layers.find(layer=>layer.id===id)?.name??id;
  }
  function clearLayerReveal(id:string){
    if(!ws||!authoredConfig)return;
    setEditingReveal(current=>current&&current.viewScope===viewScopeId&&current.layerId===id?undefined:current);
    setRouteReveal(current=>current&&current.viewScope===viewScopeId&&current.layerId===id?undefined:current);
    const removed=new Set(authoredConfig.nodeDisplays.filter(node=>node.layerId===id).map(node=>node.id));
    const renderIds=new Set([...removed].map(displayId=>JSON.stringify(['node-display',ws.view.id,displayId])));
    const current=canvasSelectionRef.current;
    const next=current.filter(item=>item.nodeDisplayId?!removed.has(item.nodeDisplayId):!item.renderId||!renderIds.has(item.renderId));
    if(next.length!==current.length){
      canvasSelectionRef.current=next;setCanvasSelection(next);
      const lead=next.at(-1);setSelected(lead?.recordId??'');setSelectedNodeRenderId(lead?.renderId);
      latestNodeDisplay.current=lead?.nodeDisplayId;setBatchPositionOpen(false);setCanvasMoveMode(false);
    }
    setSearchPicked(previous=>previous.filter(renderId=>!renderIds.has(renderId)));
    if(activeLine?.layerId===id||selectedWholeDisplay?.layerId===id)clearRelationSelection();
  }
  function exitTemporaryLayer(id:string){
    if(layerActivity.pending()||!canExitTemporary||!viewScopeId||!authoredConfig||!temporaryLayers.has(id))return;
    if(authoringLayer?.id===id&&showLayerReturn&&previousLayerVisit.kind==='route'&&previousLayerVisit.layerId!==id&&canTravelLayer()&&
      canvasSelectionRef.current.length===1&&previousLayerVisit.landingDisplayId===selectedNodeDisplay?.nodeDisplayId&&
      !previousLayerVisit.selection.some(item=>authoredConfig.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.layerId===id))){
      returnToPreviousLayerVisit();setNotice('');return;
    }
    clearLayerReveal(id);
    if(authoringLayer?.id===id){
      const lead=canvasSelectionRef.current.at(-1);
      const remaining=authoredConfig.nodeDisplays.find(node=>node.id===lead?.nodeDisplayId)?.layerId;
      const target=layerAfterTemporaryExit(authoredConfig.layers,remaining,
        lastVisibleLayer.current?.scope===viewScopeId?lastVisibleLayer.current.id:undefined);
      if(target)selectAuthoringLayer(target,{additive:true,selectionOnly:true});
      else{
        setAuthoringLayerId('');
        setFocusContextRenderIds(undefined);
        setLayerVisits(previous=>previous.filter(visit=>visit.viewScope!==viewScopeId));
      }
    }
    layerSelectionCache.current.delete(JSON.stringify([viewScopeId,id]));
    setNotice('');
  }
  async function setLayerVisibility(id:string,visible:boolean){
    if(!ws||!authoredConfig||projectReadOnly||layerWorkspaceMode==='preview'||restoreWriting||layerActivity.pending())return;
    const session=draftSession,viewId=ws.view.id;
    try{
      await commitLayerAction({type:'visibility',id,visible},authoredConfig,viewId,session,ws);
      if(session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId)return;
      if(!visible)clearLayerReveal(id);
      if(visible){
        const anchor=canvasLinkStartRef.current,latest=latestWorkspace.current;
        const inspection=latest&&inspectAuthoredDisplay(latest.view);
        const node=anchor&&canvasLinkMode&&anchor.session===session&&anchor.viewId===viewId&&inspection?.status==='authored'
          ?inspection.config.nodeDisplays.find(item=>item.id===anchor.nodeDisplayId&&item.entityId===anchor.recordId&&item.layerId===id):undefined;
        if(anchor&&node){
          const renderId=JSON.stringify(['node-display',viewId,node.id]);
          const next=[{recordId:anchor.recordId,nodeDisplayId:node.id,renderId}];
          canvasSelectionRef.current=next;setCanvasSelection(next);setSelected(anchor.recordId);setSelectedNodeRenderId(renderId);latestNodeDisplay.current=node.id;
        }
      }
      setNotice(`已${visible?'显示':'隐藏'}「${layerName(id)}」`,'confirmation');
    }catch(error){setNotice(editFailureMessage(error,`图层未更新：${String(error)}`));}
  }
  // Creating a layer and switching through the layer list share one editing
  // context. Save the outgoing selection before changing the active layer.
  // An additive selection or an unfinished link can intentionally span layers.
  function applyAuthoringLayer(scope:string,config:AuthoredDisplayConfig,id:string,
    options:{additive:boolean;selectionOnly?:boolean;created?:boolean}){
    const created=options.created;
    setLayerVisits(previous=>previous.filter(visit=>visit.viewScope!==scope));
    if(!canvasLinkMode)invalidateRelationChoice();
    const cacheKey=(layerId:string)=>JSON.stringify([scope,layerId]);
    if(authoringLayer){
      const key=cacheKey(authoringLayer.id);
      layerSelectionCache.current.set(key,{
        recordId:selected,renderId:selectedNodeRenderId,selection:structuredClone(canvasSelectionRef.current),searchPicked:[...searchPicked],
      });
      if(spatialControls.current&&spatialReady)
        layerCameraCache.current.set(key,{mode:'3d',state:spatialControls.current.snapshot().camera});
    }
    if(created){
      // No previous camera or selection belongs to a newly allocated layer.
      pendingAuthoringLayerFocus.current=undefined;
    }else{
      const cached=layerCameraCache.current.get(cacheKey(id));
      const plan=planAuthoringLayerFocus(config,id,latestNodeDisplay.current,!!cached);
      pendingAuthoringLayerFocus.current={viewScope:scope,layerId:id,plan,cached};
    }
    setAuthoringLayerId(id);setEditingReveal(created||options.selectionOnly?undefined:{viewScope:scope,layerId:id});setRouteReveal(undefined);
    setFocusContextRenderIds(undefined);
    setCanvasMoveMode(false);
    setCanvasCreateMode(false);setCanvasCreateDraft(undefined);
    if(!options.additive&&!canvasLinkMode){
      const restored=!created&&layerSelectionCache.current.get(cacheKey(id));
      if(restored){
        canvasSelectionRef.current=restored.selection;setCanvasSelection(restored.selection);
        setSelected(restored.recordId);setSelectedNodeRenderId(restored.renderId);setSearchPicked(restored.searchPicked);
      }else{
        const next=created?[]:canvasSelectionRef.current.filter(item=>item.nodeDisplayId&&
          config.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.layerId===id));
        setSearchPicked([]);
        canvasSelectionRef.current=next;setCanvasSelection(next);
        const lead=next.at(-1);setSelected(lead?.recordId??'');setSelectedNodeRenderId(lead?.renderId);
      }
      clearRelationSelection();setDeletePrompt(undefined);
    }
  }
  function selectAuthoringLayer(id:string,options:{additive:boolean;selectionOnly?:boolean},discardLiterature=false,afterLive=false){
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    skipAuthoringFocus.current=false;
    if(!afterLive&&livePending){const session=draftSession,viewId=ws?.view.id,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current)&&modeRef.current===sourceMode)selectAuthoringLayerRef.current?.(id,options,discardLiterature,true);});return;}
    if(!viewScopeId||!authoredConfig||layerWorkspaceMode!=='edit'||relationChoiceBusyRef.current)return;
    const target=authoredConfig.layers.find(layer=>layer.id===id);
    if(!target)return;
    if(canvasCreateDraftRef.current&&id!==authoringLayerRef.current){
      setNotice('请先完成当前的画布建点命名，或按 Esc 取消后再切换目标图层。');return;
    }
    if(authoringLayer?.id===id){
      if(!target.visible)setEditingReveal({viewScope:viewScopeId,layerId:id});
      return;
    }
    if(!discardLiterature&&!options.additive&&mode==='record'&&Object.values(literatureDraftsRef.current).some(value=>!!value.trim())){
      const selection=structuredClone(canvasSelectionRef.current);
      const next=selection.filter(item=>item.nodeDisplayId&&authoredConfig.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.layerId===id));
      if((next.at(-1)?.recordId??'')!==selected){
        const session=draftSession,baseline=ws,revision=draftClock.current;
        requestDraftAction({kind:'record',session,recordId:selected},true,'target',()=>{
          if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current!==baseline||!sameValue(selection,canvasSelectionRef.current)||draftClock.current!==revision)return;
          clearLiteratureDrafts();selectAuthoringLayerRef.current?.(id,options,true,true);
        });return;
      }
    }
    applyAuthoringLayer(viewScopeId,authoredConfig,id,options);
    setNotice(`当前编辑层：${target.name}`,'confirmation');
  }
  selectAuthoringLayerRef.current=selectAuthoringLayer;
  useEffect(()=>{
    if(skipAuthoringFocus.current){
      skipAuthoringFocus.current=false;
      pendingAuthoringLayerFocus.current=undefined;
      return;
    }
    const pending=pendingAuthoringLayerFocus.current;
    if(!pending)return;
    if(pending.viewScope!==viewScopeId){pendingAuthoringLayerFocus.current=undefined;return;}
    if(authoringLayer?.id!==pending.layerId)return;
    const camera=pending.cached;
    {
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
    }
    pendingAuthoringLayerFocus.current=undefined;
  },[viewScopeId,authoringLayer?.id,authoredCanvas.scene,spatialReady,versionedDepth]);
  async function reorderAuthoringLayer(id:string,index:number){
    const current=latestWorkspace.current,layer=authoredConfig?.layers.find(item=>item.id===id);
    if(!current||!layer||writingWorkspace.current)return;
    const release=layerActivity.acquire(layer);
    if(!release)return;
    try{
      const operation={type:'layer.move' as const,id,index};
      await commitUnifiedHistory(current,{kind:'edit',operations:[{type:'view.edit',viewId:current.view.id,operations:[operation]}]});
      setNotice(`已调整「${layerName(id)}」的顺序，可撤销。`);
    }catch(error){setNotice(editFailureMessage(error,`未能调整图层顺序：${String(error)}`));}
    finally{release();}
  }
  function isGrouped(id:string){return (snapshot?.relations.get(id)?.mailuoSemantics?.items.length??0)>1;}
  function chooseByDisplay(id:string){return !!previewReading||isGrouped(id);}
  function relationName(id:string,scope?:readonly string[]){
    const source=snapshot?.relations.get(id);
    const relation=source&&scope?relationAtDisplay(source,scope):source;
    if(scope&&!relation)return '找不到选定的判断';
    if(relation?.mailuoSemantics&&isGrouped(id))return relation.mailuoSemantics.items.map(item=>
      relationTypes.find(type=>type.id===item.relationTypeId)?.label||item.relationTypeId).join('、');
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
    const position=renderId?authoredCanvas.scene?.positions.get(renderId)??(record&&!versionedCanvas.readingOrderOnly?renderView?.positions[record.id]:undefined):undefined;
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
      graphRevision:snapshot.revision,viewRevision:projectService.historyState()?.revision??0,
      projection:{level:projection.level??'当前尺度',contractVersion:authoredConfig?.version,visibleNodes:projection.nodes.length,
        visibleRelations:new Set(projection.edges.map(edge=>edge.relationId)).size,renderId},
      layout:{source:versionedCanvas.readingOrderOnly&&!position?'聚焦阅读':display?.position?'作者位置覆盖':authoredCanvas.scene?'ELK':record&&ws.view.positions[record.id]?'视图坐标':
        '空间投影布局',layer:layerId?layerName(layerId):undefined,position,fixed:display?.fixed,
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
          sourceIds:[...evidence.sourceIds]};
      }),renderer:'3d' as const,zoom,
    };
  }
  const readingRecord=!!selectedRecord&&mode==='explore'&&!layerEditorOpen&&!copyPanelOpen&&!selectedRelation&&!relationLineChoices.length&&!reveal;
  const singleReader=readingRecord&&(canvasSelection.length<=1||projectReadOnly||layerWorkspaceMode==='preview')&&!!ws&&!!snapshot;
  const inspection=useReadingInspection(JSON.stringify([viewScopeId,layerWorkspaceMode,selectedNodeDisplay?.renderId]),singleReader);
  const panel=inspection.panel;
  const activeRoute=panel?.kind==='connection'?routeOptions.find(item=>item.renderId===panel.renderId):undefined;
  const observation=panel&&panel.kind!=='connection'?panel.kind:undefined;
  const partner=panel?.kind==='compare'?panel.partner:undefined;
  useLayoutEffect(()=>{
    const pending=pendingComparison.current;
    if(!pending||pending.scope!==viewScopeId)return;
    if(!previewReading||!detailsOpen||selectedNodeRenderId!==pending.primary){
      pendingComparison.current=undefined;
      return;
    }
    if(!singleReader||!ws||pending.primary!==selectedNodeDisplay?.renderId)return;
    const {other}=pending;
    const renderId=nodeDisplayRenderId(ws.view.id,other.displayId);
    if(!partner){
      inspection.open({kind:'compare',partner:{recordId:other.recordId,renderId}});
      return;
    }
    pendingComparison.current=undefined;
    if(partner.renderId===renderId&&comparisonBody.current)restoreComparison(comparisonBody.current,other);
  },[viewScopeId,selectedNodeRenderId,selectedNodeDisplay?.renderId,singleReader,!!previewReading,detailsOpen,partner]);
  const previewTarget=inspection.dockTarget??activeRoute?.renderId??partner?.renderId;
  function compareWith(recordId:string,renderId:string){
    if(panel?.kind!=='compare'||recordId===selected)return;
    inspection.open({kind:'compare',partner:{recordId,renderId}});
  }
  const canvasContext=useMemo(()=>canvasReading(readingContext,previewTarget,heldPlane),
    [readingContext,previewTarget,heldPlane]);
  function inspectRoute(renderId:string,trigger?:HTMLElement){
    if(!canTravelLayer('reading-selection')||!routeOptions.some(item=>item.renderId===renderId))return;
    clearRelationSelection();
    if(previewReading)showReadingDock('details',true);
    inspection.open({kind:'connection',renderId},trigger);
  }
  // Following a relation participant is an explicit lookup, including when
  // the target occurrence is outside the current focus.
  function readOccurrence(node:AuthoredViewNodeDisplay){
    if(!ws||pendingLayerFocus.current||pendingLayerReturn.current||!canTravelLayer('reading-selection')||
       !snapshot?.records.has(node.entityId))return;
    inspection.reset();
    selectCanvasRecord(node.entityId,nodeDisplayRenderId(ws.view.id,node.id),false,{fromSearch:true});
    showReadingDock('details',true);
  }
  function openDirectoryRelation(id:string,primaryDisplayId=readingSelectedDisplay?.id){
    const display=authoredConfig?.relationDisplays.find(item=>item.id===id);
    if(!ws||!display||!snapshot?.relations.has(display.relationId)||pendingLayerFocus.current||pendingLayerReturn.current)return;
    const branch=previewReading&&(display.branches.find(item=>item.nodeDisplayId===primaryDisplayId)??display.branches[0]);
    if(branch){
      const node=authoredConfig?.nodeDisplays.find(n=>n.id===branch.nodeDisplayId&&n.layerId===display.layerId);
      if(node)readOccurrence(node);
    }
    const renderId=branch?JSON.stringify(['relation-branch',ws.view.id,display.id,branch.id]):
      relationDisplayRenderId(ws.view.id,display.id);
    openRelationLine(display.relationId,renderId);
  }
  function readParticipant(recordId:string,role:string){
    if(!authoredConfig||!previewReading||!canTravelLayer('reading-selection'))return;
    const display=authoredConfig.relationDisplays.find(d=>d.id===activeLine?.displayId);
    const branches=display?.branches.filter(item=>item.participantId===recordId)??[];
    const inRole=branches.filter(item=>item.role===role);
    const occurrences=new Set((inRole.length?inRole:branches).map(b=>b.nodeDisplayId));
    const choices=authoredConfig.nodeDisplays.filter(n=>n.entityId===recordId&&(!occurrences.size||occurrences.has(n.id)));
    if(choices.length===1){readOccurrence(choices[0]);return;}
    if(!choices.length){setNotice('当前视图中没有这条记录。');return;}
    rememberLookupOrigin();
    setSearch(referenceRecordNames.get(recordId)??'');setDockTab('search');
    showReadingDock('hierarchy',true);
  }
  function locateObservation(id:string){
    const node=authoredConfig?.nodeDisplays.find(n=>n.id===id);
    const record=node&&snapshot?.records.get(node.entityId);
    if(node&&record&&canTravelLayer()){
      inspection.reset();chooseSearchDisplay(record,node.id,false);
    }
  }
  function locateParticipant(id:string){
    const record=snapshot?.records.get(id);
    if(!record||!canTravelLayer())return;
    inspection.reset();
    if(authoredConfig?.nodeDisplays.filter(node=>node.entityId===id).length===1)chooseSearchResult(record);
    else {
      rememberLookupOrigin();setSearch(referenceRecordNames.get(id)??'');setDockTab('search');
      if(previewReading)showReadingDock('hierarchy',true);
    }
  }

  const semanticInspector=mode==='explore'&&!layerEditorOpen&&selectedRelation?.mailuoSemantics?.items.length&&directPair(selectedRelation);
  // The relation chooser and quote composer must agree on sources across
  // every assertion, including sources linked through research contexts.
  function candidateMeanings(candidate:RelationEntity,includeName=true){
    const {rows,evidence}=relationEvidenceSummary(candidate);
    for(const citation of workspaceCitations?.evidence?.citations.values()??[])if(citation.target.kind==='relation'&&citation.target.id===candidate.id)evidence.sourceIds.add(citation.locator.sourceId);
    return <>
      {rows.map(({relation,type:rowType},index)=><div className="candidate-meaning" key={index}>
        {(includeName||rows.length>1)&&<strong>{rowType?.label??'未命名关系类型'}</strong>}
        <p>{Object.entries(relation.roles).filter(([,ids])=>ids.length).map(([role,ids])=>
          `${roleLabel(role,rowType?.roles[role]?.label)} ${ids.map(id=>referenceRecordNames.get(id)??'找不到原记录').join('、')}`).join('　')}</p>
        {typeof relation.fields.description==='string'&&relation.fields.description&&<p>{relation.fields.description}</p>}
      </div>)}
      {!!evidence.sourceIds.size&&<p>来源：{[...evidence.sourceIds].map(id=>referenceSourceNames.get(id)??'找不到原来源').join('、')}</p>}
    </>;
  }
  function relationEvidenceSummary(candidate:RelationEntity){
    const type=relationTypes.find(item=>item.id===candidate.typeId);
    const meanings=candidate.mailuoSemantics?.items;
    const rows=meanings?.length?meanings.map(item=>({
      relation:{id:candidate.id,typeId:item.relationTypeId,schemaVersion:item.schemaVersion,fields:item.fields,roles:item.roles},
      type:relationTypes.find(def=>def.id===item.relationTypeId),sources:item.sourceIds??[]
    })):[{relation:candidate,type,sources:[]}];
    const evidence=collectRelationEvidence(candidate,type,ws?.contexts??[]);
    for(const row of rows){
      for(const id of row.sources)evidence.sourceIds.add(id);
      for(const id of collectRelationEvidence(row.relation,row.type,[]).sourceIds)evidence.sourceIds.add(id);
    }
    return {type,rows,evidence};
  }
  function relationDetails(owner:RelationEntity,editHost?:HTMLSpanElement|null){
    if(!ws||!snapshot)return null;
    const canEdit=!projectReadOnly&&!reveal&&layerWorkspaceMode==='edit'&&!stylePanelOpen&&!nodeStyleOpen&&!savingRelation;
    const local=mode==='explore'&&owner===selectedRelation;
    const visible=local&&!canEdit?pinned:undefined;
    if(visible&&!onCanvas)return <p role="status">找不到这处连线选定的判断。</p>;
    const relation=visible&&onCanvas?onCanvas:owner;
    const citations=[...(workspaceCitations?.evidence?.citations.values()??[])].flatMap(c=>
      c.target.kind==='relation'&&c.target.id===relation.id&&
        (!visible||!('semanticId' in c.target)||typeof c.target.semanticId!=='string'||visible.includes(c.target.semanticId))?[{sourceId:c.locator.sourceId,
        semanticId:'semanticId' in c.target&&typeof c.target.semanticId==='string'?c.target.semanticId:undefined}]:[]);
    const transfer=readingRelation&&local&&canTravelLayer('relation')&&!projectReadOnly
      ?<button type="button" className="zoom-chip" title={'在「'+layerName(readingRelation.layerId)+'」编辑关系'}
        onClick={()=>transferReadingRelation(readingRelation)}>转到编辑</button>:undefined;
    return <SemanticDetails pinned={local&&canEdit?pinned:undefined} headerAction={transfer} displayTitle={local?readingCaption:undefined} editHost={editHost} key={'semantics:'+relation.id} relation={relation} type={relationTypes.find(type=>type.id===relation.typeId)}
      types={relationTypes} snapshot={snapshot} contexts={ws.contexts??[]} presentation={ws.presentation} citations={citations} citationsReliable={!!workspaceCitations?.evidence&&!workspaceCitations?.error}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} sourceName={id=>referenceSourceNames.get(id)??'找不到原来源'}
      roleName={role=>canvasRoleName(relation.id,role)} onFocus={previewReading?readParticipant:focusContextRecord}
      edit={canEdit?draft=>setSemanticDraft({...draft,workspace:ws}):undefined}
      onEdit={canEdit?()=>{showRelation(relation.id);changeMode('relation');}:undefined}/>;
  }
  function nameOfRole(relationId:string,role:string){
    return canvasRoleName(relationId,role);
  }
  // Most canvas edits never open a relation list. Build its labels only on
  // demand and share the same disambiguation with fields and project resources.
  const relationReferences=useMemo(()=>{
    let options:ReferenceOption[]|undefined;
    return ()=>options??=disambiguateOptions(relationsList.map(relation=>({id:relation.id,
      label:[relationName(relation.id),participantNames(relation,id=>referenceRecordNames.get(id)??'未命名记录')].filter(Boolean).join(' · '),
      context:referenceText(relation.fields.description),
    })));
  },[relationsList,referenceRecordNames,snapshot,relationTypes]);
  const relationChoices=relationLineChoices.map(line=>{
    const branch=authoredBranchFor(line.renderId);
    const relation=relationName(line.relationId,branch?.visibleSemanticIds);
    const label=branch?[relation,layerName(branch.layerId),...chooseByDisplay(line.relationId)?[]:[nameOfRole(line.relationId,branch.role)]].join(' · '):relation;
    return {id:line.renderId,line,branch,label,context:branch?referenceRecordNames.get(branch.participantId):
      relationReferences().find(option=>option.id===line.relationId)?.label};
  });
  const describedChoices=disambiguateOptions(relationChoices);
  function visibleRelationChoices():VisibleRelationChoice[]{
    const result=new Map<string,VisibleRelationChoice>();
    const details=new Map(relationReferences().map(item=>[item.id,item.label]));
    const authoredBranches=new Map((projection?.edges??[]).flatMap(edge=>'branchId' in edge?[[edge.renderId,edge as ProjectedAuthoredBranch]]:[]));
    const shown=spatialControls.current?.listVisibleRelations();
    for(const edge of shown??[]){
      const entity=snapshot?.relations.get(edge.relationId);
      if(!entity)continue;
      const branch=authoredBranches.get(edge.renderId);
      // Readers open the whole occurrence; only editing needs a result
      // for each independently editable branch of a multi-party relation.
      const whole=ws&&branch&&(previewReading||(!branch.partial&&directPair(entity)))?
        relationDisplayRenderId(ws.view.id,branch.displayId):undefined;
      const grouped=branch&&(whole||isGrouped(edge.relationId));
      const id=grouped?JSON.stringify([edge.relationId,branch.displayId]):branch?.renderId??edge.relationId;
      const role=branch&&canvasRoleName(edge.relationId,branch.role,branch.semanticId);
      const existing=result.get(id);
      if(existing){
        if(role)existing.searchTerms+=' '+role;
        continue;
      }
      const relation=relationName(edge.relationId,branch?.visibleSemanticIds);
      const local=branch?.visibleSemanticIds&&relationAtDisplay(entity,branch.visibleSemanticIds);
      const description=local?[relation,participantNames(local,id=>referenceRecordNames.get(id)??'未命名记录')].join(' · '):
        branch?.visibleSemanticIds?relation:details.get(edge.relationId);
      const label=branch?[grouped?description:relation,branch.partial?'部分关系':undefined,layerName(branch.layerId),
        ...grouped?[]:[nameOfRole(edge.relationId,branch.role),referenceRecordNames.get(branch.participantId)]]
        .filter(Boolean).join(' · '):details.get(edge.relationId)??relation;
      result.set(id,{id,label,relationId:edge.relationId,renderId:whole??branch?.renderId,
        searchTerms:[label,description,role].filter(Boolean).join(' ')});
    }
    if(!previewReading&&ws&&authoredConfig&&authoredCanvas.scene){
      const visibleLayers=new Set(authoredCanvas.scene.projection.layers.filter(layer=>layer.weightTarget>0).map(layer=>layer.id));
      const represented=new Set((shown??[]).flatMap(edge=>{const branch=authoredBranches.get(edge.renderId);return branch?[branch.displayId]:[]}));
      for(const display of authoredConfig.relationDisplays){
        if(!visibleLayers.has(display.layerId)||represented.has(display.id)||!snapshot?.relations.has(display.relationId))continue;
        const entity=snapshot.relations.get(display.relationId)!,hasParticipants=Object.values(entity.roles).some(ids=>ids.length>0);
        const id=relationDisplayRenderId(ws.view.id,display.id),relation=relationName(display.relationId,display.mailuoVisibleSemanticIds);
        const label=[relation,hasParticipants?'部分关系':'无参与者',layerName(display.layerId),'无可见分支'].join(' · ');
        result.set(id,{id,label,relationId:display.relationId,renderId:id,searchTerms:[label,display.mailuoVisibleSemanticIds?undefined:details.get(display.relationId)].filter(Boolean).join(' ')});
      }
    }
    return disambiguateOptions([...result.values()]);
  }
  async function restoreLayerHistory(direction:'undo'|'redo'){
    if(!ws||!layerEditorOpen||layerHistoryDraft)throw Error('请先处理图层编辑中的输入。');
    const release=layerActivity.acquire();
    if(!release)throw Error('请等待当前图层操作完成。');
    try{await persistViewChange(direction);}
    finally{release();}
  }
  async function commitLayerAction(action:LayerEditorAction,initial:AuthoredDisplayConfig,viewId:string,session:string,original:Workspace):Promise<AuthoredDisplayConfig>{
    const release=layerActivity.acquire();
    if(!release)throw Error('请等待当前图层操作完成。');
    try{
      await liveQueue.current;
      const current=latestWorkspace.current;
      if(!current||current.view.id!==viewId||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目或视图已变化，请重新操作。');
      const inspected=inspectAuthoredDisplay(current.view);
      if(inspected.status==='occupied')throw Error('图层字段包含无法识别的数据。');
      if(inspected.status==='absent'&&current!==original)throw Error('工作区已变化，请重新打开图层编辑。');
      const before=inspected.status==='authored'?inspected.config:structuredClone(initial);
      if(action.type==='remove-relation'){
        const display=before.relationDisplays.find(item=>item.id===action.id&&item.relationId===action.relationId);
        const relation=editorData(current).snapshot.relations.get(action.relationId);
        if(!display||!relation)throw Error('关系显示已变化，请重新选择。');
        const plan=await projectService.previewDeletion('relation',{type:'relation.display.remove',viewId,displayId:action.id,expectedRelationRevision:relation.revision??0});
        if(!plan.canCommit)throw Error('关联数据中存在无法安全处理的内容，无法移除此显示。');
        if(latestWorkspace.current!==current)throw Error('工作区已变化，请重新操作。');
        await liveInputs.current.idle();
        if(liveInputs.current.hasUnprocessed(session)||latestWorkspace.current!==current||writingWorkspace.current)throw Error('请先核对并处理已接受的输入。');
        writingWorkspace.current=true;
        try{
          const committed=await projectService.commitDeletion(plan);
          setWs(committed.workspace);
          setHistoryState({key:committed.state.key,canUndo:committed.state.canUndo,canRedo:committed.state.canRedo});
          setNotice('已从图层移除关系显示，项目保留关系。可撤销。','confirmation');
        }finally{writingWorkspace.current=false;}
        const result=inspectAuthoredDisplay(latestWorkspace.current!.view);if(result.status!=='authored')throw Error('操作已完成，但无法读取图层。');return result.config;
      }
      if(action.type==='remove-layer'&&JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId,projectService.historyState()?.revision])!==action.revisionToken)throw Error('图层或影响内容已变化，请重新预览。');
      if(action.type==='visibility'&&inspected.status==='authored'){
        await commitUnifiedHistory(current,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitLayerVisibility(viewId,action));
      }else{
        const [affected]=action.type==='set-layout'&&action.mode==='auto'?automaticLayerConfirmation(before,action.id):[];
        const discard=affected?versionedCanvas.prepareAutomatic(affected.id):undefined;
        try{
          const preview=projectService.previewLayerAction(viewId,inspected.status==='absent'?initialLayerPreview?.previewId:undefined,action);
          const plan=affected?await reviewAutomaticLayer(viewId,affected,preview,signal=>confirmManualLayout([affected],true,signal)):await preview;
          if(latestWorkspace.current!==current)throw Error('工作区已变化，请重新操作。');
          const confirmed=!!affected||(plan.requiresConfirmation.length?await confirmManualLayout(plan.requiresConfirmation,true):false);
          if(plan.requiresConfirmation.length&&!confirmed)throw Error('已取消启用自动排布。');
          await commitUnifiedHistory(current,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitLayerAction(plan,confirmed));
        }catch(error){discard?.();throw error;}
      }
      const result=inspectAuthoredDisplay(latestWorkspace.current!.view);
      if(result.status!=='authored')throw Error('操作已完成，但无法读取图层。');
      if(action.type==='remove-node')setNotice('已从图层移除节点显示，项目保留记录和关系。可撤销。','confirmation');
      // The editor's position picker and the canvas must refer to the
      // same appearance. Adding a reference is not a request to pan.
      if(action.type==='add-node'){
        const node=result.config.nodeDisplays.find(n=>n.id===action.display.id&&n.entityId===action.display.entityId);
        if(node&&result.config.layers.some(layer=>layer.id===node.layerId&&layer.visible)){
          clearRelationSelection();
          selectAuthoredDisplay(node);
        }
      }
      if(action.type==='add-layer'&&viewScopeId&&result.config.layers.some(layer=>layer.id===action.id)){
        applyAuthoringLayer(viewScopeId,result.config,action.id,{additive:false,created:true});
        // The new layer status already receives focus and announces the change.
        setNotice('');
      }
      return result.config;
    }finally{release();}
  }
  async function optionallyDelete(operation:GraphDeletion,label:string){
    type Prompt=NonNullable<typeof deletePrompt>;
    if(!ws||writingWorkspace.current||deleteBusy||deletePrompt||selectionDelete)return;
    const request={operation,label:operation.type==='record.delete'&&label===operation.id?'未命名节点':label};
    const pending={...request,pending:true};
    const current=ws,key=cacheKeyRef.current,revision=revisionClock.current;
    setDeletePrompt(pending);
    const finish=(result:Prompt)=>setDeletePrompt(open=>open===pending?result:open);
    try{
      if(operation.type==='relation.delete'){
        const preview=await projectService.previewDeletion('relation',{type:'relation.delete-with-displays',id:operation.id,expectedRelationRevision:operation.expectedRevision??0});
        if(latestWorkspace.current!==current||cacheKeyRef.current!==key||revisionClock.current!==revision)throw Error('工作区已变化，请重新预览。');
        const reasons=preview.blockers.map(blocker=>blocker.kind==='graph-reference'||blocker.kind==='resource-reference'||blocker.kind==='archived-reference'?'其他数据仍引用此关系，请先处理相关引用。':blocker.kind==='stale-preview'||blocker.kind==='stale-revision'?'工作区已变化，请重新预览。':'关联数据中存在无法安全处理的内容。');
        finish({...request,relationPreview:preview,key,revision,blockingReasons:reasons,...(!preview.canCommit?{error:'现有数据阻止删除，请先处理下列影响。',detail:JSON.stringify(preview.blockers,null,2)}:{})});
      }else if(operation.type==='record.delete'){
        const preview=await projectService.previewDeletion('record',{type:'record.delete-linked',id:operation.id,expectedRevision:operation.expectedRevision});
        if(latestWorkspace.current!==current||cacheKeyRef.current!==key||revisionClock.current!==revision)throw Error('工作区已变化，请重新预览。');
        const recordName=(id:string)=>{const name=referenceRecordNames.get(id);return !name?'找不到原节点':name===id?'未命名节点':name;};
        const {snapshot:graph,recordTypes,relationTypes}=editorData(current);
        const relationLabel=(id:string)=>{if(!graph.relations.has(id))return '找不到原关系';
          const name=relationName(id);return name===id?'未命名关系':name;};
        const fieldName=(kind:'record'|'relation',id:string,fieldId:string)=>{
          const owner=kind==='record'?graph.records.get(id):graph.relations.get(id);
          const type=owner&&(kind==='record'?recordTypes.get(owner.typeId):relationTypes.get(owner.typeId));
          const name=referenceText(type?.fields.find(field=>field.id===fieldId)?.label);
          return name&&name!==fieldId?name:'未命名字段';
        };
        const refs=[...preview.fieldReferences,...preview.blockers.filter(item=>item.kind==='field-reference')];
        const names={
          records:Object.fromEntries([...graph.records.keys()].map(id=>[id,recordName(id)])),
          relations:Object.fromEntries([...graph.relations.keys()].map(id=>[id,relationLabel(id)])),
          sources:Object.fromEntries([...graph.sources.values()].map(source=>{const name=referenceText(source.title);return [source.id,name&&name!==source.id?name:'未命名来源'];})),
          fields:Object.fromEntries(refs.map(item=>[JSON.stringify([item.ownerKind,item.ownerId,item.fieldId]),fieldName(item.ownerKind,item.ownerId,item.fieldId)])),
        };
        const describeRole=(relationId:string,role:string)=>{
          const relation=graph.relations.get(relationId);
          const definition=relation&&relationTypes.get(relation.typeId)?.roles[role];
          const label=referenceText(definition?.label);
          return label&&label!==role?label:['source','target','sender','recipient','author'].includes(role)?roleLabel(role):'未命名角色';
        };
        const relationDetails=Object.fromEntries(preview.relations.map(effect=>{
          const relation=graph.relations.get(effect.relationId);
          const type=relation&&relationTypes.get(relation.typeId);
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
        finish({...request,preview,key,revision,relationDetails,blockingReasons,names,
          ...(!preview.canCommit?{error:'现有数据阻止删除，请先处理下列影响。',detail:JSON.stringify(preview.blockers,null,2)}:{})});
      }else finish({...request,error:'无法预览此删除操作。'});
    }catch(error){
      const detail=error instanceof Error?error.message:String(error);
      finish({...request,error:detail.includes('工作区已变化')?detail:'无法生成删除预览，请检查工作区后重试。',detail});
    }
  }
  async function confirmDeletion(){
    if(!ws||!deletePrompt||deletePrompt.pending||deletePrompt.error||deleteBusy||writingWorkspace.current)return;
    const {operation,label}=deletePrompt;
    setDeleteBusy(true);let writing=false;
    try{
      if(deletePrompt.relationPreview||deletePrompt.preview){
        const current=latestWorkspace.current;
        await liveInputs.current.idle();
        if(cacheKeyRef.current!==deletePrompt.key||revisionClock.current!==deletePrompt.revision||
          !current||latestWorkspace.current!==current||writingWorkspace.current)
          throw Error('工作区已变化，请重新预览。');
        const session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
        if(liveInputs.current.hasUnprocessed(session))throw Error('请先核对并处理已接受的输入。');
        writingWorkspace.current=true;writing=true;
        const result=await projectService.commitDeletion((deletePrompt.relationPreview??deletePrompt.preview)!);
        setWs(result.workspace);
        setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
        setDeletePrompt(undefined);
        if(operation.type==='record.delete'&&selected===operation.id){setSelected('');setSelectedNodeRenderId(undefined);}
        if(operation.type==='relation.delete'&&selectedRelationId===operation.id)clearRelationSelection();
        setNotice(`已删除「${label}」的共享${operation.type==='record.delete'?'记录':'关系'}及其各处显示，可撤销。`);
        return;
      }
      throw Error('请重新生成删除预览。');
    }catch(error){setDeletePrompt({...deletePrompt,error:error instanceof ProjectEditOutcomeError?error.message:deletePrompt.preview||deletePrompt.relationPreview?'工作区已变化或删除未能完成，请重新预览。':error instanceof Error?error.message:String(error),
      ...(deletePrompt.preview||deletePrompt.relationPreview?{detail:error instanceof Error?error.message:String(error)}:{})});}
    finally{if(writing)writingWorkspace.current=false;setDeleteBusy(false);}
  }
  async function removeSelectedBranch(){
    if(!ws||!authoredConfig||!activeLine||removingBranch!==activeLine.renderId)return;
    try{
      await commitLayerAction({type:'remove-branch',displayId:activeLine.displayId,branchId:activeLine.branchId},authoredConfig,ws.view.id,draftSession,ws);
      clearRelationSelection();
      setNotice('已移除此关系分支，可在图层编辑中撤销。');
    }catch(error){setNotice(editFailureMessage(error,`分支未移除。${String(error)}`));}
  }
  const createRecord=async()=>{
    if(historyOutcome?.session===draftSession){setNotice(historyOutcome.message);return;}
    if(!ws||writingWorkspace.current)return;
    try{
      const draftRevision=draftClock.current,transition=transitionIntent.current;
      const targetId=recordCreationLayer?.scope===viewScopeId?recordCreationLayer?.id:undefined;
      const canCommit=()=>modeRef.current==='record'&&!recordDraftTargetRef.current&&draftClock.current===draftRevision&&transitionIntent.current===transition&&
        (targetId!==undefined||!authoredConfig||authoringLayerRef.current===authoringLayer?.id);
      const id=`user:${crypto.randomUUID()}`;
      if(typeId&&!chosenType)throw Error('所选类型已不存在，请重新选择。');
      const fields:Record<string,unknown>={};
      for(const field of chosenType?.fields??[]){const raw=Object.hasOwn(values,field.id)?values[field.id]:undefined;const value=raw===undefined&&field.defaultValue!==undefined?field.defaultValue:parseFieldValue(field,raw??'');if(value!==undefined)fields[field.id]=value;}
      const intent={viewId:ws.view.id,recordId:id,...(chosenType?{typeId:chosenType.id}:{}),fields,name:values.name??'',...(authoredConfig||targetId?{layerId:layerForCreation(targetId)}:{}),...(selected?{anchorId:selected}:{})};
      const plan=await projectService.previewRecordCreation(intent,canCommit);
      if(latestWorkspace.current!==ws)throw Error('工作区已变化，请重新操作。');
      await commitUnifiedHistory(ws,{kind:'edit',operations:[]},canCommit,undefined,undefined,undefined,undefined,()=>projectService.commitRecordCreation(plan),{kind:'record',id:plan.record.id,typeId:typeIdRef.current,fieldIds:Object.keys(plan.record.fields),wasNew:true});
      const next=latestWorkspace.current;
      if(!next||next.view.id!==ws.view.id||draftSession!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])
        ||transition!==transitionIntent.current||modeRef.current!=='record')return;
      const config=next.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
      // A form supplies a record, not a clicked point. Resolve its committed
      // occurrence in this view before asking the camera to make room for it.
      const display=plan.layerId?config?.nodeDisplays.find(node=>node.entityId===id&&node.layerId===plan.layerId):undefined;
      if(display)selectAuthoredDisplay(display,'record');
      else {setSelected(id);setSelectedNodeRenderId(undefined);}
      if(!chosenType)setTypeId(plan.typeId);
      setValues({});setRecordDraftTarget(undefined);clearEditorDraft();setNotice('已创建节点');
    }catch(error){setNotice(error instanceof ProjectEditOutcomeError?error.message:`节点未创建：${error instanceof Error?error.message:String(error)}`);}
  };
  const firstNodeName=useRef<HTMLInputElement>(null);
  const createRecordButton=useRef<HTMLButtonElement>(null);
  const createSourceButton=useRef<HTMLButtonElement>(null);
  function createRecordOnEnter(event:ReactKeyboardEvent<HTMLElement>){
    if(recordDraftTarget||projectReadOnly)return;
    const target=event.target;
    if(!(target instanceof HTMLTextAreaElement)&&(!(target instanceof HTMLInputElement)||!['text','number'].includes(target.type)))return;
    if(!isSubmitEnter(event,composingInput.current,target instanceof HTMLTextAreaElement))return;
    event.preventDefault();event.stopPropagation();createRecordButton.current?.click();
  }
  function resumeFieldOnEnter(event:ReactKeyboardEvent<HTMLElement>,field:FieldDefinition,kind:'record'|'relation'){
    const target=event.target;
    if(!(target instanceof HTMLTextAreaElement)&&(!(target instanceof HTMLInputElement)||!['text','number'].includes(target.type)))return;
    const group=kind==='record'?liveRecordGroup.current:liveRelationGroup.current;
    if(!isSubmitEnter(event,!!group?.composing||composingInput.current,target instanceof HTMLTextAreaElement))return;
    const id=kind==='record'?recordDraftTarget?.record.id:editingRelation?.id;
    const input=id?(kind==='record'?invalidRecordValues.current:invalidRelationValues.current).receipt(JSON.stringify([draftSession,id,field.id])):undefined;
    if(!input)return;
    event.preventDefault();event.stopPropagation();
    // onChange already scheduled this value. Re-accepting Enter during preview
    // advances draftRevision and makes this very preview appear stale.
    if(!liveInputs.current.canRetryScheduled(input))return;
    if(kind==='record')queueRecordField(field,target.value,false,input);else queueRelationField(field,target.value,false,input);
  }
  function loadRelationDraft(relation:RelationEntity|undefined){
    setEditingRelation(relation);
    setParticipantReview(undefined);
    setRelationError('');setRelationParticipantNotice('');
    setActiveRelationRole(null);
    setRelRoles(relation?.roles??{});
    setRelationDisplayChoices({});
    const loaded=Object.fromEntries(Object.entries(relation?.fields??{}).map(([key,value])=>[key,fieldText(value)]));
    if(relation)for(const field of relationTypes.find(type=>type.id===relation.typeId)?.fields??[]){
      const pending=invalidRelationValues.current.get(JSON.stringify([draftSession,relation.id,field.id]));if(pending!==undefined)loaded[field.id]=pending;
    }
    liveRelationGroup.current=undefined;setRelationValues(loaded);
    if(relation)setRelationType(relation.typeId);
  }
  function showRelation(id:string,afterLive=false,discardDraft=false){
    if(!afterLive&&livePending){const session=draftSession;void liveQueue.current.then(()=>{if(session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))showRelation(id,true,discardDraft);});return;}
    if(!discardDraft&&id!==(editingRelation?.id??'')&&editorDraftDirtyRef.current){requestDraftAction({kind:'other',session:draftSession},true,'target',()=>showRelation(id,true,true));return;}
    loadRelationDraft(snapshot?.relations.get(id));clearEditorDraft();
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
  async function commitNewRelation(current:Workspace,draft:RelationEntity,defaultType:boolean){
    const canvas=canvasLinkCompletion;
    if(canvas)await checkCanvasPending(canvas);
    const intent={viewId:current.view.id,draft,defaultType,bindings:formBindings(draft.roles,relationDisplayChoices),
      ...(authoredConfig&&!canvas?{layerId:layerForCreation()}:{}),
      ...(canvas?{canvas:{layerId:canvas.layerId,sourceRecordId:canvas.sourceRecordId,targetRecordId:canvas.targetRecordId,sourceDisplayId:canvas.sourceDisplayId,targetDisplayId:canvas.targetDisplayId}}:{})};
    const plan=await projectService.previewRelationCreation(intent);
    if(latestWorkspace.current!==current)throw Error('工作区已变化，请重新操作。');
    const canCommit=canvas?()=>canvas.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&canvas.generation===relationChoiceGeneration.current&&latestWorkspace.current===current&&latestWorkspace.current?.view.id===canvas.viewId:undefined;
    const committed=await commitUnifiedHistory(current,{kind:'edit',operations:[]},canCommit,undefined,undefined,undefined,undefined,()=>projectService.commitRelationCreation(plan),{kind:'relation',id:plan.relation.id,typeId:relationTypeRef.current,fieldIds:Object.keys(plan.relation.fields),wasNew:true});
    if(defaultType)setRelationType(plan.typeId);
    showRelation('',true,true);clearEditorDraft();
    if(canvas){setCanvasLinkCompletion(undefined);setCanvasLinkStart(undefined);setCanvasLinkReveal(undefined);setMode('explore');setCanvasLinkMode(true);}
    const naming=plan.relation.typeId.startsWith('relation.default.')&&nameNewLink(committed,workspaceRelation(committed,plan.relation.id));
    setNotice(canvas?canvasRelationNotice(current,canvas.sourceDisplayId,canvas.targetDisplayId,false,naming):
      naming?'已建立关系，尚未命名':'已建立关系');
  }
  async function confirmParticipantEdit(){
    const review=participantReview;
    if(!review||review.saving||activeParticipantReview.current!==review||writingWorkspace.current)return;
    const pending={...review,saving:true,error:undefined};
    setParticipantReview(pending);
    try{
      const current=review.workspace;
      const unchanged=()=>activeParticipantReview.current===pending&&latestWorkspace.current===current&&
        cacheKeyRef.current===review.key&&draftClock.current===review.draftRevision&&
        sameValue(buildRelationDraft(editingRelation),review.draft);
      if(!unchanged())throw Error('工作区已变化，请取消后重新操作；输入仍然保留。');
      // Older authorities need a new preview to bind the user's choices.
      const plan=review.plan.ready||review.plan.resolveOnCommit?review.plan:
        await projectService.previewParticipants(review.draft,review.choices);
      if(!plan.ready&&!plan.resolveOnCommit)throw Error('请为每一处受影响的分支选择显示位置或暂不显示。');
      await commitParticipantPlan(current,plan,plan.resolveOnCommit?review.choices:undefined,unchanged);
      if(activeParticipantReview.current!==pending)return;
      setParticipantReview(undefined);showRelation('',true,true);clearEditorDraft();setNotice('已保存关系');
    }catch(error){
      if(activeParticipantReview.current!==pending)return;
      const message=error instanceof Error?error.message:String(error);
      setParticipantReview({...review,error:/stale|baseline changed|其他标签页|缓存已变化|预览已失效/i.test(message)?'工作区已变化，请取消后重新操作；输入仍然保留。':error instanceof StructuralDependencyError?relationFailureMessage(error,true):message});}
  }
  async function commitParticipantPlan(current:Workspace,plan:ProjectParticipantPreview,resolutions?:Record<string,string>,unchanged?:()=>boolean){
    await liveInputs.current.idle();
    const session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
    if(liveInputs.current.hasUnprocessed(session))throw Error('请先核对并处理已接受的输入。');
    if(writingWorkspace.current||latestWorkspace.current!==current||unchanged&&!unchanged())throw Error('工作区已变化，请重新预览。');
    writingWorkspace.current=true;
    try{const result=await projectService.commitParticipants(plan,resolutions);
      setWs(result.workspace);
      setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
    }finally{writingWorkspace.current=false;}
  }
  const createRelation=async()=>{
    if(historyOutcome?.session===draftSession){setNotice(historyOutcome.message);return;}
    if(!ws||writingWorkspace.current||savingRelationRef.current)return;
    savingRelationRef.current=true;setSavingRelation(true);
    setRelationError('');
    const updating=!!editingRelation;
    try{
      const original=editingRelation&&snapshot?.relations.get(editingRelation.id);
      if(editingRelation&&!original)throw Error('此关系已被撤销或移除，请重新选择');
      let draft:RelationEntity,defaultType=false;
      if(!chosenRelation&&!editingRelation){
        if(relationType)throw Error('所选关系类型已不存在，请重新选择。');
        const sourceId=relRoles.source?.[0],targetId=relRoles.target?.[0];
        if(!sourceId||!targetId)throw Error('请选择关系的起点和终点。');
        defaultType=true;draft={id:`user-relation:${crypto.randomUUID()}`,typeId:'',schemaVersion:1,roles:{source:[sourceId],target:[targetId]},fields:{}};
      }else draft=buildRelationDraft(original);
      if(editingRelation){
        if((draft.revision??0)!==(editingRelation.revision??0))throw Error('关系已变化，请保留输入并重新选择。');
          const key=cacheKeyRef.current,draftRevision=draftClock.current,plan=await projectService.previewParticipants(draft);
          if(latestWorkspace.current!==ws||cacheKeyRef.current!==key||draftClock.current!==draftRevision)throw Error('工作区已变化，请重新操作；输入仍然保留。');
          if(plan.impacts.length){setParticipantReview({workspace:ws,key,draftRevision,draft,plan,choices:{}});return;}
          if(!plan.ready)throw Error('请处理受影响的关系显示。');
          await commitParticipantPlan(ws,plan);
        showRelation('',true,true);clearEditorDraft();setNotice('已保存关系');return;
      }
      if(authoredConfig&&!canvasLinkCompletion){
        const candidates=await projectService.relationCandidates(Object.values(draft.roles).flat(),false);
        if(candidates.length){await offerRelationChoice(ws,layerForCreation(),candidates,{form:{draft,defaultType}});return;}
      }
      await commitNewRelation(ws,draft,defaultType);
    }catch(error){setRelationError(relationFailureMessage(error,updating));}
    finally{savingRelationRef.current=false;setSavingRelation(false);}
  };
  const existingDraftType=types.find(type=>type.id===schemaTargetId);
  const retainedFieldIds=new Set(recordTypeFields.map(field=>field.id));
  const originalFieldIds=new Set(existingDraftType?.fields.map(field=>field.id));
  const removedSchemaFields=existingDraftType?.fields.filter(field=>!retainedFieldIds.has(field.id))??[];
  const addedSchemaFields=existingDraftType?recordTypeFields.filter(field=>!originalFieldIds.has(field.id)):[];
  const schemaImpactKey=existingDraftType&&removedSchemaFields.length
    ?JSON.stringify([draftSession,projectRevision,editorDraftRevision,existingDraftType.id,removedSchemaFields.map(field=>field.id)]):undefined;
  const [schemaImpactState,setSchemaImpactState]=useState<{key:string;impacts:SchemaStyleImpact[];uninspectable:string[];error?:string}>();
  useEffect(()=>{
    if(!ws||!existingDraftType||!schemaImpactKey){setSchemaImpactState(undefined);return;}
    let active=true;const key=schemaImpactKey;
    void projectService.schemaImpact(existingDraftType.id,removedSchemaFields.map(field=>field.id)).then(result=>{if(active)setSchemaImpactState({key,...result});},error=>{if(active)setSchemaImpactState({key,impacts:[],uninspectable:[],error:error instanceof Error?error.message:String(error)});});
    return ()=>{active=false;};
  },[schemaImpactKey]);
  const schemaImpact=schemaImpactState?.key===schemaImpactKey?schemaImpactState:undefined;
  const schemaPreference=readExchange(ws?.exchangeState)?.mailuoEditorPreferences as Record<string,unknown>|undefined;
  const schemaReminderDisabled=!!schemaPreference&&typeof schemaPreference==='object'&&!Array.isArray(schemaPreference)&&
    schemaPreference.format==='mailuo-editor-preferences'&&schemaPreference.version===1&&schemaPreference.schemaDropReminderDisabled===true;
  function chooseSchemaTarget(id:string){
    const existing=types.find(type=>type.id===id);
    setSchemaTargetId(existing?.id??'');
    setNewLabel(existing?.label??'');
    setRecordTypeFields(existing?existing.fields.map((field,key)=>({...field,key,label:field.label??field.id})):defaultRecordTypeFields());
    setMigrationDefaults({});
    setConfirmSchemaDrop(false);
    setSuppressSchemaReminder(false);
  }
  const publishSchema=async()=>{
    if(schemaTargetId){
      if(!ws||projectReadOnly){setNotice('当前项目为只读，不能迁移类型；输入仍然保留。');return;}
      if(removedSchemaFields.length&&!schemaReminderDisabled&&!confirmSchemaDrop){setNotice('请确认移除字段及其值。');return;}
      const review=!removedSchemaFields.length||schemaReminderDisabled?{workspace:ws,key:cacheKeyRef.current,typeId:existingDraftType?.id,draftRevision:draftClock.current}:schemaReview.current;
      try{
        if(!review||!ws||review.workspace!==ws||review.key!==cacheKeyRef.current||review.typeId!==existingDraftType?.id||
          review.draftRevision!==draftClock.current||latestWorkspace.current!==ws||
          cacheKeyRef.current!==review.key||!!removedSchemaFields.length&&!schemaReminderDisabled&&schemaReview.current!==review||review.draftRevision!==draftClock.current){
          setConfirmSchemaDrop(false);setNotice('工作区或确认状态已变化，请检查影响后重新确认；输入仍然保留。');return;
        }
        if(removedSchemaFields.length&&!schemaImpact)throw Error('正在检查字段变更的影响，请稍后重试。');
        if(schemaImpact?.error)throw Error(schemaImpact.error);
        if(schemaImpact?.uninspectable.length)throw Error('部分视图的样式无法检查');
        const label=newLabel.trim();if(!label)throw Error('请填写记录类型名称。');
        const fields=completeFields(recordTypeFields),existing=ws.editor.schema.getRecordType(schemaTargetId);
        if(!existing)throw Error('该类型已不存在，请重新选择。');
        const defaults=Object.fromEntries(addedSchemaFields.filter(field=>Object.hasOwn(migrationDefaults,field.id)&&migrationDefaults[field.id]?.trim()).map(field=>[field.id,parseFieldValue(field,migrationDefaults[field.id]!) ]));
        const plan=await projectService.previewSchemaMigration({next:{...existing,label,version:existing.version+1,fields},drop:removedSchemaFields.map(field=>field.id),defaults,disableReminder:suppressSchemaReminder&&!schemaReminderDisabled});
        if(latestWorkspace.current!==ws||cacheKeyRef.current!==review.key||draftClock.current!==review.draftRevision)throw Error('工作区或输入已变化，请重新操作');
        await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitSchemaMigration(plan));
        setTypeId(existing.id);setMode('record');clearEditorDraft();setNotice('已更新工作区');return;
      }catch(error){const message=error instanceof Error?error.message:String(error);
        setNotice(editFailureMessage(error,`操作未执行：${/cannot (?:remove|clear|preserve).*unknown/i.test(message)?'受影响的样式含无法识别的数据，请检查后再操作。':message}；输入仍然保留。`));return;}
    }
    if(!ws||projectReadOnly)return;
    try{
      const label=newLabel.trim();if(!label)throw Error('请填写记录类型名称。');
      const revision=draftClock.current,plan=await projectService.previewSchemaMigration({mode:'publish',target:'record',value:{label,version:1,fields:completeFields(recordTypeFields)}});
      if(latestWorkspace.current!==ws||draftClock.current!==revision)throw Error('工作区或输入已变化，请重新操作');
      await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitSchemaMigration(plan));
      setTypeId(plan.typeId??'');setMode('record');clearEditorDraft();setNotice('已更新工作区');
    }catch(error){setNotice(editFailureMessage(error,`操作未执行：${String(error)}`));}
  };
  const modifySelectedRecord=()=>{
    setNotice('');
    if(ws){
      void (async()=>{try{
        const target=recordDraftTarget;
        if(!target||target.session!==draftSession)throw Error('请先载入要编辑的记录');
        const current=workspaceRecord(ws,target.record.id);
        if(!current||!sameValue(current,target.record))throw Error('记录已发生变化，请保留输入并重新载入');
        const type=ws.editor.schema.getRecordType(target.record.typeId)!;
        const fields=applyFieldDraft(type.fields,values,target.record.fields);
        const changed=[...new Set([...Object.keys(target.record.fields),...Object.keys(fields)])].filter(id=>Object.hasOwn(target.record.fields,id)!==Object.hasOwn(fields,id)||!sameValue(target.record.fields[id],fields[id]));
        if(changed.length){const groupId=crypto.randomUUID(),plan=await projectService.previewFieldIntent({groupId,edits:changed.map(field=>({kind:'record',id:target.record.id,typeId:target.record.typeId,field,...(Object.hasOwn(fields,field)?{op:'set' as const,value:fields[field]}:{op:'remove' as const})}))});
          await commitUnifiedHistory(ws,{kind:'edit',groupId,operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitFieldIntent(plan),{kind:'record',id:target.record.id,typeId:target.record.typeId,fieldIds:changed});}
        const updated=workspaceRecord(latestWorkspace.current,target.record.id);
        focusDraftCache.current.delete(focusDraftKey(draftSession,target.record.id));
        if(updated)setRecordDraftTarget({session:draftSession,record:structuredClone(updated),values:{...values}});
        clearEditorDraft();setNotice('已更新工作区');
      }catch(error){
        if(error instanceof Error&&error.message==='history preview is stale: revision or baseline changed')
          setNotice('其他标签页已修改工作区，当前输入仍保留。请先复制或妥善保存输入，再重新打开工作区。');
        else setNotice(editFailureMessage(error,`操作未执行：${String(error)}`));
      }})();
      return;
    }
  };
  function startNewRecord(afterLive=false,discardDraft=false){
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    const target=recordDraftTargetRef.current,session=draftSession,viewId=ws?.view.id,recordId=target?.record.id,selectedAtStart=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current);
    if(!target||!recordId)return;
    const stillCurrent=()=>session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&
      latestWorkspace.current?.view.id===viewId&&modeRef.current==='record'&&selectedRecordRef.current===selectedAtStart&&sameValue(canvas,canvasSelectionRef.current)&&recordDraftTargetRef.current?.record.id===recordId;
    if(!afterLive&&livePending){void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent!==transitionIntent.current)return;if(stillCurrent())startNewRecord(true,discardDraft);else setNotice('项目、视图或选中对象已变化，请重新操作。');});return;}
    if(!stillCurrent())return;
    if(!discardDraft&&editorDraftDirtyRef.current){
      const revision=draftClock.current;
      requestDraftAction({kind:'record',session,recordId},true,'target',()=>{if(intent===transitionIntent.current&&stillCurrent()&&draftClock.current===revision)startNewRecord(true,true);else setNotice('项目、视图、对象或输入已变化，请重新操作。');});return;
    }
    resetRecordForm();
  }
  function resetRecordForm(){
    clearLiteratureDrafts();liveRecordGroup.current=undefined;setRecordDraftTarget(undefined);setValues({});clearEditorDraft();
  }
  function editSelected(transfer=false){
    if(!selectedRecord||projectReadOnly)return;
    if(transfer&&(!previewTools||pendingLayerFocus.current||pendingLayerReturn.current))return;
    const record=structuredClone(selectedRecord),loaded=Object.fromEntries(Object.entries(record.fields).map(([k,v])=>[k,fieldText(v)]));
    requestDraftAction({kind:'record',session:draftSession,recordId:recordDraftTarget?.record.id},editorDraftDirty,'reload',()=>{
      if(transfer){
        const current=latestWorkspace.current;
        if(!current||!readingSelectedDisplay||current.view.id!==ws?.view.id||record.id!==selectedRecordRef.current||
           readingSelectedDisplay.entityId!==record.id||!sameValue(workspaceRecord(current,record.id),record)||
           draftSession!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])){
          setNotice('记录已变化，请重新选择。');return;
        }
        setPreviewMode(false,undefined,{node:readingSelectedDisplay});
      }
      setRecordDraftTarget({session:draftSession,record,values:loaded});setTypeId(record.typeId);setValues(loaded);clearEditorDraft();setMode('record');
    });
  };
  function loadSource(id:string,afterLive=false,discardDraft=false){
    if(!discardDraft&&!editingSourceRef.current&&editorDraftDirtyRef.current){
      const session=draftSession,revision=draftClock.current;
      requestDraftAction({kind:'other',session},true,'target',()=>{
        if(session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&revision===draftClock.current)loadSource(id,afterLive,true);
        else setNotice('项目或输入已变化，请重新操作。');
      });return;
    }
    if(!afterLive&&livePending){const session=draftSession;void liveQueue.current.then(()=>{if(session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))loadSource(id,true,discardDraft);});return;}
    sourceFileRead.current++;setSourceFile(undefined);
    if(discardDraft)clearEditorDraft();
    setSourceText('');
    const source=workspaceSource(latestWorkspace.current,id);
    const locator=typeof source?.url==='string'?'url':typeof source?.uri==='string'?'uri':
      typeof source?.archive_id==='string'?'archive_id':'uri';
    setEditingSource(source?{id:source.id,locator}:undefined);
    liveSourceGroup.current=undefined;
    setSourceTitle(invalidSourceValues.current.get(JSON.stringify([draftSession,id,'title']))??(typeof source?.title==='string'?source.title:''));
    setSourceUri(invalidSourceValues.current.get(JSON.stringify([draftSession,id,locator]))??(typeof source?.[locator]==='string'?source[locator]:''));
  }
  async function selectSourceText(file:File){
    if(projectReadOnly||editingSource)return;
    if(sourceText){setNotice('请先清空正文，再选择文件。');return;}
    const sequence=++sourceFileRead.current,session=draftSession,revision=draftClock.current;
    setSourceFile({name:file.name,loading:true});
    const ownsRead=()=>sequence===sourceFileRead.current&&revision===draftClock.current&&modeRef.current==='source'&&!editingSourceRef.current&&
      session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
    try{
      if(!/\.(txt|md)$/i.test(file.name))throw Error('请选择 .txt 或 .md 文件。');
      const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if(!ownsRead())return;
      if(text.includes('\0'))throw Error('文件包含无法作为正文读取的字符。');
      if(!text.trim())throw Error('文件正文为空。');
      setSourceFile({name:file.name,loading:false});setSourceText(text);
      if(!sourceTitle.trim())setSourceTitle(file.name.replace(/\.(txt|md)$/i,'')||file.name);
      markEditorDraft();
    }catch(error){
      if(ownsRead())setNotice(error instanceof TypeError?'文件不是有效的 UTF-8 文本。':error instanceof Error?error.message:String(error));
    }finally{
      if(sequence===sourceFileRead.current)setSourceFile(state=>state?.loading?undefined:state);
    }
  }
  const saveSource=async()=>{
    const current=latestWorkspace.current,session=draftSession;if(!current||projectReadOnly||editingSource)return;
    const revision=draftClock.current;
    const ownsDraft=()=>modeRef.current==='source'&&!editingSourceRef.current&&draftClock.current===revision&&
      session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
    try{
      if(sourceFile?.loading)throw Error('正在读取正文，请稍后再保存。');
      if(sourceImport.current?.value.trim())throw Error('请先导入或清空来源 JSONL。');
      if(!sourceTitle.trim())throw Error('请填写来源标题。');
      if(sourceText&&!sourceText.trim())throw Error('正文为空，请填写正文或清空正文后创建来源。');
      if(sourceText.includes('\0'))throw Error('正文包含无法保存的字符。');
      const stillCurrent=()=>ownsDraft()&&current===latestWorkspace.current;
      if(sourceText){
        const id=`source:${crypto.randomUUID()}`;
        if(workspaceSource(current,id))throw Error('来源身份冲突，请重试。');
        await commitUnifiedHistory(current,{kind:'edit',operations:[
          {type:'source.upsert',value:{id,title:sourceTitle.trim(),uri:sourceUri.trim(),reviewStatus:'unverified'}},
          {type:'source.version.upsert',value:{sourceId:id,versionId:`version:${crypto.randomUUID()}`,label:'初版',pages:[{pageId:`page:${crypto.randomUUID()}`,label:'正文',text:sourceText}]}},
        ]},stillCurrent,undefined,undefined,undefined,undefined,undefined,{kind:'source',id,typeId:'',fieldIds:['title','uri'],wasNew:true});
        if(ownsDraft()){loadSource('',false,true);setRecentSource({session,id});setNotice('已创建来源和正文');}
      }else{
        const plan=await projectService.prepareSourceCreation(sourceTitle,sourceUri);
        if(!stillCurrent())throw Error('项目或输入已变化，请重新操作');
        await commitUnifiedHistory(current,{kind:'edit',operations:[]},stillCurrent,undefined,undefined,undefined,undefined,
          plan.commit,{kind:'source',id:plan.id,typeId:'',fieldIds:['title','uri'],wasNew:true});
        if(ownsDraft()){loadSource('',false,true);setNotice('已更新工作区');}
      }
    }catch(error){setNotice(editFailureMessage(error,`操作未执行：${String(error)}`));}
  };
  function createSourceOnEnter(event:ReactKeyboardEvent<HTMLInputElement>,field:'title'|'url'|'uri'|'archive_id'){
    if(projectReadOnly||!isSubmitEnter(event,composingInput.current))return;
    if(editingSource){
      const input=invalidSourceValues.current.receipt(JSON.stringify([draftSession,editingSource.id,field]));if(!input)return;
      event.preventDefault();event.stopPropagation();
      if(liveInputs.current.canRetryScheduled(input))queueSourceField(field,event.currentTarget.value,input);
      return;
    }
    event.preventDefault();event.stopPropagation();createSourceButton.current?.click();
  }
  async function updateUndo(direction:'undo'|'redo'){
    if(historyOutcome||layerWorkspaceMode==='preview')return;
    const session=draftSession;await liveQueue.current;
    const current=latestWorkspace.current;
    if(!current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||projectReadOnly||writingWorkspace.current)return;
    if(editorDraftDirty||positionHistoryDraft||layerHistoryDraft||edgeHistoryDraft||nodeHistoryDraft||contextHistoryDraft){setNotice('请先保存或放弃编辑草稿');return;}
    try{
      await commitUnifiedHistory(current,{kind:direction});
      const updated=latestWorkspace.current;
      if(updated&&updated.view.id!==current.view.id)enterEditorView(updated);
    }catch(error){
      setNotice(`无法${direction==='undo'?'撤销':'重做'}：${error instanceof Error?error.message:String(error)}`);
    }
  }
  function importSources(){
    const input=sourceImport.current,current=latestWorkspace.current,session=draftSession;if(!input||!current||projectReadOnly)return;
    const jsonl=input.value;if(!editingSource&&(sourceTitle||sourceUri||sourceText)){setNotice('请先创建或取消当前来源草稿。');return;}if(writingWorkspace.current){setNotice('请等待当前工作区操作完成');return;}
    void (async()=>{try{
      const plan=await projectService.previewSourceAuthoring({kind:'source-import',value:{jsonl}});
      if(input.value!==jsonl||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||current!==latestWorkspace.current)throw Error('项目或输入已变化，请重新操作');
      await commitUnifiedHistory(current,{kind:'edit',operations:[]},()=>input.value===jsonl,undefined,undefined,undefined,undefined,()=>projectService.commitSourceAuthoring(plan));
      if(input.value===jsonl)input.value='';clearEditorDraft();setNotice('已更新工作区');
    }catch(error){setNotice(editFailureMessage(error,`操作未执行：${String(error)}`));}})();
  }

  function chooseImport(_newWorkspace:boolean){
    if(projectService.isDirty()){setPendingNavigation('import');return;}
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
      const {client,snapshot}=await ProjectClient.importWorkspace(new Uint8Array(await file.arrayBuffer()),file.name);
      if(importChoiceRevision.current!==revisionClock.current||importChoiceDraft.current!==draftClock.current)throw Error('选择文件期间工作区发生变化，请重新导入');
      await adoptRemoteProject(client,snapshot,snapshot.name);
    }catch(error){
      setNotice(`导入未完成：${String(error)}`);
    }finally{
      writingWorkspace.current=false;setProjectPreparing(false);
    }
  }
  async function refreshProjectFromService(){
    const current=latestWorkspace.current,key=cacheKeyRef.current,session=projectWriteContext.current.sessionId,draftRevision=draftClock.current;
    if(!current||!session||writingWorkspace.current||historyOutcome)return;
    const mayAdopt=()=>latestWorkspace.current===current&&cacheKeyRef.current===key&&projectWriteContext.current.sessionId===session&&
      draftClock.current===draftRevision&&!liveInputs.current.hasUnprocessed(JSON.stringify([key,session]))&&!projectService.view().pendingDraft;
    try{
      await liveInputs.current.idle();
      if(!mayAdopt())throw Error('请先应用或处理当前输入；草稿仍然保留。');
      const refreshed=await projectService.refreshCurrent(mayAdopt);
      if(!mayAdopt())throw Error('项目或输入已变化，草稿仍然保留。');
      setWs(refreshed.workspace);
      setHistoryState({key:refreshed.state.key,canUndo:refreshed.state.canUndo,canRedo:refreshed.state.canRedo});
      setExternalRevision(false);setServiceUnavailable(false);
      setNotice('已读取当前会话的最新修改。');
    }catch(error){setNotice(error instanceof Error?error.message:String(error));}
  }
  async function openProjectFromStart(file:File,handle?:ProjectPickerHandle){
    const bytes=new Uint8Array(await file.arrayBuffer()),{client,snapshot}=await ProjectClient.open(bytes,file.name);
    await adoptRemoteProject(client,snapshot,snapshot.name,'open-file');
    await projectService.bindRemoteFile(client.sessionId,handle,bytes,file.name);
    setNotice('已打开项目','confirmation');
  }
  async function newProjectFromStart(){const {client,snapshot}=await ProjectClient.create('未命名项目');await adoptRemoteProject(client,snapshot,'未命名项目');}
  async function importWorkspaceFromStart(file:File){const {client,snapshot}=await ProjectClient.importWorkspace(new Uint8Array(await file.arrayBuffer()),file.name);await adoptRemoteProject(client,snapshot,snapshot.name);}
  async function returnToWorkspaceStart(){
    if(writingWorkspace.current)return;
    setProjectPreparing(true);
    try{
      if(ws&&!projectReadOnly)await saveScopedWorkspace(ws);
      saveWorkCamera();
      allowNavigation.current=true;window.location.assign(window.location.pathname);
    }catch(error){setProjectPreparing(false);setNotice(`无法确认项目状态。${String(error)}`);}
  }
  function requestNavigation(action:ProjectDestination,afterLive=false){
    if(projectNameDraft!==undefined||projectNameBusy){setNotice('请先保存或取消项目名称修改');return;}
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    if(!afterLive&&livePending){const session=draftSession,viewId=ws?.view.id,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current),sourceMode=modeRef.current;void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current)&&modeRef.current===sourceMode)requestNavigationRef.current?.(action,true);});return;}
    if(relationChoiceBusyRef.current)return;
    invalidateRelationChoice();setCanvasLinkMode(false);setCanvasLinkStart(undefined);
    if(editors.dirty||projectService.isDirty()||editorDraftDirtyRef.current||liveInputs.current.pending(draftSession).length>0||positionHistoryDraft||contextHistoryDraft||contextDraftDirtyRef.current||hasBatchPositionDraft||fusionDraftDirty){setPendingNavigation(action);return;}
    continueNavigation(action);
  }
  requestNavigationRef.current=requestNavigation;
  function continueNavigation(action:NonNullable<typeof pendingNavigation>){
    setPendingNavigation(undefined);
    if(action==='home')void returnToWorkspaceStart();
    else if(action==='new'){
      setProjectPreparing(true);
      void newProjectFromStart().catch(error=>setNotice(`无法新建项目：${String(error)}`)).finally(()=>setProjectPreparing(false));
    }
    else if(action==='import')pickImportedWorkspace();
  }
  function discardEditorDraft(){
    focusDraftCache.current.clear();
    if(!historyOutcome){outcomeContext.current=undefined;resumedContext.current=undefined;}
    setValues({});setRecordDraftTarget(undefined);setRelationValues({});setRelRoles({});setEditingRelation(undefined);loadSource('',false,true);
    chooseSchemaTarget('');
    clearEditorDraft();clearLiteratureDrafts();
  }
  function readInView(id:string,displayId?:string){
    const destination=readerViews.find(view=>view.id===id);
    if(!ws||!destination)return;
    const next=selectWorkspaceView(ws,id);
    if(next===ws)return;
    const location=displayId?destination.locations.find(item=>item.node.id===displayId):destination.locations[0];
    if(displayId&&!location)return;
    const node=location?.node;
    openReadingLocation(next,node?.layerId??destination.firstLayerId,node,
      node?(displayId?'layer':'focus'):destination.stack?'pyramid':'space');
  }
  function readSearchTarget(target:ReadingSearchTarget){
    if(!ws||!previewReading||!snapshot?.records.has(target.recordId)||target.viewId===ws.view.id||
      !readerViews.some(view=>view.id===target.viewId))return;
    const next=selectWorkspaceView(ws,target.viewId);
    if(next.view.id!==target.viewId)return;
    const config=readAuthoredDisplay(next.view);
    const node=config?.nodeDisplays.find(n=>n.id===target.displayId&&n.entityId===target.recordId);
    if(node&&config?.layers.some(layer=>layer.id===node.layerId))openReadingLocation(next,node.layerId,node,'layer',true);
  }
  function readLayer(layerId:string){
    if(!ws||!authoredConfig||!previewReading)return;
    if(previewReading.scope==='layer'&&previewReadingPlan?.layerId===layerId)return;
    const members=authoredConfig.nodeDisplays.filter(node=>node.layerId===layerId);
    if(!members.length)return;
    // Carry the reader's subject only when there is a single, unambiguous
    // occurrence. Opening a chapter is not permission to choose its first record.
    const matches=members.filter(node=>node.entityId===readingSelectedDisplay?.entityId);
    const node=readingSelectedDisplay?.layerId===layerId?readingSelectedDisplay:matches.length===1?matches[0]:undefined;
    openReadingLocation(ws,layerId,node,'layer');
  }
  function openReadingLocation(next:Workspace,layerId:string,node:AuthoredViewNodeDisplay|undefined,reading:ReadingScope,fromSearch=false){
    const spatial=spatialControls.current;
    if(!previewReading||!ws||!viewScopeId||!spatial||!spatialReady||spatialProjectionPending||
       !canTravelLayer('reading-selection')||pendingLayerFocus.current||pendingLayerReturn.current)return;
    const id=next.view.id,scope=workspaceViewScope(workspaceCacheKey,projectSessionId,next);
    const renderId=node&&nodeDisplayRenderId(id,node.id);
    const selection=node&&renderId?[{recordId:node.entityId,nodeDisplayId:node.id,renderId}]:[];
    const frame=visitFrame(viewScopeId,{mode:'3d',state:spatial.snapshot().camera},fromSearch);
    rememberVisit({...frame,kind:'lookup'});
    // Commit the view, selection and reading projection together. The new scope
    // must never see a display identifier borrowed from the previous view.
    pendingAuthoringLayerFocus.current=undefined;
    canvasSelectionScope.current=scope;
    canvasSelectionRef.current=selection;setCanvasSelection(selection);
    setSelected(node?.entityId??'');setSelectedNodeRenderId(renderId);
    setAuthoringLayerId(layerId);
    setEditingReveal(undefined);setRouteReveal(undefined);setFocusContextRenderIds(undefined);
    // A result can move between views. Continue the same search in the
    // destination, while the return frame owns the previous dock and query.
    if(!fromSearch){setSearch('');setDockTab('layers');}
    setSearchPicked([]);setExpandedSummary(undefined);
    clearRelationSelection();setDeletePrompt(undefined);
    setPick(undefined);
    inspection.reset();
    setPreviewReading({...previewReading,viewScope:scope,layerId,scope:reading});
    if(fromSearch)showReadingDock('details',true);
    if(next!==ws)setWorkspace(next);
  }
  function changeWorkspaceView(id:string,discardDraft=false,afterLive=false){
    const restoring=restoringContext.current;
    if(restoring){
      if(restoring.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&contextRestoreTarget.current===restoring.target){
        setQueuedRestoreChoice({session:restoring.session,target:restoring.target,kind:'view',id,ready:false});
      }else setNotice('项目或专题已变化，请重新选择视图。');
      return;
    }
    if(queuedRestoreChoice)setQueuedRestoreChoice(undefined);
    const intent=afterLive?transitionIntent.current:++transitionIntent.current;
    if(!afterLive&&livePendingRef.current){const session=draftSession,viewId=ws?.view.id,selection=selectedRecordRef.current,canvas=structuredClone(canvasSelectionRef.current);void liveQueue.current.then(async()=>{await new Promise(resolve=>setTimeout(resolve,0));if(intent===transitionIntent.current&&session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===viewId&&selectedRecordRef.current===selection&&sameValue(canvas,canvasSelectionRef.current))changeWorkspaceViewRef.current?.(id,discardDraft,true);});return;}
    const current=latestWorkspace.current;
    if(!current||writingWorkspace.current||relationChoiceBusyRef.current)return;
    const next=selectWorkspaceView(current,id);
    if(next===current)return;
    const onlyTrackedPin=modeRef.current==='context'&&!contextContentDirtyRef.current&&liveInputs.current.pending(draftSession).some(item=>item.target.kind==='context-pin'&&item.target.path[1]===(contextDraftTarget??contextId));
    if(!discardDraft&&(editorDraftDirtyRef.current||positionHistoryDraft&&!hasActiveCoordinateInput()||!onlyTrackedPin&&(contextHistoryDraft||contextDraftDirtyRef.current))){
      const owner:EditorDraftOwner=mode==='position'?positionOwner:mode==='context'?{kind:'context',session:draftSession,contextId:contextDraftTarget??contextId}:mode==='record'?{kind:'record',session:draftSession,recordId:recordDraftTarget?.record.id}:{kind:'other',session:draftSession};
      const session=draftSession,viewId=current.view.id,selection=selectedRecordRef.current,target=recordDraftTargetRef.current?.record.id,sourceMode=modeRef.current,draftRevision=draftClock.current;
      requestDraftAction(owner,true,'view',()=>{if(intent!==transitionIntent.current||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||selectedRecordRef.current!==selection||recordDraftTargetRef.current?.record.id!==target||modeRef.current!==sourceMode||draftClock.current!==draftRevision){setNotice('项目、视图或输入已变化，请重新操作。');return;}changeWorkspaceViewRef.current?.(id,true,true);});return;
    }
    if(discardDraft){discardEditorDraft();setPositionHistoryDraft(false);setMode('explore');}
    if(previewReading){readInView(id);return;}
    enterEditorView(next);
  }
  function enterEditorView(next:Workspace){
    invalidateRelationChoice();
    canvasSelectionRef.current=[];setCanvasSelection([]);setSelected('');setSelectedNodeRenderId(undefined);
    setSearchPicked([]);setActiveBatch(undefined);setBatchFieldKeys([]);searchBatchGroup.current=undefined;
    setDeletePrompt(undefined);
    if(mode==='position')setMode('explore');
    setContextId('');setContextView(undefined);setUnitScope(undefined);setUnitTrail([]);
    setEntryAnchor('');clearRelationSelection();setZoom(.62);
    setWorkspace(next);
  }
  async function applyViewOperation(operation:ViewCollectionOperation){
    if(!ws||ws!==latestWorkspace.current||mode!=='explore'||layerWorkspaceMode!=='edit')
      throw Error('当前视图已更改，请重新选择。');
    const session=draftSession;
    await commitUnifiedHistory(ws,{kind:'edit',operations:[operation]},
      ()=>session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current===ws);
    const next=latestWorkspace.current;
    if(!next||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))return;
    if(operation.type==='view.create'||operation.type==='view.copy')enterEditorView(selectWorkspaceView(next,operation.viewId));
    else if(operation.type==='view.delete')enterEditorView(next);
    setNotice(({'view.create':'已新建视图','view.copy':'已复制视图','view.rename':'已重命名视图','view.delete':'已删除视图'})[operation.type],'confirmation');
  }
  changeWorkspaceViewRef.current=changeWorkspaceView;
  function chooseContext(id:string){
    const restoring=restoringContext.current;
    if(restoring){
      if(restoring.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&contextRestoreTarget.current===restoring.target)
        setQueuedRestoreChoice({session:restoring.session,target:restoring.target,kind:'context',id,ready:false});
      else setNotice('项目或专题已变化，请重新选择专题。');
      return;
    }
    if(queuedRestoreChoice)setQueuedRestoreChoice(undefined);
    setContextId(id);if(id!==contextId){setUnitScope(undefined);setUnitTrail([]);setEntryAnchor('');setContextEntry(undefined);}
  }
  useEffect(()=>{
    if(!queuedRestoreChoice?.ready||restoreWriting)return;
    const queued=queuedRestoreChoice;
    setQueuedRestoreChoice(undefined);
    if(queued.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||queued.target!==contextRestoreTarget.current){
      setNotice(`项目或专题已变化，请重新选择${queued.kind==='view'?'视图':queued.kind==='context'?'专题':'工作模式'}。`);return;
    }
    if(queued.kind==='view')changeWorkspaceView(queued.id);
    else if(queued.kind==='mode')changeMode(queued.id as Mode);
    else requestDraftAction({kind:'context',session:draftSession,contextId:contextDraftTarget??contextId},contextHistoryDraft||contextDraftDirtyRef.current,'target',()=>chooseContext(queued.id));
  },[queuedRestoreChoice,restoreWriting]);
  function authoringLayerSelector(){
    if(!authoredConfig)return null;
    return <label className="field">目标图层<select aria-label="新内容所属图层" value={authoringLayer?.id??''} onChange={event=>{
      selectAuthoringLayer(event.target.value,{additive:false});setRelationDisplayChoices({});
    }}>
      {!authoredConfig.layers.length&&<option value="">请先创建图层</option>}
      {authoredConfig.layers.map(layer=><option key={layer.id} value={layer.id}>{layer.name}{layer.visible?'':'（已隐藏）'}</option>)}
    </select></label>;
  }
  function openLayerEditor(intent:LayerEditorIntent&{layerId?:string}={}){
    const {layerId,recordId}=intent;
    changeMode('explore',false,()=>{
      if(recordId){
        const current=latestWorkspace.current,view=current&&inspectAuthoredDisplay(current.view);
        if(!current||current.view.id!==ws?.view.id||view?.status!=='authored'||!workspaceHas(current,'records',recordId)||
          view.config.nodeDisplays.some(node=>node.entityId===recordId)){
          setNotice('记录或视图已变化，请重新搜索。');return;
        }
      }
      if(layerId)selectAuthoringLayer(layerId,{additive:false});
      setLayerEditor(intent);
    });
  }
  function createRecordOnLayer(id:string){
    if(modeRef.current!=='explore'||!viewScopeId||projectWriteContext.current.readOnly)return;
    const scope=viewScopeId,viewId=ws?.view.id,session=draftSession;
    changeMode('record',false,()=>{
      const current=latestWorkspace.current,inspection=current&&inspectAuthoredDisplay(current.view);
      const targetLayer=inspection?.status==='authored'?inspection.config.layers.find(layer=>layer.id===id):undefined;
      if(current?.view.id!==viewId||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||
        inspection?.status!=='authored'||!targetLayer||(!targetLayer.visible&&targetLayer.id!==revealedEditingLayer)){
        setMode('explore');setNotice('目标图层已变化，请选择可见图层后重试。');return;
      }
      setRecordCreationLayer({scope,id});setFocusContextRenderIds(undefined);setAuthoringLayerId(id);
      setEditingReveal(targetLayer.visible?undefined:{viewScope:viewScopeId,layerId:id});setRouteReveal(undefined);
      canvasSelectionRef.current=[];setCanvasSelection([]);setSearchPicked([]);
      setSelected('');setSelectedNodeRenderId(undefined);setRecordDraftTarget(undefined);setValues({});clearEditorDraft();
    });
  }
  const nodeLabels=useMemo(()=>displayLabels(authoredConfig?.nodeDisplays??[],
    id=>referenceRecordNames.get(id)??'未命名节点'),[authoredConfig,referenceRecordNames]);
  const layerContents=useMemo(()=>new Map<string,AuthoringLayerContent>((authoredConfig?.layers??[]).map(layer=>[layer.id,{
    nodes:(authoredConfig?.nodeDisplays??[]).filter(item=>item.layerId===layer.id).map(item=>({
      id:item.id,label:nodeLabels.get(item.id)!,
    })),
    relations:disambiguateOptions((authoredConfig?.relationDisplays??[]).filter(item=>item.layerId===layer.id).map(item=>{
      const rel=snapshot?.relations.get(item.relationId);
      const name=rel&&previewReading&&referenceText(rel.fields[ws?.presentation.fieldRoles.label??'name']);
      return {id:item.id,label:name||relationName(item.relationId),
        context:item.branches.map(b=>referenceRecordNames.get(b.participantId)).filter(Boolean).join('、')};
    })),
  }])),[authoredConfig,nodeLabels,snapshot,!!previewReading,ws?.presentation,relationTypes,referenceRecordNames]);
  const layerRelationSummary=useMemo(()=>{
    if(!authoringLayer||!sceneGraph)return;
    // Branches of the same display (including multiple semantics) count together.
    const complete=new Set<string>(),partial=new Set<string>();
    for(const edge of sceneGraph.edges)if(edge.layerId===authoringLayer.id){
      (edge.partial?partial:complete).add(edge.displayId);
    }
    if(partial.size)return `完整 ${complete.size} · 仅部分角色 ${partial.size}`;
  },[authoringLayer,sceneGraph]);
  const layerSelectionCounts=useMemo(()=>selectedLayers(authoredConfig,canvasSelection),[authoredConfig,canvasSelection]);
  const selectionSize=useMemo(()=>new Set(canvasSelection.map(item=>item.recordId)).size,[canvasSelection]);
  const similarDisplays=useMemo(()=>{
    if(!ws||!snapshot||!authoredConfig||canvasSelection.length!==1)return [];
    const current=authoredConfig.nodeDisplays.find(node=>node.id===canvasSelection[0]?.nodeDisplayId&&node.entityId===canvasSelection[0]?.recordId);
    if(!current)return [];
    const name=getName(snapshot.records.get(current.entityId),ws.presentation).trim().toLocaleLowerCase();if(!name)return [];
    let separated:string[][];try{separated=readRecordSeparation((readExchange(ws.exchangeState) as Record<string,unknown>|undefined)?.mailuoRecordSeparation,new Set(snapshot.records.keys()))??[];}catch{return [];}
    return authoredConfig.nodeDisplays.filter(node=>{if(node.layerId!==current.layerId||node.entityId===current.entityId)return false;
      if(separated.some(pair=>pair.includes(current.entityId)&&pair.includes(node.entityId)))return false;
      const other=getName(snapshot.records.get(node.entityId),ws.presentation);return similarRecordNames(name,other);});
  },[ws,snapshot,authoredConfig,canvasSelection]);
  const similarGroups=useMemo(()=>{
    const groups=new Map<string,typeof similarDisplays>();
    for(const node of similarDisplays){
      const displays=groups.get(node.entityId);
      if(displays)displays.push(node);
      else groups.set(node.entityId,[node]);
    }
    return Array.from(groups,([id,displays])=>({id,displays}));
  },[similarDisplays]);
  const canPanelUndo=!historyOutcome&&!!ws&&historyState?.key===workspaceCacheKey&&historyState.canUndo;
  const canPanelRedo=!historyOutcome&&!!ws&&historyState?.key===workspaceCacheKey&&historyState.canRedo;
  const historyDraftBlocked=editorDraftDirty||positionHistoryDraft||layerHistoryDraft||edgeHistoryDraft||nodeHistoryDraft||contextHistoryDraft;
  // Only offer history once the rendered workspace has adopted the complete
  // queue. A failed or composing input must not undo a different property.
  const styleHistoryReady=!livePending&&!serviceHost.current.pendingDraft&&!historyOutcome;
  async function applyStyleHistory(direction:'undo'|'redo'){
    if(!ws||!styleHistoryReady)throw Error('请先处理当前输入。');
    const choice=projectService.choice();
    const stillReady=()=>latestWorkspace.current===ws&&!livePendingRef.current&&
      !liveInputs.current.pending(draftSession).length&&projectService.choiceCurrent(choice,true);
    await commitUnifiedHistory(ws,{kind:direction},stillReady);
  }
  const canReturn=showLayerReturn&&canTravelLayer(previewReading?'reading-selection':undefined);
  const previewTools=singleReader&&!!authoredConfig&&!!readingSelectedDisplay&&layerWorkspaceMode==='preview'&&canTravelLayer();
  const canExitTemporary=layerWorkspaceMode==='edit'&&!restoreWriting&&!savingRelation&&canTravelLayer('relation');
  const writerToolsDisabled=restoreWriting||!!canvasCreateDraft||!ws||projectReadOnly||projectPreparing||
    layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!fusionSelection||!!reveal||!!historyOutcome||canvasLinkMode;
  const layerToolsDisabled=writerToolsDisabled||layerWorkspaceMode==='preview';
  const recordLayerId=recordCreationLayer?.scope===viewScopeId?recordCreationLayer?.id:undefined;
  const explicitRecordLayer=recordLayerId?authoredConfig?.layers.find(layer=>layer.id===recordLayerId):undefined;
  const canRefreshSession=!editors.windows.length&&!historyDraftBlocked&&!recoveredLiveDraft&&!hasBatchPositionDraft&&!fusionDraftDirty&&
    !canvasCreateDraft&&!stylePanelOpen&&!nodeStyleOpen&&!copyPanelOpen&&!projectPreparing;
  useSessionRevision(projectService,{
    // Only the original request can resolve a lost reply.
    session:startPage||historyOutcome?undefined:projectSessionId,
    busy:()=>layerActivity.pending()||writingWorkspace.current||!!livePendingRef.current,
    canRefresh:canRefreshSession,refresh:refreshProjectFromService,
    onChange:setExternalRevision,onUnavailable:setServiceUnavailable,
  });
  contextRestoreDraftGuard.current=editorDraftDirty||positionHistoryDraft||layerHistoryDraft||edgeHistoryDraft||nodeHistoryDraft||contextHistoryDraft||
    hasBatchPositionDraft||!!canvasCreateDraft||projectPreparing;
  const hasContextRestoreDraft=(session:string)=>{
    if(layerActivity.pending()||contextRestoreDraftGuard.current||livePendingRef.current>0)return true;
    return [invalidRecordValues.current,invalidRelationValues.current,invalidSourceValues.current,invalidPositionValues.current,invalidLayerNames.current].some(map=>
      [...map.keys()].some(key=>{try{return JSON.parse(key)[0]===session;}catch{return true;}}));
  };
  const historyPending=!!ws&&!projectReadOnly&&historyState?.key!==workspaceCacheKey;
  const citationActions:CitationActions|undefined=projectReadOnly||layerWorkspaceMode==='preview'?undefined:{
    saving:savingCitation||projectPreparing||historyPending,
    onReverify:(id,expectedLocator,locator)=>commitCitation({type:'citation.reverify',id,expectedLocator,
      expectedVersionId:expectedLocator.versionId,locator}),
    onSetCitation:value=>commitCitation({type:'citation.set',value}),
  };
  function visibleTypeName(typeId:string){
    const type=types.find(item=>item.id===typeId),label=type?.label?.trim()||'未命名类型';
    const same=types.filter(item=>(item.label?.trim()||'未命名类型')===label);
    return same.length>1?`${label}（同名类型第 ${same.findIndex(item=>item.id===typeId)+1} 项）`:label;
  }
  function visibleFieldName(typeId:string,field:FieldDefinition){
    const label=field.label?.trim()||'未命名字段',fields=types.find(item=>item.id===typeId)?.fields??[];
    const same=fields.filter(item=>(item.label?.trim()||'未命名字段')===label);
    return same.length>1?`${label}（同名字段第 ${same.findIndex(item=>item.id===field.id)+1} 项）`:label;
  }
  const finderActive=hierarchyOpen&&dockTab==='search'&&mode==='explore'&&!layerEditorOpen&&!empty;
  const filterRelations=finderActive&&relationsOnly;
  useEffect(()=>{if(!finderActive)setRelationsOnly(false);},[finderActive]);
  const relationResults=finderActive&&!spatialProjectionPending&&(filterRelations||search.trim())?
    matchingRelations(visibleRelationChoices(),search):[];
  const {searchMatches,searchFieldHits,searchDisplayHits}=useMemo(()=>searchRecords(snapshot?.records.values()??[],types,search,
    referenceRecordNames,referenceSourceNames,searchTitles),[search,snapshot,types,referenceRecordNames,referenceSourceNames,searchTitles]);
  const {displayMatches,otherMatches,undisplayedMatches}=useMemo(()=>
    groupSearchResults(searchMatches,searchIndex,otherTargets,searchDisplayHits),[searchIndex,searchMatches,otherTargets,searchDisplayHits]);
  function searchMatchDetail(record:RecordEntity,name:string){
    if(searchDisplayHits.has(record.id)||name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))return;
    return searchFieldHits.get(record.id)?.map(hit=>visibleFieldName(hit.typeId,hit.field)).join('、')??'主题笔记';
  }
  const batchOptions:SearchBatchOption[]=[];
  const pickedIds=new Set(canvasSelection.filter(item=>item.renderId&&searchPicked.includes(item.renderId)).map(item=>item.recordId));
  for(const id of pickedIds)for(const hit of searchFieldHits.get(id)??[]){
    const key=JSON.stringify([hit.typeId,hit.field.id]),existing=batchOptions.find(option=>option.key===key);
    if(existing)existing.recordIds.push(id);else batchOptions.push({key,typeId:hit.typeId,field:hit.field,recordIds:[id]});
  }
  const selectedBatchOptions=activeBatch?.options??batchOptions.filter(option=>batchFieldKeys.includes(option.key));
  const shownBatchOptions=activeBatch?[...batchOptions,...activeBatch.options.filter(option=>!batchOptions.some(item=>item.key===option.key))]:batchOptions;
  const batchCompatible=selectedBatchOptions.length>0&&selectedBatchOptions.every(option=>option.field.dataType===selectedBatchOptions[0]!.field.dataType);
  const batchValues=selectedBatchOptions.flatMap(option=>option.recordIds.map(id=>snapshot?.records.get(id)?.fields[option.field.id]));
  const batchMixed=batchValues.length>1&&batchValues.some(value=>!sameValue(value,batchValues[0]));
  const invalidBatchValue=ws&&selectedBatchOptions.length?invalidSearchBatchValues.current.get(batchDraftKey(draftSession,ws.view.id,selectedBatchOptions)):undefined;
  const listBatch=batchCompatible&&selectedBatchOptions[0]?.field.dataType==='source-reference-list';
  const invalidListBatch=listBatch&&batchValues.some(value=>value!=null&&(!Array.isArray(value)||value.some(id=>typeof id!=='string'||!id.trim())));
  const listSources=new Map<string,Set<string>>();
  if(listBatch&&!invalidListBatch)for(const option of selectedBatchOptions)for(const id of option.recordIds){
    const record=snapshot?.records.get(id),value=record?.fields[option.field.id];
    if(Array.isArray(value))for(const sourceId of value){const affected=listSources.get(sourceId)??new Set<string>();const name=referenceRecordNames.get(id)??'未命名对象';affected.add(selectedBatchOptions.length>1?`${name}（${visibleTypeName(option.typeId)} · ${visibleFieldName(option.typeId,option.field)}）`:name);listSources.set(sourceId,affected);}
  }
  const missingListSources=[...listSources.keys()].filter(id=>!referenceSourceNames.has(id));
  const listSourceLabel=(id:string)=>referenceSourceNames.get(id)??(missingListSources.length>1?`找不到原来源（第 ${missingListSources.indexOf(id)+1} 项）`:'找不到原来源');
  const searchNodes=currentSpatialProjection?.nodes??projection?.nodes;
  const searchMatchRenderIds=useMemo(()=>{
    const renderIds=new Set<string>();
    if(!searchMatches.length)return renderIds;
    const matchedRecordIds=new Set(searchMatches.map(record=>record.id));
    for(const node of searchNodes??[])if(node.kind==='record'&&node.entityId&&matchedRecordIds.has(node.entityId))renderIds.add(node.renderId);
    return renderIds;
  },[searchMatches,searchNodes]);
  function queueSearchResult(recordId:string,requireUnique=false){
    if(!ws)return;
    const intent=++transitionIntent.current;
    setPendingSearchEnter({query:search,session:draftSession,viewId:ws.view.id,recordId,intent,requireUnique,
      ...(authoredConfig?{displayIds:authoredConfig.nodeDisplays.filter(node=>node.entityId===recordId).map(node=>node.id)}:{})});
  }
  useEffect(()=>{
    if(!pendingSearchEnter)return;
    const record=searchMatches.find(item=>item.id===pendingSearchEnter.recordId);
    const currentDisplays=authoredConfig?.nodeDisplays.filter(node=>node.entityId===pendingSearchEnter.recordId).map(node=>node.id);
    if(pendingSearchEnter.intent!==transitionIntent.current||pendingSearchEnter.session!==draftSession||pendingSearchEnter.viewId!==ws?.view.id||pendingSearchEnter.query!==search||!record||
      !sameValue(pendingSearchEnter.displayIds,currentDisplays)||pendingSearchEnter.requireUnique&&searchMatches.length!==1){setPendingSearchEnter(undefined);return;}
    const status=searchVisibility(record);
    if(livePending||status.label==='画布状态尚未就绪')return;
    setPendingSearchEnter(undefined);if(status.locatable!==false)chooseSearchResult(record);
  },[pendingSearchEnter,draftSession,search,snapshot,authoredConfig,ws?.view.id,authoredCanvas.scene,projection,searchAdapters,livePending]);
  function captureFusionSelection(items:CanvasSelectionItem[],session:string,viewId:string){
    const current=latestWorkspace.current, inspected=current&&inspectAuthoredDisplay(current.view);
    if(!current||current.view.id!==viewId||inspected?.status!=='authored'||items.length!==2)return false;
    const nodes=items.map(item=>inspected.config.nodeDisplays.find(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId));
    const data=editorData(current),graph=data.snapshot;
    const records=items.map(item=>graph.records.get(item.recordId));
    if(new Set(items.map(item=>item.recordId)).size!==2||nodes.some(node=>!node)||records.some(record=>!record)||nodes[0]!.layerId!==nodes[1]!.layerId)return false;
    const liveTypes=data.definitions.recordTypes;
    const refs=buildFieldReferenceOptions(current,data,inspected.config),recordNames=new Map(refs['record-reference'].map(option=>[option.id,option.label])),sourceNames=new Map(refs['source-reference'].map(option=>[option.id,option.label]));
    const prepared=buildAuthoredCanvasNodeStyles(current.view,graph,data.definitions,{recordName:id=>recordNames.get(id)??'未命名对象',sourceName:id=>sourceNames.get(id)??'找不到来源'});
    const appearances=new Map(items.map(item=>{const style=item.renderId&&prepared?.styles.get(item.renderId);return [item.nodeDisplayId!,style?{shape:style.shape,fill:style.fill,stroke:style.stroke}:{}];}));
    let separated=false;try{separated=(readRecordSeparation((readExchange(current.exchangeState) as Record<string,unknown>|undefined)?.mailuoRecordSeparation,new Set(graph.records.keys()))??[]).some(pair=>pair.includes(items[0]!.recordId)&&pair.includes(items[1]!.recordId));}catch{setNotice('项目中的对象区分决定无法读取。');return false;}
    // The two candidates get distinct markers and their own layer and type in the comparison.
    // Keep the longer, disambiguated reference labels for all other participants.
    for(const record of records)if(record)recordNames.set(record.id,getName(record,current.presentation));
    const labelField=current.presentation.fieldRoles.label;
    setFusionSelection({
      session,viewId,revision:revisionClock.current,items:structuredClone(items),view:structuredClone(current.view),
      nodes:structuredClone(nodes) as [AuthoredViewNodeDisplay,AuthoredViewNodeDisplay],
      records:structuredClone(records) as [RecordEntity,RecordEntity],snapshot:structuredClone(graph),
      types:fusionRecordTypes(liveTypes,labelField),relationTypes:structuredClone(data.definitions.relationTypes),labelField,
      recordNames,sourceNames,
      relationNames:new Map([...graph.relations.values()].map(relation=>[relation.id,typeof relation.fields.alias==='string'?relation.fields.alias:data.relationTypes.get(relation.typeId)?.label??'未命名关系'])),
      roleNames:new Map([...graph.relations.values()].flatMap(relation=>{
        const roles=data.relationTypes.get(relation.typeId)?.roles??{};
        return Object.keys(relation.roles).map(role=>[JSON.stringify([relation.id,role]),fusionRole(role,roles[role]?.label)]);
      })),
      viewNames:new Map(current.viewEditors.map(editor=>[editor.view.id,typeof editor.view.label==='string'?editor.view.label:'未命名视图'])),
      appearances,separated,references:refs
    });
    return true;
  }
  async function chooseSimilarDisplay(node:AuthoredViewNodeDisplay){
    const first=structuredClone(canvasSelectionRef.current),session=draftSession,viewId=ws?.view.id;await liveQueue.current;
    const current=latestWorkspace.current,config=current&&inspectAuthoredDisplay(current.view);
    if(!viewId||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||current?.view.id!==viewId||!sameValue(first,canvasSelectionRef.current)||hasContextRestoreDraft(session)||config?.status!=='authored'||!config.config.nodeDisplays.some(item=>item.id===node.id&&item.entityId===node.entityId)){setNotice('项目、选择或输入已变化，请重新选择。');return;}
    const next=[...first,{recordId:node.entityId,nodeDisplayId:node.id,renderId:JSON.stringify(['node-display',viewId,node.id])}];if(!captureFusionSelection(next,session,viewId)){setNotice('请选择同一图层中两个不同对象的具体显示。');return;}canvasSelectionRef.current=next;setCanvasSelection(next);setSelected(node.entityId);setSelectedNodeRenderId(next[1]!.renderId);
  }
  function showPendingEntity(input:LiveInputReceipt,discardDraft=false){
    if(input.target.session!==draftSession||!ws)return;
    const currentContextHasInput=liveInputs.current.pending(draftSession).some(item=>item.target.kind==='context'&&item.target.path[0]===(contextDraftTarget??contextId)||item.target.kind==='context-pin'&&item.target.path[1]===(contextDraftTarget??contextId));
    const untrackedContext=(contextHistoryDraft||contextDraftDirtyRef.current)&&!currentContextHasInput;
    const untrackedPosition=positionHistoryDraft&&!hasActiveCoordinateInput();
    if(!discardDraft&&(editorDraftDirtyRef.current||untrackedContext||untrackedPosition||layerUntrackedDraft||nodeHistoryDraft||edgeHistoryDraft)){
      requestDraftAction({kind:'other',session:draftSession},true,'target',()=>{discardEditorDraft();setLayerEditor(undefined);setStylePanelOpen(false);setNodeStyleOpen(false);showPendingEntity(input,true);});return;
    }
    if(input.target.kind==='context'){const id=input.target.path[0];if(typeof id==='string'&&ws.contexts?.some(item=>item.context.id===id)){setContextId(id);setMode('context');}else setNotice('原专题已不存在，请保留输入并检查项目。');return;}
    if(input.target.kind==='context-pin'){
      const [viewId,id,recordId,axis]=input.target.path;
      if(typeof viewId!=='string'||typeof id!=='string'||typeof recordId!=='string'||axis!=='x'&&axis!=='y')return;
      if(viewId!==ws.view.id){changeWorkspaceView(viewId);setNotice('已请求切换到原视图，请再次选择待处理输入。');return;}
      if(!ws.contexts?.some(item=>item.context.id===id)||!workspaceHas(ws,'records',recordId)){setNotice('原专题或成员已不存在，请保留输入并检查项目。');return;}
      setContextId(id);setRequestedPin({contextId:id,recordId,axis,nonce:crypto.randomUUID()});setMode('context');return;
    }
    if(input.target.kind==='style'){
      const viewId=input.target.path[0];if(typeof viewId!=='string')return;
      if(viewId!==ws.view.id){changeWorkspaceView(viewId);setNotice('已请求切换到原视图，请再次选择待处理输入。');return;}
      try{const {anchor,operation}=JSON.parse(String(input.value)) as {anchor:LiveStyleAnchor;operation:LiveStyleOperation},display=inspectAuthoredDisplay(ws.view);if(display.status!=='authored')throw Error('原视图显示已变化。');
        const target=operation.type==='view.style.rule.set'||operation.type==='view.style.rule.remove'?{scope:'rule' as const,ruleId:operation.ruleId}:operation.target;
        if(anchor.kind==='node'){const node=display.config.nodeDisplays.find(value=>value.id===anchor.nodeDisplayId);if(!node)throw Error('原节点显示已不存在。');
          if(target.scope!=='view'&&target.scope!=='layer'&&target.scope!=='rule'&&target.scope!=='node-display')throw Error('原节点样式范围已变化。');
          const renderId=JSON.stringify(['node-display',viewId,node.id]),selection=[{recordId:node.entityId,nodeDisplayId:node.id,renderId}];canvasSelectionRef.current=selection;setCanvasSelection(selection);setSelected(node.entityId);setSelectedNodeRenderId(renderId);latestNodeDisplay.current=node.id;setRequestedStyle({kind:'node',scope:target.scope,ruleId:target.ruleId,nonce:crypto.randomUUID()});setNodeStyleOpen(true);setMode('explore');}
        else{const line=display.config.relationDisplays.find(value=>value.id===anchor.displayId);if(!line||anchor.branchId&&!line.branches.some(value=>value.id===anchor.branchId))throw Error('原关系显示或分支已不存在。');
          if(target.scope==='node-display')throw Error('原关系样式范围已变化。');
          latestLine.current={displayId:line.id,branchId:anchor.branchId};const renderId=anchor.branchId?
            JSON.stringify(['relation-branch',viewId,line.id,anchor.branchId]):relationDisplayRenderId(viewId,line.id);
          setRelationSelection({id:line.relationId,renderId,subject:selected});
          setRequestedStyle({kind:'edge',scope:target.scope,ruleId:target.ruleId,nonce:crypto.randomUUID()});setStylePanelOpen(true);setMode('explore');}
      }catch(error){setNotice(`${error instanceof Error?error.message:String(error)} 请保留输入。`);}return;
    }
    if(['position','layer','batch-position','batch-field'].includes(input.target.kind)){
      const viewId=input.target.path[0];if(typeof viewId!=='string')return;
      if(viewId!==ws.view.id){changeWorkspaceView(viewId);setNotice('已请求切换到原视图，请再次选择待处理输入。');return;}
      if(input.target.kind==='layer'){const layerId=input.target.path[1],config=inspectAuthoredDisplay(ws.view);if(typeof layerId!=='string'||config.status!=='authored'||!config.config.layers.some(item=>item.id===layerId)){setNotice('原图层已不存在，请保留输入。');return;}setFocusContextRenderIds(undefined);setAuthoringLayerId(layerId);setMode('explore');setLayerEditor({});return;}
      if(input.target.kind==='position'){const recordId=input.target.path[1],displayId=input.target.path[2],record=typeof recordId==='string'?workspaceRecord(ws,recordId):undefined,config=inspectAuthoredDisplay(ws.view);
        if(!record||typeof displayId==='string'&&(config.status!=='authored'||!config.config.nodeDisplays.some(item=>item.id===displayId&&item.entityId===recordId))){setNotice('原节点显示已不存在，请保留输入。');return;}
        const renderId=typeof displayId==='string'?JSON.stringify(['node-display',viewId,displayId]):undefined,selection=[{recordId:record.id,...(typeof displayId==='string'?{nodeDisplayId:displayId,renderId}:{})}];
        canvasSelectionRef.current=selection;setCanvasSelection(selection);setSelected(record.id);setSelectedNodeRenderId(renderId);setRecordDraftTarget(undefined);setMode('record');return;}
      const key=JSON.stringify([draftSession,...input.target.path]),group=input.target.kind==='batch-position'?recoveredPositionGroups.current.get(key)??blockedPositionGroups.current.get(key):batchGroups.current.get(input.groupId);
      if(!group){setNotice('原批量选择暂不可恢复，请保留输入并重新选择具体显示。');return;}
      const config=inspectAuthoredDisplay(ws.view);if(config.status!=='authored'||group.selection.some(item=>!config.config.nodeDisplays.some(node=>node.id===item.nodeDisplayId&&node.entityId===item.recordId))){setNotice('原批量选择已变化，请保留输入并重新选择。');return;}
      const selection=structuredClone(group.selection);canvasSelectionRef.current=selection;setCanvasSelection(selection);setSelected(selection.at(-1)?.recordId??'');setSelectedNodeRenderId(selection.at(-1)?.renderId);setSearchPicked(selection.flatMap(item=>item.renderId?[item.renderId]:[]));setMode('explore');
      if(input.target.kind==='batch-position'){setBatchPositionOpen(true);}else{const batch=group as SearchBatchGroup;setSearch(batch.query);setBatchFieldKeys(batch.options.map(item=>item.key));setActiveBatch(batch);setBatchFieldRaw(String(input.value));}return;
    }
    const id=input.target.path[0];if(typeof id!=='string')return;
    const show=()=>{
      if(input.target.kind==='record'){
        const record=workspaceRecord(ws,id);if(!record){setNotice('原对象已不存在，请保留输入并检查项目。');return;}
        const loaded=Object.fromEntries(Object.entries(record.fields).map(([key,value])=>[key,fieldText(value)]));
        for(const field of ws.editor.schema.getRecordType(record.typeId)?.fields??[]){const value=invalidRecordValues.current.get(JSON.stringify([draftSession,id,field.id]));if(value!==undefined)loaded[field.id]=value;}
        setSelected(id);setRecordDraftTarget({session:draftSession,record:structuredClone(record),values:loaded});setTypeId(record.typeId);setValues(loaded);liveRecordGroup.current=undefined;setMode('record');
      }else if(input.target.kind==='relation'){
        const relation=workspaceRelation(ws,id);if(!relation){setNotice('原关系已不存在，请保留输入并检查项目。');return;}
        loadRelationDraft(relation);setMode('relation');
      }else if(input.target.kind==='source'){
        if(!workspaceHas(ws,'sources',id)){setNotice('原来源已不存在，请保留输入并检查项目。');return;}
        loadSource(id,true,discardDraft);setMode('source');
      }
    };
    show();
  }
  function discardPendingEntity(input:LiveInputReceipt){
    if(input.target.session!==draftSession||livePendingRef.current>0||liveInputs.current.uncertain(draftSession)?.sequence===input.sequence)return;
    if(input.target.kind==='context'||input.target.kind==='canvas')return;
    liveInputs.current.discardReceipt(input);
    setLivePending(count=>count+1);liveQueue.current=liveInputs.current.idle().finally(()=>setLivePending(count=>count-1));
    if(input.target.kind==='position'||input.target.kind==='layer'||input.target.kind==='style'||input.target.kind==='context-pin'){refreshLiveInputs();return;}
    if(input.target.kind==='batch-position'){const key=JSON.stringify([draftSession,...input.target.path]);if(!batchPositionDrafts.current.has(key)){blockedPositionGroups.current.delete(key);recoveredPositionGroups.current.delete(key);}setBatchPositionDraftRevision(value=>value+1);refreshLiveInputs();return;}
    if(input.target.kind==='batch-field'){batchGroups.current.delete(input.groupId);if(activeBatchRef.current?.id===input.groupId)setActiveBatch(undefined);refreshLiveInputs();return;}
    const [id,field]=input.target.path;if(typeof id!=='string'||typeof field!=='string')return;
    const current=latestWorkspace.current,remaining=liveInputs.current.latest<string>(input.target)?.value;
    if(input.target.kind==='record'&&recordDraftTargetRef.current?.record.id===id){const value=workspaceRecord(current,id)?.fields[field];setValues(previous=>({...previous,[field]:remaining??fieldText(value)}));liveRecordGroup.current=undefined;}
    else if(input.target.kind==='relation'&&editingRelationRef.current?.id===id){const value=workspaceRelation(current,id)?.fields[field];setRelationValues(previous=>({...previous,[field]:remaining??fieldText(value)}));liveRelationGroup.current=undefined;}
    else if(input.target.kind==='source'&&editingSourceRef.current?.id===id){const source=workspaceSource(current,id);if(field==='title')setSourceTitle(remaining??String(source?.title??''));else setSourceUri(remaining??String(source?.[field]??''));liveSourceGroup.current=undefined;}
    refreshLiveInputs();
  }
  const editedRecord=recordDraftTarget?snapshot?.records.get(recordDraftTarget.record.id):undefined;
  const literature=useMemo(()=>!chosenType||editedRecord?.mailuoFieldSources===undefined?emptyFieldSources():
    readFieldSources(editedRecord.mailuoFieldSources,chosenType.fields),[editedRecord,chosenType]);
  const topicCanvas=useRef<HTMLElement>(null);
  const displayReveal=useRef<{renderId:string;scope:string;mode:'record'|'explore';focusCanvas:boolean;group?:ReadonlySet<string>}|undefined>(undefined);
  // Publish the lead and its concrete display together. Otherwise selection
  // reconciliation would project the new record with the old canvas selection.
  function selectSingleDisplay(viewId:string,recordId:string,nodeDisplayId:string){
    const renderId=nodeDisplayRenderId(viewId,nodeDisplayId);
    const chosen=[{recordId,nodeDisplayId,renderId}];
    canvasSelectionRef.current=chosen;setCanvasSelection(chosen);latestNodeDisplay.current=nodeDisplayId;
    setSelected(recordId);setSelectedNodeRenderId(renderId);
    return renderId;
  }
  function selectAuthoredDisplay(node:AuthoredViewNodeDisplay,revealMode?:'record'|'explore',group?:ReadonlySet<string>){
    if(!ws||!viewScopeId)return;
    setPick(undefined);setSearchPicked([]);setFocusContextRenderIds(undefined);setAuthoringLayerId(node.layerId);
    const renderId=selectSingleDisplay(ws.view.id,node.entityId,node.id);
    displayReveal.current=revealMode?{renderId,scope:viewScopeId,mode:revealMode,group,
      focusCanvas:revealMode==='explore'||empty&&!types.length}:undefined;
  }
  const noteWritingBlocked=writerToolsDisabled||historyDraftBlocked||historyPending||!!livePending||!!pendingDraftAction||
    !!externalRevision||!!hasBatchPositionDraft||!!savingCitation||!!spatialProjectionPending||canvasCreateMode||canvasMoveMode;
  const writingBlocked=noteWritingBlocked||layerWorkspaceMode==='preview';
  function writingRecord(record:RecordEntity,title:string){
    const type=panelData?.recordTypes.get(record.typeId);
    const text=type?.fields.find(f=>f.dataType==='text'&&typeof record.fields[f.id]==='string');
    const description=record.fields.description??(text&&record.fields[text.id]);
    return {record,title,linked:recordLinks(record,type,workspaceCitations?.evidence).linked,
      summary:typeof description==='string'?description:undefined};
  }
  const writer=ws&&viewScopeId&&citationActions&&workspaceCitations?.evidence?{
    disabled:!!writingBlocked,
    pinned:new Set(editors.pinned.map(item=>item.session.record!.id)),
    open(record:RecordEntity,title:string,pin=false){
      const existing=editors.pinned.find(w=>w.session.record?.id===record.id);
      if(existing){revealWindow(existing);return;}
      if(writingBlocked||writingWorkspace.current||record.id!==selectedRecordRef.current)return;
      const display=selectedNodeDisplay&&canvasSelection.length<=1?selectedNodeDisplay:undefined;
      editors.open({scope:viewScopeId,viewId:ws.view.id,revision,...writingRecord(record,title),
        parentId:display?.nodeDisplayId,layerId:display?.layerId},pin);
    },
  }:undefined;
  const readerWrite=ws&&viewScopeId&&workspaceCitations?.evidence&&!projectReadOnly?{
    disabled:layerWorkspaceMode==='preview'?!!noteWritingBlocked||editors.windows.some(item=>item.session.record?.id===selectedRecord?.id):!!writingBlocked,
    open(){
      if(!selectedRecord||!ws||!viewScopeId)return;
      if(layerWorkspaceMode!=='preview'){writer?.open(selectedRecord,readingTitle||'未命名记录');return;}
      if(noteWritingBlocked||writingWorkspace.current||editors.windows.some(item=>item.session.record?.id===selectedRecord.id)||
        selectedRecord.id!==selectedRecordRef.current)return;
      const display=readingSelectedDisplay;
      if(!display||display.entityId!==selectedRecord.id)return;
      editors.open({scope:viewScopeId,viewId:ws.view.id,revision,...writingRecord(selectedRecord,readingTitle||'未命名记录'),
        parentId:display.id,layerId:display.layerId,noteOnly:true,comparedRecordId:partner?.recordId});
    },
  }:undefined;
  const extract=ws&&viewScopeId&&writer&&(authoredConfig?.layers.length||empty&&!Object.hasOwn(ws.view,AUTHORED_DISPLAY_KEY))?{
    disabled:!!writingBlocked,
    open(initial:SourcePage,selection?:CitationLocator){
      if(writingBlocked||writingWorkspace.current)return;
      const layerId=authoringLayer?.id??'layer:'+crypto.randomUUID();
      const parentId=canvasSelection.length===1&&selectedNodeDisplay?.layerId===layerId
        ?selectedNodeDisplay.nodeDisplayId:undefined;
      editors.open({scope:viewScopeId,viewId:ws.view.id,revision,initial,selection,layerId,parentId});
    },
  }:undefined;
  function finishWriting(id:string,writing:WritingSession,edit:WritingEdit){
    const next=latestWorkspace.current;
    if(!next||draftSession!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))return;
    const {created:op}=edit;
    if(op){
      editors.close(id);
      const display=next.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
      const node=display?.nodeDisplays.find(n=>n.id===op.nodeId&&n.entityId===op.recordId);
      if(!node)return;
      const group=op.parentId?new Set([nodeDisplayRenderId(op.viewId,op.parentId),nodeDisplayRenderId(op.viewId,op.nodeId)]):undefined;
      changeMode('explore',false,()=>selectAuthoredDisplay(node,'explore',group));
      const result=op.parentId?'已创建子主题':'已创建主题';
      setNotice(op.quoteCount?result+'，已保存 '+op.quoteCount+' 条引文':result,'confirmation');
    }else if(writing.record){
      const record=workspaceRecord(next,writing.record.id);
      if(record)editors.patch(id,{session:{...writing,...writingRecord(record,getName(record,next.presentation)),revision:revisionClock.current},dirty:false});
    }
  }
  async function saveWriting(item:WritingWindow,writing:WritingSession,edit:WritingEdit,fields:Record<string,string>){
    if(!ws||(writing.noteOnly?noteWritingBlocked:writingBlocked)||branchActivity.pending()||layerActivity.pending()||writingWorkspace.current)
      throw Error('当前编辑尚未完成，请稍后再保存。');
    const {record}=writing;
    if(writing.noteOnly){
      const op=edit.operations[0] as {type?:unknown;expectedRevision?:unknown;value?:RecordEntity}|undefined;
      if(layerWorkspaceMode!=='preview'||!record||edit.created||Object.keys(fields).length||edit.operations.length!==1||
        op?.type!=='record.upsert'||op.expectedRevision!==(record.revision??0)||typeof op.value?.mailuoNote!=='string'||
        !sameValue(op.value,{...record,mailuoNote:op.value.mailuoNote}))throw Error('当前阅读仅可保存主题笔记。');
    }
    if(record&&Object.keys(fields).length){
      const type=panelData?.recordTypes.get(record.typeId);
      if(!type||Object.keys(fields).some(key=>!type.fields.some(f=>f.id===key)))throw Error('记录类型已变化，请核对属性。');
      const values=applyFieldDraft(type.fields,fields,record.fields);
      const update=edit.operations.find(op=>!!op&&typeof op==='object'&&'type' in op&&op.type==='record.upsert') as {value:RecordEntity}|undefined;
      if(update)update.value={...update.value,fields:values};
      else edit.operations.unshift({type:'record.upsert',expectedRevision:record.revision??0,value:{...record,fields:values}});
    }
    const stillCurrent=()=>ws===latestWorkspace.current&&revision===revisionClock.current&&
      draftSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&
      (!record||sameValue(record,workspaceRecord(ws,record.id)))&&
      (!edit.created||writing.scope===workspaceViewScope(cacheKeyRef.current,projectWriteContext.current.sessionId,ws));
    await commitUnifiedHistory(ws,{kind:'edit',operations:edit.operations},stillCurrent,
      undefined,undefined,undefined,undefined,undefined,{kind:'writer',id:item.id});
    finishWriting(item.id,writing,edit);
  }
  // A placement preference cannot cover an editing tool or a confirmation.
  // Return to the previous arrangement when that interaction finishes.
  const replacingPanel=stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!fusionSelection;
  const inspecting=mode!=='explore'||layerEditorOpen||!!selectionDelete||!!deletePrompt||!!pendingDraftAction||
    canvasLinkMode||canvasCreateMode||!!reveal||batchPositionOpen||!!activeRelationRole||!!historyDraftBlocked;
  const shelfOpen=editors.shelf.length>0&&!previewReading&&!replacingPanel;
  useLayoutEffect(()=>{
    if(inspecting)editors.showSelection();
  },[mode,inspecting]);
  const visibleDock=shelfOpen?editors.current:undefined;
  function revealWindow(item:WritingWindow){
    if(item.placement==='docked'&&!shelfOpen)editors.place(item.id,'floating');
    else editors.reveal(item);
  }
  const hierarchy=useWorkspacePanel({...layout.hierarchy,name:'层级',side:'left',place:previewReading?'docked':hierarchyPlace,
    canHide:true},editors.stack.at(-1)==='hierarchy',()=>editors.raise('hierarchy'));
  const panelPlace=previewReading||replacingPanel||shelfOpen||inspecting&&inspectorPlace==='hidden'?'docked':inspectorPlace;
  const inspector=useWorkspacePanel({...layout.inspector,name:'属性',side:'right',place:panelPlace,canHide:!inspecting,
    move:place=>{
      if(place==='docked')editors.showSelection();
      else for(const window of editors.shelf)editors.place(window.id,'floating');
      setInspectorPlace(place);
    }},editors.stack.at(-1)==='inspector',()=>editors.raise('inspector'));
  function resetPanels(){
    layout.reset();
    for(const item of editors.pinned)editors.place(item.id,'docked');
    editors.showSelection();
  }
  function editorTitle(item:WritingWindow){
    return (!item.dirty&&item.session.record&&referenceRecordNames.get(item.session.record.id))||item.session.title||'未命名记录';
  }
  // Native dialog.close() restores the launcher. After writing on the
  // selected canvas node, Enter must continue the map, not reopen that note.
  const closingWriter=useRef<WritingSession|undefined>(undefined);
  useLayoutEffect(()=>{
    const closed=closingWriter.current;
    closingWriter.current=undefined;
    if(!closed||closed.scope!==viewScopeId||layerWorkspaceMode!=='edit'||mode!=='explore'||projectReadOnly||
      !closed.record||closed.record.id!==selectedRecord?.id||closed.parentId!==selectedNodeDisplay?.nodeDisplayId||
      canvasSelection.length!==1||document.querySelector('dialog:modal'))return;
    focusTopicCanvas();
  },[editors.windows]);
  function renderWriter(item:WritingWindow){
    if(!ws||!workspaceCitations?.evidence)return null;
    const pinned=item.placement!=='modal',base=item.session;
    const current=base.record&&workspaceRecord(ws,base.record.id);
    // Clean inspectors follow undo and redo. A dirty editor keeps its own
    // immutable record basis while edits to unrelated records may proceed.
    const writing=pinned&&current&&!item.dirty&&base.record!==current?
      {...base,...writingRecord(current,editorTitle(item)),revision}:base;
    const stale=item.conflict||!!externalRevision||(pinned?!current||!sameValue(current,writing.record):writing.revision!==revision);
    const type=pinned&&writing.record&&panelData?.recordTypes.get(writing.record.typeId);
    const canCreate=!pinned||writing.scope===viewScopeId&&!!authoredConfig?.nodeDisplays.some(node=>
      node.id===writing.parentId&&node.entityId===writing.record?.id&&node.layerId===writing.layerId);
    const compared=writing.noteOnly&&writing.comparedRecordId&&snapshot?.records.get(writing.comparedRecordId);
    return <WritingDialog key={item.id} item={item} slot={editors.floating.indexOf(item)} count={editors.floating.length} session={writing} stale={stale} blocked={!!(writing.noteOnly?noteWritingBlocked:writingBlocked)} canCreate={canCreate}
      readingReference={compared&&writing.record&&panelData?<ComparisonBodies primary={writing.record} other={compared} p={{
        presentation:ws.presentation,schema:panelData.schema,labelField:ws.presentation.fieldRoles.label,
        dateField:ws.presentation.fieldRoles.date,citations:workspaceCitations.evidence,
        recordName:id=>referenceRecordNames.get(id)??'未命名记录',sourceName:id=>referenceSourceNames.get(id)??'未命名来源'
      }}/>:undefined}
      visible={item.placement==='modal'||item.placement==='floating'||item===visibleDock}
      level={item.id===editors.stack.at(-1)?38:Math.min(37,22+editors.stack.indexOf(item.id))}
      onRaise={()=>editors.raise(item.id)} onPlace={where=>editors.place(item.id,where)} onFrame={frame=>editors.patch(item.id,{frame})}
      onDirty={dirty=>editors.patch(item.id,{dirty,session:writing})}
      onInputChange={()=>{draftClock.current++;}}
      properties={type?(values,change,prefix)=>type.fields.map(field=>
        <FieldInput key={field.id} idPrefix={prefix} field={field} references={referencesFor(field)}
          value={Object.hasOwn(values,field.id)?values[field.id]:fieldText(writing.record!.fields[field.id])} onChange={value=>change(field.id,value)}/>):undefined}
      snapshot={workspaceCitations.evidence} sourceTitle={id=>referenceSourceNames.get(id)??'未命名来源'} config={authoredConfig}
      recordName={id=>referenceRecordNames.get(id)??'未命名记录'}
      onClose={()=>{
        if(!pinned&&!writing.noteOnly&&writing.parentId)closingWriter.current=writing;
        editors.close(item.id);
      }} onSave={(edit,fields)=>saveWriting(item,writing,edit,fields)}
      onRecover={historyOutcome?.session===draftSession&&historyOutcome.writerId===item.id?async edit=>{
        const result=await recoverHistoryOutcome(message=>{throw Error(message);});
        if(result?.outcome!=='committed'){
          const next=latestWorkspace.current;
          if(result&&next&&writing.scope===workspaceViewScope(cacheKeyRef.current,projectWriteContext.current.sessionId,next)&&
            sameValue(readExchange(ws?.exchangeState),readExchange(next.exchangeState)))editors.patch(item.id,{session:{...writing,revision:result.revision}});
          return false;
        }
        if(result.superseded){
          // The receipt proves publication, even if a later operation changed
          // the project. Do not generate new IDs for a committed child.
          const next=latestWorkspace.current,created=edit.created;
          const display=next?.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
          if(!created||!next||next.view.id!==created.viewId||!workspaceRecord(next,created.recordId)||
            !display?.nodeDisplays.some(n=>n.id===created.nodeId&&n.entityId===created.recordId)){
            editors.patch(item.id,{conflict:true});
            throw Error('操作已提交，项目已有后续修改。请保留草稿并核对最新内容。');
          }
        }
        finishWriting(item.id,writing,edit);return true;
      }:undefined}/>;
  }
  // Canvas focus is explicit. A clean record form can release its mode for a
  // topic shortcut, while live inputs and uncommitted drafts keep ownership.
  const topicMode=mode==='explore'||(mode==='record'&&!editorDraftDirty&&!historyOutcome&&!liveInputs.current.pending(draftSession).length);
  const leaveRecordForTopic=mode==='record'?(run:()=>void)=>changeMode('explore',false,run):undefined;
  const topicTools=useTopicTools({
    canFocusCanvas:()=>{const canvas=topicCanvas.current?.querySelector('canvas');return !!canvas&&!canvas.closest('[inert]')&&canvas.getClientRects().length>0;},
    canvasFocusReady:spatialReady&&!spatialProjectionPending&&!projectPreparing&&!relationChoiceBusy&&!participantReview&&!canvasTypeLocked,
    onLocate:node=>selectAuthoredDisplay(node,'explore'),
    activity:branchActivity,session:projectSessionId,empty,layerId:authoringLayer?.id,activeRevealId:wholeEditingLayerId,
    scope:viewScopeId,viewId:ws?.view.id,workspace:readExchange(ws?.exchangeState) as unknown as Record<string,unknown>|undefined,
    config:authoredConfig,revision,selection:canvasSelection,
    enabled:!!ws&&(!!authoredConfig||empty)&&!layerToolsDisabled&&topicMode&&!canvasCreateMode&&!canvasMoveMode&&
      !historyDraftBlocked&&!historyPending&&!spatialProjectionPending&&!livePending&&!pendingDraftAction&&!hasBatchPositionDraft&&
      !externalRevision&&!selectedRelation&&!relationLineChoices.length&&!activeRoute&&!activeRelationRole,
    recordMatchName:id=>getName(snapshot?.records.get(id),ws?.presentation)||'未命名记录',
    focusCanvas:focusTopicCanvas,
    recordName:id=>referenceRecordNames.get(id)??'未命名记录',relationName,roleName:canvasRoleName,onNotice:setNotice,
    cutSourceId:cutMark?.session===draftSession&&cutMark.revision===revision&&cutMark.viewId===ws?.view.id&&
      cutMark.nodes.length===1?cutMark.nodes[0].id:undefined,
    clearCut:()=>{if(cutMark){projectService.cancelCut();setCutMark(undefined);}},
    recovery:historyOutcome?.session===draftSession?{busy:livePending,message:historyOutcome.message,run:recoverHistoryOutcome}:undefined,
    onCommit:async op=>{
      if(!ws||layerActivity.pending()||writingWorkspace.current)throw Error('请等待当前编辑完成。');
      const current=()=>latestWorkspace.current===ws&&revisionClock.current===revision&&
        draftSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&
        sameValue(canvasSelectionRef.current,canvasSelection);
      await commitUnifiedHistory(ws,{kind:'edit',operations:[op]},current);
      return revisionClock.current;
    },
    onCommitted:(op,displayId)=>{
      const next=latestWorkspace.current;
      if(next&&next.view.id===op.viewId&&draftSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])){
        const display=next.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
        const node=display?.nodeDisplays.find(n=>n.id===displayId);
        if(node&&sameValue(canvasSelectionRef.current,canvasSelection)){
          const group=op.type==='topic.outline'&&op.parentId?new Set([nodeDisplayRenderId(op.viewId,op.parentId),
            ...op.items.map(item=>nodeDisplayRenderId(op.viewId,item.nodeId))]):undefined;
          selectAuthoredDisplay(node,op.type!=='topic.edit'||op.action!=='collapse'?'explore':undefined,group);
          if(op.type==='branch.transfer')setNotice('已粘贴跨项目副本','confirmation');
          else if(op.type==='branch.copy')setNotice(op.mode==='duplicate'?'已粘贴独立副本':'已粘贴引用，内容与原记录共享','confirmation');
          else setNotice('');
          return node;
        }
      }
      return undefined;
    },
  });
  // An expanded position section is not an edit. Its live write, draft or
  // unresolved outcome below owns the selection only while there is work to finish.
  const canEditCanvasSelection=!!ws&&!!authoredConfig&&mode==='explore'&&layerWorkspaceMode==='edit'&&!projectReadOnly&&!projectPreparing&&
    !canvasLinkMode&&!canvasMoveMode&&!canvasCreateMode&&!canvasCreateDraft&&!reveal&&!layerEditorOpen&&!stylePanelOpen&&!nodeStyleOpen&&!copyPanelOpen&&!cutPanelOpen&&
    !fusionSelection&&!selectedRelation&&!relationLineChoices.length&&!activeRoute&&!activeRelationRole&&!deletePrompt&&!selectionDelete&&!pendingDraftAction&&
    !historyOutcome&&!historyPending&&!historyDraftBlocked&&!recoveredLiveDraft&&!hasBatchPositionDraft&&!fusionDraftDirty&&!externalRevision&&!spatialProjectionPending&&!livePending&&
    !restoreWriting&&!writingWorkspace.current&&!relationChoiceBusy&&!participantReview&&!canvasTypeLocked&&!canvasRename&&!topicTools.prompt;
  function currentLayerSelection(){
    return projectedLayerSelection(layerWorkspaceMode==='edit'?authoredCanvas.scene?.graph.nodes:undefined,canvasLayerId??undefined);
  }
  function fitView(){spatialControls.current?.fitMacro();}
  function selectLayerNodes(){
    if(!canEditCanvasSelection)return;
    const next=currentLayerSelection();
    if(!next.length)return;
    adoptCanvasLayer();
    // Keep the existing lead display when possible. Selection never fits the camera.
    const index=next.findIndex(item=>item.renderId===selectedNodeRenderId);
    if(index>=0)next.push(...next.splice(index,1));
    const lead=next.at(-1)!;
    ++transitionIntent.current;
    setPick(undefined);setLinkPick(undefined);setSearchPicked([]);clearRelationSelection();
    canvasSelectionRef.current=next;setCanvasSelection(next);
    latestNodeDisplay.current=lead.nodeDisplayId;
    setSelected(lead.recordId);setSelectedNodeRenderId(lead.renderId);
  }
  function topicCommand(action:(()=>void)|undefined){
    return action&&leaveRecordForTopic?()=>leaveRecordForTopic(action):action;
  }
  const hasSelection=canEditCanvasSelection&&canvasSelection.length>0;
  const canvasEdits:CanvasEdits={
    child:topicCommand(topicTools.actions.child),
    sibling:topicCommand(topicTools.actions.sibling),
    duplicate:topicCommand(topicTools.actions.duplicate),
    reference:topicCommand(topicTools.actions.reference),
    paste:cutMark?(canEditCanvasSelection?openCutPaste:undefined):topicCommand(topicTools.actions.paste),
    cut:hasSelection?markSelectionForCut:undefined,
    remove:hasSelection?()=>void previewSelectionDelete('display'):undefined,
    rename:canEditCanvasSelection&&canvasSelection.length===1?openCanvasRename:undefined,
    selectLayer:canEditCanvasSelection&&spatialReady?selectLayerNodes:undefined,
  };
  function openCanvasRename(){
    if(!canEditCanvasSelection||!ws||branchActivity.pending()||layerActivity.pending()||writingWorkspace.current||canvasSelectionRef.current.length!==1)return;
    const selection=structuredClone(canvasSelectionRef.current),record=workspaceRecord(ws,selection[0]!.recordId);
    if(!record)return;
    const fieldId=ws.presentation.fieldRoles.label,field=ws.editor.schema.getRecordType(record.typeId)?.fields.find(item=>item.id===fieldId);
    if(!field||!['string','text'].includes(field.dataType)||field.validation?.choices){setNotice('当前节点的名称字段不能直接重命名，请在资料中编辑。');return;}
    const original=ownField(record.fields,fieldId);
    if(original!==undefined&&typeof original!=='string'){setNotice('当前节点的名称格式无法直接编辑，请在资料中检查。');return;}
    const occurrences=appearances.get(record.id)??0;
    setCanvasRename({session:draftSession,viewId:ws.view.id,selection,recordId:record.id,occurrences,typeId:record.typeId,field:structuredClone(field),original,initial:original??''});
  }
  async function commitCanvasRename(name:string){
    const draft=canvasRename,current=latestWorkspace.current;
    if(!draft||!current||projectWriteContext.current.readOnly)throw Error('项目已变化，请重新选择节点。');
    const valid=()=>{
      const latest=latestWorkspace.current,record=workspaceRecord(latest,draft.recordId);
      const field=record&&latest?.editor.schema.getRecordType(record.typeId)?.fields.find(item=>item.id===draft.field.id);
      return latest===current&&latest.view.id===draft.viewId&&draft.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&
        sameValue(canvasSelectionRef.current,draft.selection)&&record?.typeId===draft.typeId&&sameValue(field,draft.field)&&sameValue(ownField(record.fields,draft.field.id),draft.original);
    };
    if(!valid())throw Error('项目、选择或名称已变化，请重新选择节点。');
    if(!name.trim())throw Error('请填写节点名称。');
    const value=parseLiveField(draft.field,name),record=workspaceRecord(current,draft.recordId)!;
    const fields={...record.fields,[draft.field.id]:value};
    if(editorData(current).schema.validateRecord({...record,fields}).errors.some(error=>error.startsWith(`${draft.field.id}:`)))throw Error('名称不符合字段约束。');
    if(sameValue(value,draft.original))return;
    const intent:FieldIntent={groupId:crypto.randomUUID(),edits:[{kind:'record',id:draft.recordId,typeId:draft.typeId,field:draft.field.id,definition:draft.field,op:'set',value}]};
    await commitUnifiedHistory(current,{kind:'edit',groupId:intent.groupId,operations:[]},valid,undefined,undefined,undefined,undefined,()=>projectService.publishFieldInput(intent,valid));
    setNotice('已重命名节点，可撤销。');
  }
  function focusTopicCanvas(next?:TopicDraftSnapshot){
    if(next){
      const draft=canvasRename,current=latestWorkspace.current;
      if(!draft||!current||!viewScopeId||current.view.id!==draft.viewId||
        draft.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||
        !sameValue(canvasSelectionRef.current,draft.selection))return false;
      const config=current.view[AUTHORED_DISPLAY_KEY] as AuthoredDisplayConfig|undefined;
      const target=config?.nodeDisplays.find(item=>item.id===draft.selection[0]?.nodeDisplayId&&item.entityId===draft.recordId);
      return !!target&&topicTools.handoff(target,revisionClock.current,viewScopeId,next);
    }
    const canvas=topicCanvas.current?.querySelector('canvas');
    if(canvas){canvas.tabIndex=0;canvas.focus({preventScroll:true});}
    return true;
  }
  useLayoutEffect(()=>{
    const request=pendingResumeFocus.current,guard=resumeFocusGuard.current;
    if(!request||!guard)return;
    if(guard.cancelled()){pendingResumeFocus.current=undefined;return;}
    if(!ws||!viewScopeId)return;
    const chosen=canvasSelectionRef.current;
    if(startPage||projectSessionId!==request.session||viewScopeId!==request.scope||ws.view.id!==request.viewId||
      chosen.length!==1||chosen[0]?.recordId!==request.recordId||chosen[0]?.nodeDisplayId!==request.displayId||
      selectedNodeRenderId!==request.renderId||authoringLayerId!==request.layerId||projectReadOnly||layerWorkspaceMode!=='edit'||mode!=='explore'||previewReading||historyOutcome){
      guard.cancel();pendingResumeFocus.current=undefined;return;
    }
    if(!authoredConfig)return;
    if(!authoredConfig.nodeDisplays.some(node=>node.id===request.displayId&&node.entityId===request.recordId&&node.layerId===request.layerId)){
      guard.cancel();pendingResumeFocus.current=undefined;return;
    }
    if(document.activeElement!==document.body||[...document.querySelectorAll('[role="dialog"],dialog[open]')].some(dialog=>dialog.getClientRects().length>0)){
      guard.cancel();pendingResumeFocus.current=undefined;return;
    }
    if(!canEditCanvasSelection||!spatialReady||spatialProjectionPending||!authoredCanvas.scene?.graph.nodes.some(node=>node.renderId===request.renderId))return;
    const canvas=topicCanvas.current?.querySelector('canvas');
    if(canvas&&canvas.getClientRects().length&&guard.focus(canvas))pendingResumeFocus.current=undefined;
  },[startPage,projectSessionId,viewScopeId,ws?.view.id,canvasSelection,selectedNodeRenderId,authoringLayerId,projectReadOnly,
    layerWorkspaceMode,mode,previewReading,historyOutcome,canEditCanvasSelection,spatialReady,spatialProjectionPending,authoredConfig,authoredCanvas.scene]);
  const topicDialogOpen=!!topicTools.prompt;
  useLayoutEffect(()=>{
    const request=displayReveal.current;
    if(!request)return;
    if(request.scope!==viewScopeId||request.renderId!==selectedNodeRenderId||mode!==request.mode||layerWorkspaceMode!=='edit'||authoredCanvas.error){
      displayReveal.current=undefined;return;
    }
    // Wait for the new occurrence in this view. Never fit the whole map just
    // because one newly created display is beyond the current viewport.
    if(topicDialogOpen||historyPending||projectPreparing||spatialProjectionPending||!spatialReady||!authoredCanvas.scene?.graph.nodes.some(n=>n.renderId===request.renderId))return;
    if(!spatialControls.current?.revealDisplayInView(request.renderId,request.group))return;
    displayReveal.current=undefined;
    // The first name input unmounts on commit. Leave any newer focus
    // (for example a field clicked while the canvas was loading) alone.
    if(!request.focusCanvas||document.activeElement!==document.body&&document.activeElement!==topicCanvas.current?.querySelector('canvas'))return;
    const canvas=topicCanvas.current?.querySelector('canvas');
    if(canvas){canvas.tabIndex=0;canvas.focus({preventScroll:true});}
  },[topicDialogOpen,historyPending,projectPreparing,viewScopeId,mode,layerWorkspaceMode,spatialReady,spatialProjectionPending,authoredCanvas.scene,authoredCanvas.error,selectedNodeRenderId]);
  const layoutConfirmation=useCanvasDialogFocus(!!manualLayoutPrompt);
  const selectionConfirmation=useCanvasDialogFocus(!!selectionDelete);
  const deletionConfirmation=useCanvasDialogFocus(!!deletePrompt);
  if(startPage)return <WorkspaceStart onOpenProject={openProjectFromStart} onNewProject={newProjectFromStart} onImportWorkspace={importWorkspaceFromStart}/>;
  const exportDisabled=!ws||empty||!spatialReady||spatialProjectionPending||projectPreparing;
  function exportCanvas(framing:'viewport'|'content'){
    const canvas=spatialControls.current;
    if(!canvas){setNotice('画布尚未准备好，请稍后重试');return;}
    void canvas.capturePng(framing).then(blob=>downloadCanvasPng(blob,projectFile?.name??'未命名项目'))
      .catch(error=>setNotice(`导出画布失败：${error instanceof Error?error.message:String(error)}`));
    setProjectPanelOpen(false);
  }
  const layeredSteps=layeredReading(previewReadingPlan?.scope);
  const editMenuDisabled=!ws||projectPreparing||!!canvasCreateDraft||projectReadOnly||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||savingRelation;
  const historyAvailable=layerWorkspaceMode!=='preview'&&!restoreWriting&&!historyDraftBlocked&&!canvasCreateDraft&&
    !projectReadOnly&&!projectPreparing&&!copyPanelOpen;
  const historyCommands={undo:historyAvailable&&canPanelUndo,redo:historyAvailable&&canPanelRedo};
  const resourceDisabled=!!restoreWriting||cutPanelOpen||!!reveal||!!participantReview||canvasTypeLocked||relationChoiceBusy;
  const historyInBar=!!previewReadingPlan||previewReading&&(previewReading.fromFile||!detailsOpen||!singleReader);
  const nextDestination=nextNode&&(heldPlane?{
    renderId:selectedNodeRenderId,context:authoringLayer?.name,prefix:'',
    label:authoredNodeDisplayName(nextNode,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名记录')
  }:routeOptions.find(item=>item.node.id===nextNode.id&&item.direction==='enter'));
  const originName=previousLayerVisit&&referenceRecordNames.get(previousLayerVisit.recordId);
  const originView=previousLayerVisit&&previousLayerVisit.viewScope!==viewScopeId?
    readerViews.find(view=>view.id===previousLayerVisit.viewId)?.label:undefined;
  const originPrefix=[originView,previousLayerVisit?.location].filter(Boolean).join(' · ');
  const returnDestination=previousLayerVisit&&canReturn?{
    renderId:readingContext?.upRenderId,
    // The same record can have different occurrences. Name the view when
    // leaving this one, or the layer when the record alone is ambiguous.
    context:originView??(previousLayerVisit.recordId===selected||!originName?previousLayerVisit.location:undefined),
    label:(originPrefix?originPrefix+' · ':'')+(originName||'总览'),
    prefix:originPrefix?originPrefix+' · ':''
  }:undefined;
  const readingHistory=previewReading&&canReturn&&layerVisits.length>1&&
    <ReadingHistory key={layerVisits.length} count={layerVisits.length}>
      {()=>layerVisits.map((visit,i)=><ReadingHistoryEntry key={i} index={i+1}
        label={referenceRecordNames.get(visit.recordId)??'总览'}
        view={readerViews.find(v=>v.id===visit.viewId)?.label??''} layer={visit.location??''}
        onReturn={()=>returnToVisit(i)}/>).reverse()}
    </ReadingHistory>;
  const projectFile=projectService.fileState(),requestedCopy=projectService.requestedCopy();
  async function commitProjectName(){
    if(projectNameBusy||projectNameComposing.current||projectNameDraft===undefined)return;
    const name=projectNameDraft.trim();
    if(!name){setNotice('请输入项目名称');return;}
    setProjectNameBusy(true);
    try{await projectService.renameProject(name);setProjectNameDraft(undefined);setNotice('');}
    catch(error){setNotice(`项目名称未保存：${error instanceof Error?error.message:String(error)}`);}
    finally{setProjectNameBusy(false);}
  }
  const unsavedCount=editors.windows.filter(item=>item.dirty).length;
  const transferLabel=unsavedCount?unsavedCount+' 个窗口未保存':editorDraftDirty||livePending||layerHistoryDraft||projectNameBusy||(projectNameDraft!==undefined&&projectNameDraft.trim()!==projectFile?.name)||projectService.hasUnconfirmedEdit()?'修改待确认':projectTransferLabel(requestedCopy,projectFile?.detached?'detached':!!projectFile?.fileName,projectFile?.issue,projectService.isDirty(),projectFile?.visibilityOnly);
  const showTopicActions=!projectReadOnly&&layerWorkspaceMode==='edit'&&!activeRoute&&!canvasLinkMode&&!canvasCreateMode&&!canvasMoveMode;
  const displayActions=authoredConfig&&<div className="display-commands">
    <button type="button" className="zoom-chip" onClick={openLayerCopy}>复制到图层</button>
    <GuardedButton control={canvasSelection} blockedBy={branchActivity} type="button" className="zoom-chip"
      disabled={!canvasEdits.cut} onClick={canvasEdits.cut}>{canvasSelection.length>1?'剪切选中显示':'剪切此显示'}</GuardedButton>
  </div>;
  const removeDisplay=authoredConfig&&<GuardedButton blockedBy={branchActivity} type="button" className="zoom-chip destructive-action"
      title="移除选中显示（Delete / Backspace）" aria-keyshortcuts="Delete Backspace"
      disabled={!canvasEdits.remove} onClick={canvasEdits.remove}>
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M5 8h6"/></svg>移除选中显示
    </GuardedButton>;
  const previewIncludesHidden=layerWorkspaceMode==='edit'&&authoredConfig?.layers.some(layer=>!layer.visible);
  return <>{canvasRename&&<CanvasRenameDialog renderId={canvasRename.selection[0]?.renderId} occurrences={canvasRename.occurrences} initial={canvasRename.initial} onCommit={commitCanvasRename} onCancel={()=>setCanvasRename(undefined)} onCommitted={focusTopicCanvas}
    pendingOutcome={historyOutcome?.session===draftSession} onRecover={async()=>{const result=await recoverHistoryOutcome(message=>{throw Error(message);});return result?.outcome;}}/>}
    {historyOutcome?.session===draftSession&&!topicDialogOpen&&!historyOutcome.writerId&&<div role="alert">{historyOutcome.message} <button type="button" disabled={livePending} onClick={()=>void recoverHistoryOutcome()}>重新读取项目</button></div>}
    {serviceUnavailable&&<div role="status">项目服务暂时不可用，当前输入仍然保留。</div>}
    {externalRevision&&!historyOutcome&&<div role="status">当前会话有新修改。{canRefreshSession?'正在读取会话更新。':'请先处理当前输入，再读取会话更新。'}</div>}
    {pendingBannerItems.length>0&&<section role="status" aria-label="待处理输入"><p>有尚未生效的输入，请返回原位置后按回车或继续修改以应用。</p>
      {pendingBannerItems.map((item,index)=>{
        const id=typeof item.target.path[0]==='string'?item.target.path[0]:'',field=typeof item.target.path[1]==='string'?item.target.path[1]:'';
        const record=snapshot?.records.get(id),relation=snapshot?.relations.get(id),source=snapshot?.sources.get(id);
        const view=ws?.viewEditors.find(value=>value.view.id===id)?.view,viewLabel=typeof view?.label==='string'&&view.label?view.label:'未命名视图';
        const label=item.target.kind==='record'?getName(record,ws?.presentation):item.target.kind==='relation'?(relation&&panelData?.relationTypes.get(relation.typeId)?.label)||'未命名关系':item.target.kind==='source'?referenceText(source?.title)||'未命名来源':item.target.kind==='context'?ws?.contexts?.find(value=>value.context.id===id)?.context.label??'未命名专题':viewLabel;
        const fieldLabel=item.target.kind==='record'?panelData?.recordTypes.get(record?.typeId??'')?.fields.find(value=>value.id===field)?.label:item.target.kind==='relation'?panelData?.relationTypes.get(relation?.typeId??'')?.fields?.find(value=>value.id===field)?.label:item.target.kind==='source'?(field==='title'?'标题':'定位'):item.target.kind==='position'?`${getName(snapshot?.records.get(field),ws?.presentation)||'未命名对象'} · ${item.target.path.at(-1)==='x'?'横坐标':'纵坐标'}`:item.target.kind==='layer'?'图层名称':item.target.kind==='context'?'专题输入':item.target.kind==='context-pin'?`专题固定位置 · ${item.target.path.at(-1)==='x'?'横坐标':'纵坐标'}`:item.target.kind==='style'?'样式输入':item.target.kind==='batch-position'?'批量位移':'批量字段';
        let content=String(item.value??'');if(item.target.kind==='position')try{const raw=JSON.parse(content) as {x:string;y:string},axis=item.target.path.at(-1);if(axis==='x'||axis==='y')content=raw[axis];}catch{/* Retain the original input for inspection. */}
        if(item.target.kind==='context-pin')try{const {pin}=JSON.parse(content) as {pin:LiveContextPin};content=pin.axis==='x'?pin.rawX:pin.rawY;}catch{/* Preserve raw input. */}
        if(item.target.kind==='style')try{const value=JSON.parse(content) as {raw?:string;operation:LiveStyleOperation};content=value.raw??(value.operation.type==='view.style.clear'?'清除本范围样式':value.operation.type==='view.style.set'?JSON.stringify(value.operation.value):'样式规则');}catch{/* Preserve raw input. */}
        return <div key={item.sequence}><p>第 {index+1} 项：{label||'未命名对象'} · {fieldLabel||'未命名字段'} <button type="button" disabled={livePending} onClick={()=>showPendingEntity(item)}>查看输入</button>{' '}{liveInputs.current.canRetryScheduled(item)&&<button type="button" disabled={livePending||historyOutcome?.session===draftSession} onClick={()=>{if(liveInputs.current.retryScheduled(item)){setLivePending(count=>count+1);liveQueue.current=liveInputs.current.idle().finally(()=>setLivePending(count=>count-1));}}}>重试此输入</button>}{' '}{item.target.kind!=='context'&&<button type="button" disabled={livePending||liveInputs.current.uncertain(draftSession)?.sequence===item.sequence} onClick={()=>discardPendingEntity(item)}>放弃此输入</button>}</p><details><summary>查看保留内容</summary><pre>{content}</pre></details></div>;
      })}</section>}
    {historyPending&&<div role={historyError?'alert':'status'}>{historyError||'正在准备工作区操作历史…'}
    {historyError&&<><button onClick={()=>setHistoryRetry(value=>value+1)}>重试</button><button onClick={()=>void returnToWorkspaceStart()}>返回工作区首页</button></>}</div>}
  <div className="workspace workbench" data-comparing={singleReader&&!!partner&&!!previewReading||undefined} data-shelf={shelfOpen||undefined} data-hierarchy={hierarchyOpen&&hierarchy.panel.place==='docked'} data-details={detailsOpen&&panelPlace==='docked'} data-file-reader={previewReading?.fromFile||undefined} inert={historyPending||projectPreparing?true:undefined} onPointerDownCapture={event=>{if(pendingSearchEnter&&event.target instanceof Element&&!event.target.closest('.floating-search'))setPendingSearchEnter(undefined);
    if(event.target instanceof HTMLCanvasElement&&event.target.closest('.spatial-canvas-host')){event.target.tabIndex=0;event.target.focus({preventScroll:true});}}}
    onClick={event=>{
      if(event.detail>0&&event.target instanceof Element&&event.target.closest('.citation-evidence > summary')&&
        topicMode&&layerWorkspaceMode==='edit'&&canvasSelection.length===1&&!event.target.closest('dialog')){
        const canvas=topicCanvas.current?.querySelector('canvas');
        if(canvas){canvas.tabIndex=0;canvas.focus({preventScroll:true});}
      }
    }}
    onKeyDownCapture={event=>{
      const target=event.target as HTMLElement;
      if(event.defaultPrevented||event.nativeEvent.isComposing||event.keyCode===229||composingInput.current||event.repeat||event.altKey||event.shiftKey||
        target.isContentEditable||target.closest('button,a[href],summary,input,textarea,select,[role="button"],[contenteditable]:not([contenteditable="false"]),[role="dialog"]')||
        !target.closest('.spatial-canvas-host')||
        [...document.querySelectorAll('[role="dialog"]')].some(dialog=>dialog.getClientRects().length>0)||
        projectReadOnly||projectPreparing||!topicMode||layerWorkspaceMode==='preview'||cutPanelOpen||
        layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!canvasCreateDraft||!!reveal)return;
      const key=canvasEditShortcut(event.nativeEvent);
      if(!key)return;
      const command=canvasEdits[key];
      if(!command||branchActivity.pending()||layerActivity.pending()||writingWorkspace.current)return;
      event.preventDefault();
      command();
    }} onCompositionStartCapture={()=>{composingInput.current=true;}} onCompositionEndCapture={()=>{composingInput.current=false;}}>
    {topicTools.prompt}
    {editors.windows.map(renderWriter)}
    {shelfOpen&&<EditorShelf windows={editors.shelf} visible={visibleDock} title={editorTitle}
      selection={canvasSelection.length>1?canvasSelection.length+' 个节点':selectedRelation?relationName(selectedRelation.id,pinned):selectedName}
      follow={editors.showSelection} reveal={item=>editors.reveal(item)}/>}
    {manualLayoutPrompt&&<section ref={layoutConfirmation} tabIndex={-1} className="project-file-confirm" role="dialog" aria-modal="true" aria-label={manualLayoutPrompt.auto?'启用自动排布':'切换为手动排布'} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();finishManualLayoutPrompt(false);}}}>
      <p>{manualLayoutPrompt.auto?'启用自动排布会删除本图层的作者坐标。':'移动节点后，本图层将转为手动排布。'}</p>
      {!!manualLayoutPrompt.movement?.children&&<p>移动 {manualLayoutPrompt.movement.count} 个节点，{manualLayoutPrompt.movement.children} 个子主题留在原位。</p>}
      <p>{manualLayoutPrompt.layers.join('、')}</p>
      <button type="button" onClick={()=>finishManualLayoutPrompt(false)}>取消</button>
      <button type="button" onClick={()=>finishManualLayoutPrompt(true)}>{manualLayoutPrompt.auto?'启用自动排布':'移动并转为手动排布'}</button>
    </section>}
    <header className="bar" inert={relationChoiceBusy||!!participantReview||canvasTypeLocked?true:undefined}><div className="brand">{<button type="button" className="workspace-home" aria-label="返回工作区首页"
      disabled={projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen} onClick={()=>requestNavigation('home')}>脉络首页</button>} </div>
      {historyInBar&&canReturn&&(!previewReadingPlan||readingHistory)&&<div className="record-history reading-return">
        {!previewReadingPlan&&<ReadingReturn destination={returnDestination} onTravel={returnToPreviousLayerVisit}/>}
        {readingHistory}
      </div>}
      <nav className="app-menus" aria-label={previewReading?'文件操作':'工作模式'}
        inert={relationChoiceBusy||!!participantReview||canvasTypeLocked?true:undefined}>
        <GuardedButton blockedBy={layerActivity} type="button"
          disabled={projectPreparing||!!canvasCreateDraft||!ws||livePending||layerHistoryDraft||stylePanelOpen||nodeStyleOpen||copyPanelOpen}
          ref={projectPanelAnchor} aria-label="项目文件" aria-expanded={projectPanelOpen} aria-controls="project-files"
          onClick={event=>fileKeys.toggle(event.detail===0)} onKeyDown={fileKeys.onKey}>{previewReading?'项目文件':'文件'}</GuardedButton>
        {!previewReading&&<>
          <EditMenu commands={canvasEdits} branch={branchActivity} layer={layerActivity}
            history={historyCommands} onHistory={shortcuts.history} focusCanvas={focusTopicCanvas}
            copies={topicTools.copyCount} selected={canvasSelection.length}
            pasteLabel={cutMark?'粘贴已剪切节点':topicTools.pasteLabel}
            layerCount={()=>currentLayerSelection().length} layerName={authoredConfig?.layers.find(layer=>layer.id===canvasLayerId)?.name}/>
          <ProjectMenus mode={mode} disabled={editMenuDisabled} resourceDisabled={resourceDisabled}
            reference={focusReference=>openLayerEditor({focusReference})}
            referenceDisabled={layerToolsDisabled||resourceDisabled||!authoringLayer}
            hasRecords={!!snapshot?.records.size} hasRelations={!!snapshot?.relations.size}
            firstNode={firstNodeForm} createRecord={()=>changeMode('record',false,{select:resetRecordForm})}
            searchRecords={empty?undefined:openKnowledgeSearch} typeTarget={typeTarget} editTypes={editTypes}
            createRelation={()=>changeMode('relation',false,{select:()=>{
              loadRelationDraft(undefined);setCanvasLinkCompletion(undefined);
            }})}
            relations={()=>({label:'语义关系',entries:relationReferences(),
              select:id=>changeMode('explore',false,{select:()=>openRelationLine(id)})})}
            manageSources={()=>changeMode('source')} manageContexts={()=>changeMode('context')}
            resources={()=>[
              {label:'来源',entries:fieldReferences['source-reference'],
                select:id=>changeMode('source',false,{select:()=>loadSource(id)})},
              {label:'专题',entries:(ws?.contexts??[]).map(item=>({id:item.context.id,label:item.context.label})),
                select:id=>changeMode('context',false,{select:()=>chooseContext(id)})},
            ]}/>
          <WorkbenchMenu name="视图">{()=><>
            {!authoredConfig&&<button type="button" disabled={editMenuDisabled} onClick={()=>changeMode('explore')}>探索</button>}
            <button type="button" disabled={!ws||projectPreparing||!spatialReady} onClick={fitView}>适配视图</button>
            {ws&&!projectReadOnly&&<GuardedButton blockedBy={layerActivity} type="button" aria-haspopup="dialog"
              disabled={projectPreparing||restoreWriting||historyDraftBlocked||Boolean(historyOutcome)||livePending||
                !!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!cutMark||
                !!fusionSelection||!!reveal||canvasLinkMode||canvasMoveMode||canvasCreateMode}
              onClick={()=>changeMode('explore',false,()=>{setProjectPanelOpen(false);setManageViews(true);})}>管理视图</GuardedButton>}
            {authoredConfig&&<button type="button" disabled={exportDisabled} onClick={()=>exportCanvas('content')}>导出图片</button>}
            <button type="button" disabled={exportDisabled} onClick={()=>exportCanvas('viewport')}>导出当前画面 PNG</button>
          </>}</WorkbenchMenu>
          <WindowMenu panels={[hierarchy.panel,inspector.panel]} windows={editors.pinned}
            title={editorTitle} reveal={revealWindow} reset={resetPanels}
            pin={writer&&singleReader&&selectedRecord&&!writer.disabled&&!writer.pinned.has(selectedRecord.id)?
              {label:selectedName,open:()=>writer.open(selectedRecord,selectedName,true)}:undefined}/>
        </>}
      </nav>
      <nav className="global-actions" aria-label="项目操作"><span ref={setSaveHost}/>
        {!previewReading?.fromFile&&<><EditButton blockedBy={layerActivity} ref={shortcuts.undo} title="撤销（Ctrl / ⌘ + Z）" aria-keyshortcuts="Control+Z Meta+Z" key={draftSession+':undo'} onAction={()=>updateUndo('undo')} disabled={!historyCommands.undo}><span aria-hidden="true">↶ </span>撤销</EditButton><EditButton blockedBy={layerActivity} ref={shortcuts.redo} title="重做（Ctrl + Y / ⌘ + Shift + Z）" aria-keyshortcuts="Control+Y Control+Shift+Z Meta+Shift+Z" key={draftSession+':redo'} onAction={()=>updateUndo('redo')} disabled={!historyCommands.redo}><span aria-hidden="true">↷ </span>重做</EditButton>
          <LocalCheckpointMenu triggerHost={checkpointHost} key={workspaceCacheKey} service={projectService} initialCheckpoint={checkpointTarget.current?.sessionId===projectSessionId?checkpointTarget.current?.id:undefined}
            onInitialCheckpointConsumed={()=>{checkpointTarget.current=undefined;}} disabled={!!canvasCreateDraft||!ws||projectReadOnly||projectPreparing||editorDraftDirty||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen}/>
        </>}
    </nav><div className="project-title">{projectNameDraft!==undefined?<form onSubmit={event=>{event.preventDefault();void commitProjectName();}}><input autoFocus aria-label="项目名称" maxLength={180} value={projectNameDraft} disabled={projectNameBusy} onChange={event=>setProjectNameDraft(event.currentTarget.value)} onCompositionStart={()=>{projectNameComposing.current=true;}} onCompositionEnd={()=>{projectNameComposing.current=false;}} onBlur={()=>void commitProjectName()} onKeyDown={event=>{if(event.nativeEvent.isComposing||projectNameComposing.current||event.nativeEvent.keyCode===229){if(event.key==='Enter')event.preventDefault();return;}if(event.key==='Escape'){event.preventDefault();setProjectNameDraft(undefined);}}}/></form>:<button type="button" title="修改项目名称" aria-label={`修改项目名称：${projectFile?.name??'未命名项目'}`} disabled={!projectFile||projectReadOnly||projectPreparing} onClick={()=>setProjectNameDraft(projectFile?.name??'未命名项目')}>{projectFile?.name??'未命名项目'} <span aria-hidden="true">✎</span></button>}
      {projectSessionId&&<span className="project-unsaved-state" title={transferLabel}>{transferLabel}</span>}
    </div>
    <nav className="bar-tools" aria-label={previewReading?'工作模式':'画布视图'} inert={relationChoiceBusy||!!participantReview||canvasTypeLocked?true:undefined}>
      {previewReading&&!empty&&<button type="button" className="reading-search" aria-label="搜索" title="搜索" aria-controls="structure-dock"
        disabled={projectPreparing} aria-expanded={hierarchyOpen&&dockTab==='search'} onClick={openKnowledgeSearch}>
        <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <circle cx="7.5" cy="7.5" r="5.4"/><path d="m11.5 11.5 4.7 4.7"/>
        </svg>
      </button>}
      {previewReading&&<button className="hierarchy-switch" aria-pressed={hierarchyOpen} aria-controls="structure-dock" aria-expanded={hierarchyOpen}
        onClick={()=>showReadingDock('hierarchy',!hierarchyOpen)}>层级</button>}
      {previewReading&&<button type="button" className="reader-details" aria-expanded={detailsOpen} aria-controls="properties-dock"
        onClick={()=>{
          if(detailsOpen){inspection.reset();clearRelationSelection();}
          showReadingDock('details',!detailsOpen);
        }}>
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor">
          <rect x="1.5" y="2" width="13" height="12" rx="1.5"/><path d="M9.5 2v12"/>
        </svg>详情
      </button>}
      {import.meta.env.DEV&&<button type="button" aria-pressed={inspectOpen} disabled={!ws} onClick={()=>setInspectOpen(value=>!value)}>诊断模式</button>}
      {authoredConfig&&<button type="button" className="tool-group-start"
        aria-label={previewIncludesHidden?'预览':undefined} aria-description={previewIncludesHidden?'全部图层，包括编辑时隐藏的图层':undefined}
        aria-pressed={layerWorkspaceMode==='preview'} disabled={restoreWriting||projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!reveal||savingRelation}
        onClick={()=>changeMode('explore',false,()=>setPreviewMode(layerWorkspaceMode!=='preview',undefined,
          previewReading?.fromFile?readingRelation??(readingSelectedDisplay?{node:readingSelectedDisplay}:undefined):undefined))}>{previewReading?.fromFile?'进入编辑':layerWorkspaceMode==='preview'?'返回编辑':previewIncludesHidden?'预览全部图层':'预览'}</button>}

      {previewReading&&authoredConfig&&<button type="button" title="导出画布 PNG" disabled={exportDisabled}
        onClick={()=>exportCanvas('content')}>导出图片</button>}
      {cutMark&&layerWorkspaceMode==='edit'&&<><GuardedButton blockedBy={branchActivity} type="button" disabled={projectReadOnly||projectPreparing||cutPanelOpen} onClick={openCutPaste}>粘贴已剪切节点</GuardedButton>
        <GuardedButton blockedBy={branchActivity} type="button" disabled={cutPanelOpen} onClick={()=>{try{projectService.cancelCut();setCutMark(undefined);setNotice('已取消剪切。');}catch(error){setNotice(String(error));}}}>取消剪切</GuardedButton></>}
      {availableViews.length>1&&<label className="view-picker">{previewReading?'切换读法':''}
        <select aria-label="当前视图" title={selectedViewIndex<0?undefined:viewTitle(availableViews[selectedViewIndex]!,selectedViewIndex)}
          value={selectedViewId} disabled={projectReadOnly&&!previewReading||projectPreparing||!!canvasCreateDraft||layerEditorOpen||copyPanelOpen||!!reveal} onChange={event=>{setProjectPanelOpen(false);changeWorkspaceView(event.target.value);}}>
          {availableViews.map((view,index)=>{
            const editOnly=previewReading&&!readerViews.some(item=>item.id===view.id);
            const label=viewTitle(view,index);
            return <option key={view.id} value={view.id} disabled={!!editOnly}>{editOnly?label+'（仅编辑）':label}</option>;
          })}
        </select>
      </label>}
    </nav></header>
    {manageViews&&ws&&<ViewManager key={viewScopeId} views={availableViews} current={ws.view}
      emptyStart={ws.implicitView&&!readExchange(ws.exchangeState).records.length} onApply={applyViewOperation} onClose={()=>setManageViews(false)}/>}
    {(restoreWriting||queuedRestoreChoice?.session===draftSession)&&<div className="toast" role="status">
      {notice&&<span>{notice} </span>}
      {restoreWriting&&<>正在完成专题恢复，暂不能切换项目、保存或打开画布工具。 </>}
      {queuedRestoreChoice?.session===draftSession&&(restoreWriting||queuedRestoreChoice.ready?`完成后切换${queuedRestoreChoice.kind==='view'?'视图':queuedRestoreChoice.kind==='context'?'专题':'工作模式'}。`:<>专题恢复未完成，已保留{queuedRestoreChoice.kind==='view'?'视图':queuedRestoreChoice.kind==='context'?'专题':'工作模式'}选择。 <button type="button" onClick={()=>setQueuedRestoreChoice(value=>value&&({...value,ready:true}))}>继续切换{queuedRestoreChoice.kind==='view'?'视图':queuedRestoreChoice.kind==='context'?'专题':'工作模式'}</button> <button type="button" onClick={()=>setQueuedRestoreChoice(undefined)}>取消切换</button></>)}
    </div>}
    {<div id="project-files" className="project-file-panel" ref={projectPanelRef} hidden={!projectPanelOpen} onKeyDown={fileKeys.onKey}>
      <header className="popup-head"><strong>项目文件</strong><button type="button" className="popup-close" aria-label="关闭项目文件" onClick={()=>setProjectPanelOpen(false)}>×</button></header>
      {projectPreparing&&<p role="status">正在保存当前工作区并准备项目…</p>}
      <ProjectFileControls blockedBy={layerActivity} open={projectPanelOpen} service={projectService} onRefreshSession={refreshProjectFromService}
        onHome={()=>{setProjectPanelOpen(false);requestNavigation('home');}}
        refreshDisabled={editors.dirty||writingWorkspace.current||historyDraftBlocked||recoveredLiveDraft||hasBatchPositionDraft||fusionDraftDirty} saveRef={shortcuts.save} saveHost={saveHost} onShowFiles={()=>setProjectPanelOpen(true)}
        onFileChange={refreshFileState} shouldWarnBeforeUnload={()=>!allowNavigation.current} disabled={!!historyOutcome||restoreWriting||projectPreparing||projectNameDraft!==undefined||projectNameBusy||!!canvasCreateDraft||livePending||layerHistoryDraft||stylePanelOpen||nodeStyleOpen||copyPanelOpen}/>
      {previewReading&&<button type="button" disabled={exportDisabled} onClick={()=>exportCanvas('viewport')}>导出画布 PNG</button>}
      {!previewReading?.fromFile&&<div className="project-file-actions">
        <button type="button" disabled={projectPreparing||!!canvasCreateDraft}
          onClick={()=>{setProjectPanelOpen(false);requestNavigation('new');}}>新建工作区</button>
        <span className="file-checkpoints" ref={setCheckpointHost}/>
      </div>}
      <details className="more-files"><summary>其他文件操作</summary>
      {<><button disabled={!!canvasCreateDraft||!ws||projectPreparing||!!reveal||mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen} onClick={()=>chooseImport(true)}>导入到新工作区</button><input className="sr-only" ref={fileInput} type="file" accept=".json,.zip" onChange={selectImportFile}/></>}
      </details>
      {editorDraftDirty&&mode==='explore'&&<button type="button" onClick={discardEditorDraft}>放弃编辑草稿</button>}
    </div>}
    {projectReadOnly&&<p className="project-readonly-state" role="status">只读项目：来源或命名快照尚未验证。</p>}
    {projectReadOnly&&readonlyCheckpointNotice===projectSessionId&&<section className="checkpoint-readonly-notice" role="alert">
      <p>当前项目包含尚未验证的资源，无法核对或预览所请求的快照。</p>
      <button type="button" onClick={()=>setReadonlyCheckpointNotice(undefined)}>返回会话</button>
    </section>}
    {pendingImportFile&&<section className="project-file-confirm" role="dialog" aria-label="导入工作区副本">
      <p>导入「{pendingImportFile.name}」会创建独立项目，原文件不会修改。</p>
      <button type="button" onClick={()=>void importFile()}>导入副本</button>
      <button type="button" onClick={()=>setPendingImportFile(undefined)}>取消</button>
    </section>}
    {pendingNavigation&&<ProjectExitDialog destination={pendingNavigation} project={projectFile} copy={requestedCopy}
      unresolved={!!historyOutcome} draft={editors.dirty||editorDraftDirty||recoveredLiveDraft||positionHistoryDraft||contextHistoryDraft||hasBatchPositionDraft||fusionDraftDirty}
      onConfirm={continueNavigation} onCancel={()=>setPendingNavigation(undefined)}/>}
    {pendingDraftAction&&<section className="project-file-confirm" role="dialog" aria-label="未应用的编辑" onKeyDown={event=>{if(event.key==='Escape')setPendingDraftAction(undefined);}}>
      <p>当前编辑有尚未应用的内容。继续切换会放弃这些内容。</p>
      <button type="button" onClick={()=>{const {action}=pendingDraftAction;setPendingDraftAction(undefined);action();}}>{pendingDraftAction.intent==='close'?'放弃并关闭':'放弃并切换'}</button>
      <button ref={continueDraft} type="button" onClick={()=>setPendingDraftAction(undefined)}>继续编辑</button>
    </section>}
    {canvasTypeChoice&&<RelationChoiceDialog title="选择连线关系类型">
      <h2>选择连线关系类型</h2>
      <p>请选择本项目以后连线使用的关系类型，或创建通用关系。</p>
      <div inert={canvasTypeBusy||!!canvasTypeChoice.outcome?true:undefined}>
        {relationTypeOptions.map(type=><label key={type.id} className="field"><input type="radio" name="canvas-link-type"
          checked={canvasTypeChoice.selection?.kind==='type'&&canvasTypeChoice.selection.id===type.id}
          onChange={()=>setCanvasTypeChoice({...canvasTypeChoice,selection:{kind:'type',id:type.id},error:undefined})}/>{type.label}</label>)}
        <label className="field"><input type="radio" name="canvas-link-type" checked={canvasTypeChoice.selection?.kind==='new'}
          onChange={()=>setCanvasTypeChoice({...canvasTypeChoice,selection:{kind:'new'},error:undefined})}/>创建通用关系</label>
      </div>
      {canvasTypeChoice.error&&<p role="alert">{canvasTypeChoice.error}</p>}
      <footer><button type="button" disabled={canvasTypeBusy||!!canvasTypeChoice.outcome||!canvasTypeChoice.selection} onClick={()=>{if(canvasTypeChoice.selection)void runCanvasTyped(canvasTypeChoice.pending,canvasTypeChoice.selection);}}>继续</button>{' '}
      <button type="button" disabled={canvasTypeBusy} onClick={()=>{setCanvasTypeChoice(undefined);setCanvasLinkReveal(undefined);}}>取消</button>{' '}
      <button type="button" disabled={canvasTypeBusy||!!canvasTypeChoice.outcome} onClick={()=>resetCanvasLink(true)}>退出连线</button></footer>
    </RelationChoiceDialog>}
    {semanticDraft&&snapshot&&<SemanticEditor layers={relationLocations(semanticDraft.relation.id)} draft={semanticDraft} types={relationTypes} snapshot={snapshot}
      name={id=>referenceRecordNames.get(id)??'未命名节点'} parseFields={applyFieldDraft}
      fieldInput={(field,value,onChange)=><FieldInput idPrefix="semantic-" field={field} references={referencesFor(field)} value={value} onChange={onChange}/>}
      previous={semanticDraft.direct?candidateMeanings(semanticDraft.relation):undefined}
      onCancel={cancelSemantic} onSave={saveSemantic}/>}
    {relationChoice&&!semanticDraft&&<RelationChoiceDialog title="选择关系">
      <h2>选择关系</h2>
      <div inert={relationChoiceBusy||!!relationChoice.outcome?true:undefined}>
      {relationChoice.candidates.map(candidate=>{
        const type=relationTypes.find(t=>t.id===candidate.typeId),count=candidate.mailuoSemantics?.items.length??1;
        const name=relationName(candidate.id);
        const layers=relationLocations(candidate.id).map(item=>item.name);
        return <div className="semantic-candidate" key={candidate.id}>
          <label><input type="radio" name="relation-reference" checked={relationChoice.selected===candidate.id} onChange={()=>setRelationChoice({...relationChoice,selected:candidate.id,
            bindings:relationChoice.form?referenceBindingsFor(relationChoice.form.draft.roles,relationDisplayChoices,candidate.roles):{},error:undefined})}/>
            {count>1?`${count} 条判断`:[...new Set([name,type?.label].filter(Boolean))].join(' · ')}</label>
          {candidateMeanings(candidate,false)}
          {!!layers.length&&<p>已有图层：{layers.join('、')}</p>}
          {relationChoice.selected===candidate.id&&!relationChoice.canvas&&referenceBindings.map(({role,participantId:id,key,matches})=>{
            return matches.length>1?<label className="field" key={key}>{roleLabel(role,type?.roles[role]?.label)}「{referenceRecordNames.get(id)??'未命名节点'}」的显示位置
              <select value={relationChoice.bindings[key]??''} onChange={event=>setRelationChoice({...relationChoice,bindings:{...relationChoice.bindings,[key]:event.target.value}})}>
                <option value="">请选择</option>{matches.map((node,position)=><option key={node.id} value={node.id}>第 {position+1} 处{node.position?`（${node.position.x}, ${node.position.y}）`:''}</option>)}
              </select></label>:matches.length===0?<p key={key}>{roleLabel(role,type?.roles[role]?.label)}「{referenceRecordNames.get(id)??'未命名节点'}」不在目标图层，请先添加显示。</p>:null;
          })}
        </div>;
      })}
      </div>
      {choiceTarget&&<p className="semantic-target">{layerName(relationChoice.layerId)} · {alreadyShown?'已引用':'未引用'}</p>}
      {!!referenceUnready.length&&<p role="status">请先处理以下角色：{referenceUnready.map(({role,participantId:id})=>`${roleLabel(role,relationTypes.find(item=>item.id===referenceCandidate?.typeId)?.roles[role]?.label)} · ${referenceRecordNames.get(id)??'未命名节点'}`).join('、')}。</p>}
      {relationChoice.error&&<p role="alert">{relationChoice.error}</p>}
      <footer><EditButton type="button" disabled={relationChoiceBusy||!!relationChoice.outcome||!relationChoice.selected||alreadyShown||!!referenceUnready.length} onAction={()=>acceptRelationChoice('reference')}>引用已有关系</EditButton>{' '}
      {directChoices.length?<button type="button" className="primary" disabled={relationChoiceBusy||!!relationChoice.outcome||!choiceTarget}
        onClick={()=>choiceTarget&&editCandidate(relationChoice,choiceTarget)}>再加一种关系</button>:<EditButton type="button" disabled={relationChoiceBusy||!!relationChoice.outcome} onAction={()=>acceptRelationChoice('new')}>新建独立关系</EditButton>}{' '}
      <button type="button" disabled={relationChoiceBusy} onClick={()=>{invalidateRelationChoice();if(relationChoice.canvas)setCanvasLinkReveal(undefined);}}>取消</button></footer>
    </RelationChoiceDialog>}
    {participantReview&&<RelationChoiceDialog title="关系参与者影响">
      <h2>关系参与者影响</h2><p>关系内容会在各处同步。请确认每处显示的变化。</p>
      {participantReview.plan.impacts.map(impact=>{
        const role=roleLabel(impact.role,relationDraftType?.roles[impact.role]?.label),person=referenceRecordNames.get(impact.participantId)??impact.participantId;
        return <div key={impact.key}><p>{impact.viewName} · {impact.layerName} · {role} · {person}</p>
          {impact.kind==='remove'?<p>移除该处的分支及其专属样式和附加内容。</p>:<label className="field">选择显示位置
            <select disabled={participantReview.saving} aria-label={`${impact.layerName} · ${role} · ${person}`} value={participantReview.choices[impact.key]??''}
              onChange={event=>setParticipantReview({...participantReview,choices:{...participantReview.choices,[impact.key]:event.target.value},error:undefined})}>
              <option value="">请选择</option><option value="__hide__">此处暂不显示</option>
              {impact.targets.map((target,index)=><option key={target.nodeDisplayId} value={target.nodeDisplayId}>
                {referenceRecordNames.get(target.participantId)??target.participantId} · 第 {index+1} 处{target.position?`（${target.position.x}, ${target.position.y}）`:''}
              </option>)}
            </select><span>选择此处暂不显示时，将移除该分支及其专属样式和附加内容。</span></label>}</div>;
      })}
      {participantReview.error&&<p role="alert">{participantReview.error}</p>}
      <footer>
        <button type="button" disabled={participantReview.saving} onClick={()=>setParticipantReview(undefined)}>取消</button>
        <EditButton type="button" className="primary" disabled={participantReview.plan.impacts.some(i=>i.kind==='choice'&&!participantReview.choices[i.key])}
          onAction={confirmParticipantEdit}>确认修改</EditButton>
      </footer>
    </RelationChoiceDialog>}
    <aside {...hierarchy.props} id="structure-dock" className="structure-dock" data-tab={dockTab} aria-label="层级面板" hidden={!hierarchyOpen} inert={projectPreparing||relationChoiceBusy||!!participantReview||canvasTypeLocked?true:undefined}>
      {hierarchy.handle}
      <div className="dock-title">{hierarchy.panel.place!=='floating'&&<strong>层级</strong>}
        {layerWorkspaceMode==='edit'&&<><button type="button" disabled={layerToolsDisabled} onClick={()=>openLayerEditor({focusName:true})}>新建图层</button>
        {(!empty||!!authoredConfig?.layers.length)&&<button type="button" disabled={layerToolsDisabled} onClick={()=>openLayerEditor()}>编辑图层</button>}</>}
      </div>
      <div className="dock-tabs" role="tablist" aria-label="层级面板视图">
        {([['layers','图层'],['search','搜索'],['topics','专题']] as const).map(([id,label])=><button key={id} type="button" role="tab" aria-selected={dockTab===id} onClick={()=>setDockTab(id)}>{label}</button>)}
      </div>
      {!empty&&<div className="floating-search" inert={projectPreparing||relationChoiceBusy||!!participantReview?true:undefined}>
        <input ref={knowledgeSearch} aria-label={filterRelations?'按名称查找可见关系':'搜索知识对象'}
          type={filterRelations?'search':'text'} value={search}
          placeholder={filterRelations?'关系、参与者或图层':'查找记录或关系'}
          onClick={()=>{rememberLookupOrigin();if(search.trim())setDockTab('search');}}
          onBlur={()=>setPendingSearchEnter(undefined)}
          onChange={event=>{
            rememberLookupOrigin();setPendingSearchEnter(undefined);setSearch(event.target.value);
            if(event.target.value.trim())setDockTab('search');
          }}
          onKeyDown={event=>{
            if(!isSubmitEnter(event,composingInput.current))return;
            event.preventDefault();
            if(!search.trim())return;
            if(filterRelations||!searchMatches.length){
              if(relationResults.length===1)openFinderRelation(relationResults[0]!,event.currentTarget);
            }else if(searchMatches.length===1){
              const record=searchMatches[0]!,targets=otherMatches.get(record.id);
              if(targets){
                if(targets.length===1)readSearchTarget(targets[0]!);
                else setNotice('请选择搜索结果中的具体显示。');
                return;
              }
              const status=searchVisibility(record);
              if(livePending||status.label==='画布状态尚未就绪')queueSearchResult(record.id,true);
              else if(status.locatable!==false)chooseSearchResult(record);
            }
          }}/>
        {finderActive&&<button type="button" className="visible-relation-toggle" aria-pressed={filterRelations}
          aria-label={filterRelations?'关闭可见关系查找':'查找可见关系'} onClick={()=>{
            setPendingSearchEnter(undefined);setRelationsOnly(!filterRelations);knowledgeSearch.current?.focus();
          }}>{filterRelations?'只看可见关系 ×':'查找可见关系'}</button>}


        <div inert={spatialProjectionPending?true:undefined}>
          {canvasMoveMode&&<span className="zoom-chip" role="status">拖动节点移动，拖动画布平移</span>}
          {canvasSelection.length>1&&<span className="zoom-chip" role="status">已选择 {canvasSelection.length} 个节点</span>}
        </div>
        {(search.trim()||filterRelations)&&dockTab==='search'&&<div key={search} className="search-results" tabIndex={0}>
        {!filterRelations&&(searchMatches.length>0||!relationResults.length)&&<div role="region" aria-label="搜索结果">
        <div className="search-results-summary" role="status">{searchMatches.length?`共 ${searchMatches.length} 条记录`:'没有匹配的对象'}</div>
        {!!(undisplayedMatches.length||otherMatches.size)&&!!displayMatches.length&&<h3 className="search-section-title">当前视图中的记录 · {displayMatches.length}</h3>}
        {displayMatches.map(r=>{
          const name=referenceRecordNames.get(r.id)??'未命名记录',descriptionId=`search-visibility-${encodeURIComponent(r.id)}`;
          const match=searchMatchDetail(r,name);
          const displays=searchIndex?.byRecord.get(r.id)??[];
          if(!displays.length||!authoredCanvas.scene){
            const visibility=searchVisibility(r);
            return <button key={r.id} aria-label={name} aria-describedby={descriptionId}
              disabled={visibility.locatable===false&&visibility.label!=='画布状态尚未就绪'} onClick={()=>queueSearchResult(r.id)}>
              <span>{name}</span><small id={descriptionId}>{[visibility.label,match].filter(Boolean).join(' · ')}</small>
            </button>;
          }
          const grouped=displays.length>1;
          const hits=searchDisplayHits.get(r.id);
          return <SearchRecordGroup key={r.id} name={name} count={displays.length} match={match}>
            {displays.map(({node:display,id:renderId,heading,ordinal:index})=>{
              const layer=searchIndex?.layers.get(display.layerId);
              const location=layer?.name??'图层',ordinal=index?`第 ${index} 处`:undefined;
              const parent=display.mailuoParentDisplayId&&searchIndex?.byId.get(display.mailuoParentDisplayId);
              const branch=parent&&referenceRecordNames.get(parent.entityId);
              const temporary=temporaryLayers.has(display.layerId)&&searchSceneIds?.has(renderId);
              const hidden=!!layer&&!layer.visible&&!temporary;
              const folded=!!foldedDisplays?.has(display.id)&&!searchSceneIds?.has(renderId);
              const state=hidden?'已隐藏':folded?'已折叠':temporary?temporaryLabel:undefined;
              const position=display.position?`（${display.position.x}, ${display.position.y}）`:'';
              const label=(!grouped&&layer?.visible?name:`${name} · ${location}${ordinal?' · '+ordinal:''}${position}${state?' · '+state:''}`)+
                (heading?' · '+heading:'');
              const checked=selectedCanvasRenderIds.has(renderId);
              const available=!!layer&&!canvasTargetChecking&&canLocateDisplay(layer.visible,renderId,display.id);
              const title=heading||(grouped?location:name),hit=hits?.get(renderId);
              const reveal=available&&(hidden||folded);
              const detail=[hit&&hit!==title?hit:null,!grouped&&heading?name:null,title!==location?location:null,
                branch,ordinal,!reveal&&state,!grouped&&match].filter(Boolean).join(' · ');
              return <div className="search-result-display" key={display.id}>
                <button type="button" aria-label={label} aria-description={reveal?'临时查看':undefined} title={label} aria-pressed={checked} disabled={!available} onClick={()=>chooseSearchDisplay(r,display.id,false)}>
                  <span>{title}</span>
                  {(detail||reveal)&&<small>{detail}{reveal&&<span className="search-result-reveal">
                    {detail&&' · '}临时查看 <span aria-hidden="true">›</span>
                  </span>}</small>}
                </button>
                <label><input type="checkbox" aria-label={`多选 ${label}`} disabled={!available} checked={checked} onChange={()=>chooseSearchDisplay(r,display.id,true)}/></label>
              </div>;
            })}</SearchRecordGroup>;
        })}
        {!!otherMatches.size&&<>
          <h3 className="search-section-title">其他读法 · {otherMatches.size}</h3>
          {[...otherMatches].map(([id,targets])=>{
            const name=referenceRecordNames.get(id)??'未命名记录',record=snapshot?.records.get(id);
            return record&&<OtherReadingResult key={id} name={name} targets={targets} hits={searchDisplayHits.get(id)}
              match={searchMatchDetail(record,name)} onChoose={readSearchTarget}
              disabled={!canTravelLayer('reading-selection')||!spatialReady||spatialProjectionPending}/>;
          })}
        </>}
        {!!undisplayedMatches.length&&<>
          <h3 className="search-section-title">项目记录 · 本图未显示 {undisplayedMatches.length}</h3>
          {undisplayedMatches.map(r=>{
            const name=referenceRecordNames.get(r.id)??'未命名记录',descriptionId=`search-visibility-${encodeURIComponent(r.id)}`;
            const match=searchMatchDetail(r,name);
            return <div key={r.id} className="search-result-unplaced">
              <button type="button" aria-label={name} aria-describedby={descriptionId} disabled>
                <span id={descriptionId+'-name'}>{name}</span>{match&&<small>{match}</small>}
                <small id={descriptionId}>当前视图没有此对象的显示，无法定位。</small>
              </button>
              {!previewReading&&!projectReadOnly&&!!authoredConfig?.layers.length&&
                <button type="button" aria-describedby={descriptionId+'-name'} disabled={layerToolsDisabled||!!pendingDraftAction}
                  onClick={()=>openLayerEditor({recordId:r.id})}>在图层中引用</button>}
            </div>;
          })}
        </>}
        </div>}
        {(filterRelations||!!relationResults.length)&&!spatialProjectionPending&&
          <VisibleRelationFinder matches={relationResults} query={search} onChoose={openFinderRelation}/>}
        </div>}
        <div inert={spatialProjectionPending?true:undefined}>
        {!previewReading&&layerNavigationAllowed&&canTravelLayer()&&!(selectedRecord&&!layerEditorOpen&&!copyPanelOpen&&!selectedRelation&&!relationLineChoices.length&&!reveal)&&!!(routes.length||showLayerReturn)&&<div className="authored-route-actions" aria-label="图层导航" role="group">
          {routeOptions.map(({id,node,direction,label})=><button type="button" key={id} className="zoom-chip"
            onClick={()=>followLayerRoute(node,direction)}>
            {label}
          </button>)}
          {showLayerReturn&&<button type="button" className="zoom-chip" onClick={returnToPreviousLayerVisit}>返回上一步</button>}
        </div>}
        </div>
      </div>}
      <div className="dock-topics" role="region" aria-label="研究专题">
        {entryContexts.map(item=><button className="zoom-chip" key={item.context.id} disabled={!spatialReady||!anchorDisplayResolved}
        onClick={()=>openContextFromAnchor(item.context.id)}>进入专题：{item.context.label}{entryContexts.filter(candidate=>candidate.context.label===item.context.label).length>1?` · ${item.context.id}`:''}</button>)}
        {!!entryContexts.length&&!anchorDisplayResolved&&<span className="help">请先在画布中选择要进入的具体显示。</span>}
        {!entryContexts.length&&!semanticConfig?.detailBundles?.length&&<span className="help">此视图还没有可进入的专题。</span>}
        {!!semanticConfig?.detailBundles?.length&&<select className="corpus-topics" aria-label="选择研究专题" value={selected.startsWith('group:')?selected:''} onChange={e=>{if(e.target.value)setSelected(e.target.value);}}>
          <option value="">选择研究专题</option>
          {semanticConfig.detailBundles.map(bundle=><option key={bundle.id} value={'group:'+bundle.id}>{bundle.label}</option>)}
        </select>}
      </div>
      {authoredConfig&&<div className="authoring-layer-dock" role="group" aria-label="当前视图图层">
        <AuthoringLayerList blockedBy={layerActivity} key={viewScopeId} layers={authoredConfig.layers} currentLayerId={authoringLayer?.id??null}
          docked contents={layerContents} selectedNodeDisplayIds={new Set(canvasSelection.flatMap(item=>item.nodeDisplayId?[item.nodeDisplayId]:[]))}
          selectedRelationDisplayId={activeLine?.displayId??selectedWholeDisplay?.id}
          onNode={(id,additive,center)=>{
            const node=authoredConfig.nodeDisplays.find(item=>item.id===id);
            if(node&&ws){
              const renderId=nodeDisplayRenderId(ws.view.id,node.id);
              if(previewReading&&observation==='compare'){compareWith(node.entityId,renderId);return;}
              inspection.reset();
              if(!previewReading)focusLayerForTarget(node.layerId);
              selectCanvasRecord(node.entityId,renderId,additive,{pick:center?'center':'select'});
            }
          }}
          onRelation={openDirectoryRelation} selectionCounts={layerSelectionCounts}
          disabled={previewReading?!canTravelLayer('reading-selection')||spatialProjectionPending||!spatialReady:
            projectReadOnly||projectPreparing||!!canvasCreateDraft||(mode!=='explore'&&mode!=='record'&&mode!=='position')||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal||savingRelation}
          lockSelection={layerEditorOpen}
          draftPending={editorDraftDirty||positionHistoryDraft}
          onSelect={selectAuthoringLayer} onReadLayer={readLayer} onToggleVisibility={setLayerVisibility}
          revealedLayerId={revealedEditingLayer??null}
          focusedDisplayIdsByLayer={scopedDisplays}
          temporaryLayers={temporaryLayers} preview={layerWorkspaceMode==='preview'} onExitTemporary={canExitTemporary?exitTemporaryLayer:undefined}
          onEditLayer={id=>{if(!layerToolsDisabled)openLayerEditor({layerId:id});}}
          onCreateRecord={createRecordOnLayer} createRecordDisabled={layerToolsDisabled||!!pendingDraftAction}
          onReorderLayer={(id,index)=>void reorderAuthoringLayer(id,index)}/>
      </div>}
      {!authoredConfig&&!empty&&<p className="dock-hint">当前视图还没有图层。</p>}
      {hierarchy.grip}
    </aside>
    <main ref={topicCanvas} className="canvas-frame" inert={projectPreparing||relationChoiceBusy||!!participantReview||canvasTypeLocked||spatialProjectionPending?true:undefined} data-projection-pending={spatialProjectionPending?'true':undefined} data-editor-open={mode!=='explore'||layerEditorOpen||stylePanelOpen||nodeStyleOpen} data-picking-relation-role={pickingRelationRole?activeRelationRole:undefined}
      data-creating-node={canvasCreateMode?'true':undefined} data-placing-node={placement?'true':undefined}>
      <div className="canvas-toolbar">
        {authoredConfig&&<div className="canvas-tool-capsule" data-preview={layerWorkspaceMode==='preview'} role="group" aria-label="画布工具">
{layerWorkspaceMode!=='preview'&&<div className="canvas-mode-tools" role="group" aria-label="画布模式">
        <button type="button" aria-pressed={mode==='explore'&&!canvasMoveMode&&!canvasLinkMode&&!canvasCreateMode}
          disabled={!ws||canvasCommitPending||projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal}
          onClick={()=>changeMode('explore')}>选择</button>
        <button type="button" aria-pressed={canvasMoveMode} disabled={canvasCommitPending||restoreWriting||projectReadOnly||projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal}
          onClick={()=>{if(!canvasMoveMode)changeMode('explore',false,()=>setCanvasMoveMode(true));}}>移动</button>
        <button type="button" aria-pressed={canvasLinkMode} disabled={canvasCommitPending||restoreWriting||projectReadOnly||projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal}
          title={pickedOrigin?'从「'+(referenceRecordNames.get(pickedOrigin.recordId)??'未命名节点')+'」连线':undefined}
          onClick={startCanvasLink}>连线{canvasLinkMode&&<span className="canvas-link-step">{canvasLinkStart?' → 选终点':' · 选起点'}</span>}</button>
      </div>}
{!previewReadingPlan&&authoredConfig.layers.length>1&&<button type="button" title="全图预览"
          disabled={restoreWriting||projectPreparing||!!canvasCreateDraft||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||cutPanelOpen||!!reveal||savingRelation}
          onClick={()=>changeMode('explore',false,()=>setPreviewMode(true,'all'))}>全图</button>}
        {previewReadingPlan&&<div className="canvas-mode-tools" role="group" aria-label="阅读范围">
          {hasReadingStack(authoredConfig)&&<ReadingAngles scope={previewReadingPlan.scope} onChange={chooseReadingScope}/>}
          <button type="button" aria-pressed={previewReadingPlan.scope==='space'} title="按作者位置阅读" onClick={()=>chooseReadingScope('space')}>空间</button>
          <ReadingRange scope={previewReadingPlan.scope} total={authoredConfig.nodeDisplays.length} onChange={chooseReadingScope}/>
        </div>}
<button type="button" className="fit-view" disabled={!ws||projectPreparing||!spatialReady} onClick={fitView}>适配视图</button>
{previewReadingPlan&&!layeredSteps&&canReturn&&<div className="canvas-mode-tools reading-steps">
  <ReadingReturn onCanvas destination={returnDestination} onTravel={returnToPreviousLayerVisit}/>
</div>}
{layeredSteps&&<div className="canvas-mode-tools reading-steps" role="group" aria-label="逐层阅读">
  <ReadingStep direction="exit" destination={returnDestination} disabled={!canReturn}
    sharedTarget={!!returnDestination?.renderId&&returnDestination.renderId===nextDestination?.renderId}
    onHighlight={inspection.highlight} onTravel={returnToPreviousLayerVisit}/>
  <ReadingStep direction="enter" destination={nextDestination}
    disabled={!nextNode||!previewTools||!layerNavigationAllowed} onHighlight={inspection.highlight}
    onTravel={()=>nextNode&&followLayerRoute(nextNode,'enter')}/>
</div>}
{layerWorkspaceMode!=='preview'&&<button type="button" aria-label="画布建点" aria-description={autoCanvasCreation?'自动排布':undefined} aria-pressed={canvasCreateMode} disabled={!ws||restoreWriting||projectReadOnly||projectPreparing||layerEditorOpen||stylePanelOpen||nodeStyleOpen||copyPanelOpen||!!reveal||!!canvasCreateDraft}
        onClick={()=>{
          if(canvasCreateMode){exitCanvasCreation();return;}
          const current=latestWorkspace.current;
          try{if(!current)throw Error('工作区尚未准备好。');canvasCreationTarget(current);changeMode('explore',false,()=>{setCanvasCreateMode(true);setNotice('');});}
          catch(error){setNotice(error instanceof Error?error.message:String(error));}
        }}>{autoCanvasCreation?'建点 · 自动排布':'画布建点'}</button>}
        </div>}
        {canvasCreateMode&&!canvasCreateDraft&&<button type="button" className="canvas-create-hint" aria-keyshortcuts="Escape" onClick={exitCanvasCreation}>
          退出建点 <kbd aria-hidden="true">Esc</kbd>
        </button>}
        {activeRelationRole!==null&&relationRolePick&&<div className="canvas-role-pick">
          <span role="status" aria-atomic="true">
            {roleAction(relRoles[activeRelationRole]?.length??0,relationRolePick.max)}{roleLabel(activeRelationRole,relationRolePick.label)}
          </span>
          <button type="button" aria-label="退出画布点选" aria-keyshortcuts="Escape"
            onClick={()=>setActiveRelationRole(null)}>退出点选 <kbd>Esc</kbd></button>
        </div>}
      </div>
      {reveal&&<div className="canvas-reveal-banner" role="status"><span>临时定位：{getName(snapshot?.records.get(reveal.recordId),ws?.presentation)}</span><button type="button" onClick={endReveal}>返回原视图</button><button type="button" className="popup-close" aria-label="关闭临时定位提示" onClick={endReveal}>×</button></div>}
      {ws&&projection?<SpatialWorkspace key={workspaceCacheKey} dormant={empty&&!canvasCreateMode} projectionPending={spatialProjectionPending}
        preparingFirstRecord={empty&&mode==='record'}
        viewScopeId={viewScopeId}
        temporaryNavigation={!!reveal}
        controls={spatialControls}
        onReady={()=>setSpatialReady(true)}
        resolveMacroTarget={context?contextMacroTarget:undefined}
        contextEntryId={entryAnchor||undefined}
        view={renderView??ws.view}
        presentation={ws.presentation}
        organization={reveal?undefined:ws.organization}
        graph={projection}
        authoredProjection={currentSpatialProjection} dragPreview={dragQueue.preview} authoredUnitScale={authoredCanvas.scene?.unitScale}
        authoredRegistry={versionedCanvas.registry}
        authoredNodeStyles={authoredNodeStyles?.value?.styles}
        showNodeContentAction={!detailsOpen||panelPlace==='hidden'}
        contentRecordIds={contentRecordIds}
        recordAppearances={layerWorkspaceMode==='edit'?appearances:undefined}
        onOpenNodeContent={(id,renderId)=>{
          inspection.reset();
          selectCanvasRecord(id,renderId,false,{});
          if(previewReading)showReadingDock('details',true);
          else setInspectorPlace('docked');
        }}
        selectedNodeRenderId={focusedNodeRenderId}
        selectedNodeRenderIds={selectedCanvasRenderIds}
        searchMatchRenderIds={searchMatchRenderIds}
        focusLayerId={canvasLayerId}
        focusContextRenderIds={focusContextRenderIds}
        records={wsSnapshot!.records}
        relations={relationsList}
        roleName={canvasRoleName}
        relationTypeName={relationTypeName}
        selectedId={selected}
        selectedRelationId={selectedRelationId}
        level={projection.level??'overview'}
        semanticZoom={zoom}
        inspectorOpen={false}
        inspectorSide={narrow?'bottom':'right'}
        reducedMotion={reducedMotion}
        displayPick={activePick?.intent}
        onSelect={(id,renderId,additive,center)=>{
          // The first record owns the comparison. Picking another record must
          // not navigate, even if that record is also a reading destination.
          if(previewReading&&observation==='compare'){
            if(id&&renderId)compareWith(id,renderId);
            return;
          }
          inspection.reset();
          selectCanvasRecord(id,renderId,additive,renderId?{pick:center?'center':'select'}:{});
        }}
        placement={placement}
        blankCreation={blankCreation}
        nodeDrag={canvasNodeDrag}
        onSelectRelation={canvasLinkMode?undefined:selectCanvasRelation}
        selectedRelationRenderId={selectedRelationRenderId}
        suppressDoubleSelectNavigation={pickingRelationRole||canvasLinkMode||canvasCreateMode}
        onSemanticZoom={onSpatialZoom}
        onLayerZoomInput={layerNavigationAllowed&&!inspection.panel&&canTravelLayer()?handleSpatialLayerZoomInput:undefined}
        onLevelChange={()=>{/* 层级由投影重新计算，无需额外状态 */}}
        onFallback={()=>setSpatialReady(false)}
        editAttention={editAttention}
        readingContext={canvasContext}
        highlightedRenderId={previewTarget}
        onHighlightDisplay={inspection.fromCanvas}
        onReadingLink={(readingContext||editAttention)&&canTravelLayer('reading-selection')?inspectRoute:undefined}
      />
      :!ws?<div className="loading">{startupError?<div role="alert"><p>无法打开工作区：{startupError}</p><a href={window.location.pathname}>返回项目首页</a></div>:'正在装载知识网络…'}</div>:null}
      {spatialProjectionPending&&(versionedCanvas.refreshing
        ?<div className="spatial-loading spatial-refresh"><progress aria-label="更新图层"/></div>
        :<div className="spatial-loading" role={versionedCanvas.error?'alert':'status'}>{versionedCanvas.error?'图层布局未完成：'+versionedCanvas.error:<progress aria-label="正在更新三维画布"/>}</div>)}
      {authoredCanvas.error&&<div className="spatial-warnings" role="alert">图层布局未完成：{authoredCanvas.error}</div>}
      {authoredNodeStyles?.error&&<div className="spatial-warnings" role="alert">节点样式无法读取：{authoredNodeStyles.error}</div>}
      {selectionDelete&&<section ref={selectionConfirmation} tabIndex={-1} className="graph-deletion-confirm" role="dialog" aria-label="选区删除预览"
        onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){
          event.stopPropagation();cancelSelectionDelete();
        }}}>
        <h2>{selectionDelete.mode==='display'?'仅从图层移除':'删除选中记录'}</h2>
        <div className="graph-deletion-impact">
          {selectionDelete.displayIds.length>1&&<p>选择了 {selectionDelete.displayIds.length} 处显示、{selectionDelete.recordIds.length} 条不同的记录。</p>}
          {selectionDelete.pending?<p>{selectionDelete.pending==='preview'?'正在检查影响…':'正在提交…'}</p>:selectionDelete.displayPreview?<>
            <ul>{selectionDelete.displayPreview.nodes.map(node=><li key={node.id}>{referenceRecordNames.get(node.entityId)??'未命名节点'} · {layerName(node.layerId)}</li>)}</ul>
            <DisplayRemovalSummary impact={selectionDelete.displayPreview} config={authoredConfig} names={referenceRecordNames}/>
            {!!selectionDelete.displayPreview.branches.length&&<ul>{selectionDelete.displayPreview.branches.map(({displayId,branchId,relationId,layerId})=>{
              const display=authoredConfig?.relationDisplays.find(item=>item.id===displayId&&item.relationId===relationId);
              const branch=display?.branches.find(item=>item.id===branchId);
              const semantic=wsSnapshot?.relations.get(relationId)?.mailuoSemantics?.items.find(item=>item.id===branch?.semanticId);
              const name=semantic&&isGrouped(relationId)?relationTypeName(semantic.relationTypeId):relationName(relationId);
              const role=branch?canvasRoleName(relationId,branch.role,branch.semanticId):'找不到原分支';
              return <li key={JSON.stringify([displayId,branchId])}>{name} · {layerName(layerId)} · {role}</li>;
            })}</ul>}
            {!!selectionDelete.displayPreview.transitions.length&&<ul aria-label="将移除的层间对应">{selectionDelete.displayPreview.transitions.map(route=>{const label=(id:string)=>{const node=authoredConfig?.nodeDisplays.find(item=>item.id===id);return node?`${referenceRecordNames.get(node.entityId)??'未命名节点'} · ${layerName(node.layerId)}`:'找不到原显示';};return <li key={route.id}>{label(route.upperNodeDisplayId)} ↔ {label(route.lowerNodeDisplayId)}</li>;})}</ul>}
          </>:selectionDelete.sharedPreview?<>
            <p>将删除 {selectionDelete.recordIds.length} 条记录及其各处显示。已有来源和未删除节点保留。</p>
            <RecordTopicImpact views={availableViews} names={referenceRecordNames}
              previews={[...selectionDelete.sharedPreview.deletions,...selectionDelete.sharedPreview.blockedDeletions]}/>
            {[...selectionDelete.sharedPreview.deletions,...selectionDelete.sharedPreview.blockedDeletions].map((item,index)=><div key={item.recordId+index}>
              <p>{referenceRecordNames.get(item.recordId)??'未命名节点'}：{item.views.reduce((sum,view)=>sum+view.nodes.length,0)} 处显示；{item.relations.filter(relation=>relation.action==='delete').length} 条二元关系删除，{item.relations.filter(relation=>relation.action==='update').length} 条多角色关系更新并可能待补全。</p>
              {item.views.map(view=><p key={view.viewId}>{view.label===view.viewId?'未命名视图':view.label}：{view.nodes.map(node=>node.layerName===node.layerId?'未命名图层':node.layerName).join('、')||'无节点显示'}；{view.branches.length} 条分支、{view.transitionIds.length} 组对应。</p>)}
              {item.relations.map(relation=>{const entity=snapshot?.relations.get(relation.relationId),type=entity&&panelData?.relationTypes.get(entity.typeId);const missing=entity&&type?Object.entries(type.roles).filter(([role,rule])=>(entity.roles[role]??[]).filter(id=>!selectionDelete.recordIds.includes(id)).length<rule.min).map(([role])=>roleLabel(role,type.roles[role]?.label)):[];return <p key={relation.relationId}>{relationName(relation.relationId)}：{relation.action==='delete'?'删除':relation.action==='update'?`更新参与者${missing.length?`，${missing.join('、')}待补全`:''}`:'无法安全判断'}。</p>;})}
              {!!item.citations.length&&<p>移除 {item.citations.length} 条直接引文：{item.citations.map(citation=>deletionCitationSummary(citation.citation,readExchange(ws?.exchangeState)?.sourceVersions,referenceSourceNames)).join('；')}。</p>}
              {!!item.fieldSources.length&&<p>移除资料与文献的关联：{item.fieldSources.map(entry=>`${panelData?.recordTypes.get(snapshot!.records.get(item.recordId)?.typeId??'')?.fields.find(field=>field.id===entry.fieldId)?.label??entry.fieldId}（${entry.sourceIds.map(id=>referenceSourceNames.get(id)??`找不到来源：${id}`).join('、')}）`).join('；')}。</p>}
              {!!item.preservedSources.length&&<p>保留来源：{item.preservedSources.map(source=>referenceSourceNames.get(source.id)??'未命名来源').join('、')}。</p>}
              {!!item.missingSourceIds.length&&<p>找不到来源：{item.missingSourceIds.join('、')}。</p>}
              {item.blockers.map((blocker,n)=><p role="alert" key={n}>{blocker.kind==='field-reference'?'其他节点或关系的必填字段仍引用该节点。':blocker.kind==='resource-reference'?'研究语境或其他资料仍有引用。':blocker.kind==='opaque-resource'?'扩展数据中仍有无法安全处理的引用。':'关联数据存在无法安全处理的引用或角色约束。'}</p>)}
            </div>)}
            {!selectionDelete.sharedPreview.canCommit&&<p role="alert">关联数据阻止整批删除；没有内容被修改。</p>}
          </>:null}
          {selectionDelete.error&&<p role="alert">{selectionDelete.error}</p>}
        </div>
        <div>{!selectionDelete.pending&&!selectionDelete.error&&(selectionDelete.displayPreview||selectionDelete.sharedPreview?.canCommit)&&<EditButton type="button" className="zoom-chip destructive-action" onAction={()=>confirmSelectionDelete()}>确认{selectionDelete.mode==='display'?'移除显示':'删除节点'}</EditButton>}{' '}
          <button type="button" className="zoom-chip" disabled={selectionDelete.pending==='commit'} onClick={cancelSelectionDelete}>取消</button></div>
      </section>}
      {deletePrompt&&<section ref={deletionConfirmation} tabIndex={-1} className="graph-deletion-confirm" aria-label="删除确认"
        onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){
          event.stopPropagation();if(!deleteBusy)setDeletePrompt(undefined);
        }}}>
        <h2>删除「{deletePrompt.label}」</h2>
        <div className="graph-deletion-impact">
          {deletePrompt.pending?<p>正在准备删除影响预览…</p>:deletePrompt.relationPreview?<>
            <p>删除共享关系及其全部显示；参与节点和已有来源保留，删除后可以撤销。</p>
            <p>将移除 {deletePrompt.relationPreview.displays.length} 处关系显示和 {deletePrompt.relationPreview.citationIds.length} 条直接引文。</p>
            <ul>{deletePrompt.relationPreview.displays.map(display=>{const target=ws?.viewEditors.find(editor=>editor.view.id===display.viewId)?.view,inspected=target&&inspectAuthoredDisplay(target);return <li key={JSON.stringify([display.viewId,display.displayId])}>{typeof target?.label==='string'?target.label:'未命名视图'} / {inspected?.status==='authored'?inspected.config.layers.find(layer=>layer.id===display.layerId)?.name??'未命名图层':'未命名图层'} · {display.branchIds.length} 条分支</li>;})}</ul>
            {!!deletePrompt.relationPreview.citationIds.length&&<ul aria-label="将移除的直接引文">{deletePrompt.relationPreview.citationIds.map(id=>{const citations=readExchange(ws?.exchangeState)?.citations;const citation=Array.isArray(citations)?citations.find(item=>item&&typeof item==='object'&&(item as {id?:unknown}).id===id):undefined;return <li key={id}>{deletionCitationSummary(citation,readExchange(ws?.exchangeState)?.sourceVersions,referenceSourceNames)}</li>;})}</ul>}
            {!!deletePrompt.relationPreview.preservedSourceIds.length&&<p>保留来源：{deletePrompt.relationPreview.preservedSourceIds.map(id=>referenceSourceNames.get(id)??'未命名来源').join('、')}</p>}
            {!!deletePrompt.relationPreview.missingSourceIds.length&&<p>找不到来源：{deletePrompt.relationPreview.missingSourceIds.join('、')}</p>}
          </>:deletePrompt.preview?<>
            <p>将删除这条记录及其 {deletePrompt.preview.views.reduce((sum,view)=>sum+view.nodes.length,0)} 处显示。已有来源保留，删除后可以撤销。</p>
            <RecordTopicImpact views={availableViews} names={referenceRecordNames} previews={[deletePrompt.preview]}/>
            <RecordRelationImpact preview={deletePrompt.preview} details={deletePrompt.relationDetails} names={deletePrompt.names?.records}/>
            <p>受影响图层：{deletePrompt.preview.views.flatMap(view=>[...view.nodes,...view.branches].map(item=>`${view.label===view.viewId?'未命名视图':view.label} / ${item.layerName===item.layerId?'未命名图层':item.layerName}`)).filter((item,index,all)=>all.indexOf(item)===index).join('、')||'无'}</p>
            {!!deletePrompt.preview.preservedSources.length&&<p>保留来源：{deletePrompt.preview.preservedSources.map(source=>deletePrompt.names?.sources[source.id]??'找不到原来源').join('、')}</p>}
            {!!deletePrompt.preview.fieldSources.length&&<p>将移除资料与文献的关联：{deletePrompt.preview.fieldSources.map(entry=>`${panelData?.recordTypes.get(snapshot!.records.get(deletePrompt.preview!.recordId)?.typeId??'')?.fields.find(field=>field.id===entry.fieldId)?.label??entry.fieldId}（${entry.sourceIds.map(id=>referenceSourceNames.get(id)??`找不到来源：${id}`).join('、')}）`).join('；')}；文献保留。</p>}
            {!!deletePrompt.preview.missingSourceIds.length&&<p>找不到来源：{deletePrompt.preview.missingSourceIds.join('、')}</p>}
            {!!deletePrompt.preview.citations.length&&<><p>将移除 {deletePrompt.preview.citations.length} 条直接引文：</p><ul>{deletePrompt.preview.citations.map(citation=><li key={citation.citationId}>
              {citation.target.kind==='record'?'节点':'关系'}「{citation.target.kind==='record'?deletePrompt.names?.records[citation.target.id]??'找不到原节点':deletePrompt.names?.relations[citation.target.id]??'找不到原关系'}」 · {deletionCitationSummary(citation.citation,readExchange(ws?.exchangeState)?.sourceVersions,new Map(Object.entries(deletePrompt.names?.sources??{})))}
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
        <div>{!deletePrompt.error&&!deletePrompt.pending&&<EditButton type="button" className="zoom-chip destructive-action" disabled={deleteBusy} onAction={()=>confirmDeletion()}>确认删除</EditButton>}{' '}
        <button type="button" className="zoom-chip" disabled={deleteBusy} onClick={()=>setDeletePrompt(undefined)}>{deletePrompt.error?'关闭':'取消'}</button></div>
      </section>}
      {empty?<section className="empty-workspace" aria-label={emptyTitle}>
        <h1>{emptyTitle}</h1>
        <div className="empty-workspace-actions empty-workspace-create">
          <button className="primary" aria-pressed={mode==='record'} disabled={projectReadOnly||projectPreparing||layerHistoryDraft||stylePanelOpen||nodeStyleOpen||copyPanelOpen} onClick={()=>changeMode('record',false,()=>firstNodeName.current?.focus())}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M2 8h12"/></svg>
            {types.length>0?'创建首条记录':'新建节点'}</button>
          {mode==='explore'&&!projectReadOnly&&topicTools.emptyOutlineButton}
          {!projectReadOnly&&<button type="button" className="zoom-chip" aria-pressed={mode==='source'} disabled={layerToolsDisabled}
            title="选择 TXT、Markdown 文件或粘贴原文" aria-description="选择 TXT、Markdown 文件或粘贴原文"
            onClick={()=>changeMode('source',false,()=>{
              const form=sourceComposer.current;
              if(form){form.open=true;form.scrollIntoView({block:'nearest'});}
            })}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h6l4 4v9H3zM9 2v4h4M6 9h4M6 12h3"/></svg>
            添加资料 <span className="source-formats" aria-hidden="true"><span>粘贴文本</span> · <span>TXT / MD</span></span></button>}
          {mode==='explore'&&!projectReadOnly&&topicTools.pasteAction}
        </div>
        {extract&&workspaceCitations?.evidence&&!projectReadOnly&&(mode==='explore'||mode==='source'&&!editingSource)&&
          <StartFromSource key={newSourceOpen??draftSession} snapshot={workspaceCitations.evidence}
            recent={newSourceOpen} sourceTitle={id=>referenceSourceNames.get(id)??'未命名来源'}
            disabled={extract.disabled} open={extract.open}/>}
        <div className="empty-workspace-actions empty-workspace-files">
          {!types.length&&<button className="zoom-chip" disabled={projectReadOnly} onClick={()=>editTypes('record')}>新建记录类型</button>}
          <button className="zoom-chip" onClick={()=>chooseImport(false)}>导入类型或工作区</button>
        </div>
      </section>:semanticConfig&&<div className="atlas-heading"><h1>知识的形成与传递</h1></div>}
      <CanvasCreationHandoff key={viewScopeId} handle={creationHandoff} canvas={spatialControls}/>
      {canvasCreateDraft&&ws&&<CanvasCreationSession canvas={spatialControls} handoff={creationHandoff} initial={canvasCreateDraft} handle={creationSession}
        session={draftSession} viewId={ws.view.id} inputChannel={canvasInputs.current} onDraftInput={touchEditorDraft}
        pendingOutcome={historyOutcome?.session===draftSession} confirmed={canvasCreateConfirmed}
        revision={()=>projectService.historyState()?.revision} onCommit={commitCanvasNode}
        onReset={()=>setCanvasCreateConfirmed(false)} onEmpty={()=>setCanvasCreateDraft(undefined)}/>}
      <div className="topic-host" ref={setTopicHost}/>
    </main>
    <aside {...inspector.props} id="properties-dock" className="properties-dock" data-covered={!!visibleDock||undefined} aria-label={mode==='explore'?'属性':'研究编辑器'} data-editing={mode!=='explore'||layerEditorOpen} hidden={!detailsOpen||panelPlace==='hidden'||replacingPanel} inert={projectPreparing||relationChoiceBusy||!!participantReview||canvasTypeLocked?true:undefined}>
      {inspector.handle}
      {canvasLinkMode&&<div className="canvas-link-status" role="group" aria-label="连线工具" inert={spatialProjectionPending||undefined}>
        <div className="canvas-link-status__text" role="status">
          {canvasLinkStart&&<strong className="canvas-link-status__origin" title={canvasLinkStart.name}>起点：{canvasLinkStart.name}</strong>}
          <span>{canvasCommitPending||relationChoiceBusy?'正在处理连线…':canvasTargetChecking||canvasTypeBusy?'正在核对端点…':
            canvasTypeChoice||relationChoice?.canvas?'请完成关系选择。':canvasLinkRetry?'请重试或另选终点。':
            canvasLinkStart?'请在画布或搜索结果中选择终点。':'请选择起点。'}</span>
        </div>
        <div className="canvas-link-status__actions">
          {canvasLinkStart&&<button type="button" className="zoom-chip" disabled={canvasCommitPending||relationChoiceBusy} aria-label="取消起点（继续连线）" onClick={()=>resetCanvasLink(false)}>取消起点</button>}
          <button type="button" className="zoom-chip" disabled={canvasCommitPending||relationChoiceBusy} onClick={()=>resetCanvasLink(true)}>退出连线</button>
        </div>
        {canvasLinkRetry&&<div className="canvas-link-status__retry">
          <span role="alert">{canvasLinkRetry.error}</span>
          <button type="button" disabled={canvasTargetChecking} onClick={retryCanvasLink}>重试连线</button>
          <button type="button" onClick={()=>{setCanvasLinkRetry(undefined);setCanvasLinkReveal(undefined);setNotice('');}}>取消终点</button>
        </div>}
      </div>}
      {!previewReading&&!singleReader&&<header className="properties-head">
        <div className="properties-head__identity">
          <strong>{layerEditorOpen?'图层编辑':mode==='explore'?'属性':mode==='schema'?(typeTarget==='record'?'记录类型':'关系类型'):mode==='record'?(recordDraftTarget?'编辑记录':firstNodeForm?'新建节点':'新建记录'):mode==='relation'?(editingRelation?'编辑关系':'建立关系'):mode==='context'?'研究语境':mode==='position'?'移动节点':'资料来源'}</strong>
          {mode==='explore'&&selectedRelation&&<span>{relationName(selectedRelation.id,pinned)} · 关系</span>}
          {selectedRecord&&mode!=='relation'&&!(mode==='explore'&&selectedRelation)&&<span>{selectionTitle||'未命名记录'} · {panelData?.recordTypes.get(selectedRecord.typeId)?.label??'记录'}</span>}
          {mode==='explore'&&!selectedRelation&&!selectedRecord&&authoringLayer&&<span>{authoringLayer.name} · 图层</span>}
        </div>
        {semanticInspector?<span ref={setSemanticEditHost}/>:<div className="properties-tabs" role="tablist" aria-label="属性视图">
          <button type="button" role="tab" aria-selected={mode==='explore'&&!layerEditorOpen} disabled={savingRelation} onClick={()=>{if(layerEditorOpen)setLayerEditor(undefined);else changeMode('explore');}}>查看</button>
          <button type="button" role="tab" aria-selected={mode!=='explore'||layerEditorOpen} disabled={savingRelation||!layerEditorOpen&&!selectedRecord&&!selectedRelation} onClick={()=>{if(layerEditorOpen)return;if(selectedRelation){showRelation(selectedRelation.id);changeMode('relation');}else editSelected();}}>编辑</button>
        </div>}
        {((mode!=='explore')||layerEditorOpen)&&<button type="button" className="popup-close" aria-label="关闭编辑面板" disabled={savingRelation} onClick={event=>{
          if(layerEditorOpen){setLayerEditor(undefined);return;}
          const closing=event.currentTarget;
          const returnToTopic=mode==='record'&&canvasSelection.length===1&&!restoringContext.current;
          changeMode('explore',false,returnToTopic?()=>{
            if(document.activeElement===closing||document.activeElement===document.body)focusTopicCanvas();
          }:undefined);
        }}>×</button>}
      </header>}
      {mode==='explore'&&!layerEditorOpen&&<>
      {!empty&&!selectedRecord&&!selectedRelation&&mode==='explore'&&layerWorkspaceMode==='edit'&&topicTools.pasteAction}
      {!selectedRelation&&!selectedRecord&&!relationLineChoices.length&&(authoringLayer?<section className="layer-properties">
        <h2>{authoringLayer.name}</h2>
        <dl>
          <div><dt>可见性</dt><dd>{authoringLayer.visible?'显示':temporaryLayers.has(authoringLayer.id)?temporaryLabel:'隐藏'}</dd></div>
          <div><dt>本层节点显示</dt><dd>{layerContents.get(authoringLayer.id)?.nodes.length??0}</dd></div>
          <div><dt>本层关系显示</dt><dd>{layerContents.get(authoringLayer.id)?.relations.length??0}</dd></div>
          {layerRelationSummary&&<div><dt>当前画布</dt><dd>{layerRelationSummary}</dd></div>}
        </dl>
        {!previewReading&&<button type="button" className="zoom-chip" disabled={projectReadOnly||projectPreparing||restoreWriting||!!canvasCreateDraft||!!reveal} onClick={()=>openLayerEditor()}>编辑图层属性</button>}
      </section>:<div className="empty-properties"><span aria-hidden="true">◇</span><p>选择节点或关系以查看属性。</p></div>)}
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
        {activeLine&&!isGrouped(selectedRelation.id)&&<section className="relation-line-scope" aria-label="当前关系线" key={activeLine.renderId}>
          {activeLine.partial&&<p role="status">本层显示部分角色：{activeLine.partial.missing.length?`未显示 ${activeLine.partial.missing.map(item=>`${nameOfRole(selectedRelation.id,item.role)}：${referenceRecordNames.get(item.participantId)??'找不到原记录'}`).join('、')}`:'参与者显示不完整'}。可通过引用已有关系补充显示。</p>}
          <dl>
            <div><dt>图层</dt><dd>{layerName(activeLine.layerId)}</dd></div>
            {!previewReading&&<><div><dt>角色</dt><dd>{nameOfRole(selectedRelation.id,activeLine.role)}</dd></div>
            <div><dt>参与者</dt><dd>{referenceRecordNames.get(activeLine.participantId)??'找不到原记录'}</dd></div></>}
          </dl>
          {!previewReading&&<details>
            <summary>技术信息</summary>
            <dl>
              <div><dt>显示 ID</dt><dd>{activeLine.displayId}</dd></div>
              <div><dt>分支 ID</dt><dd>{activeLine.branchId}</dd></div>
              <div><dt>关系 ID</dt><dd>{selectedRelation.id}</dd></div>
            </dl>
          </details>}
        </section>}
        {selectedWholeDisplay&&!selectedWholeDisplay.branches.length&&<section className="relation-line-scope" aria-label="当前关系显示">
          <p role="status">{Object.values(selectedRelation.roles).some(ids=>ids.length>0)?'部分关系：当前没有可见分支。':'当前关系没有参与者和可见分支。'}{Object.entries(selectedRelation.roles).flatMap(([role,ids])=>ids.map(id=>`${nameOfRole(selectedRelation.id,role)}：${referenceRecordNames.get(id)??'找不到原记录'}`)).join('、')}。可在图层编辑器管理此处显示，或引用已有关系。</p>
          <dl><div><dt>图层</dt><dd>{layerName(selectedWholeDisplay.layerId)}</dd></div><div><dt>显示 ID</dt><dd>{selectedWholeDisplay.id}</dd></div></dl>
        </section>}
        {appearance&&(directPair(selectedRelation)||isGrouped(selectedRelation.id))&&!projectReadOnly&&!reveal&&layerWorkspaceMode==='edit'&&!stylePanelOpen&&!nodeStyleOpen&&!savingRelation&&
          <DisplaySemantics key={JSON.stringify([viewScopeId,appearance.id])} display={appearance} layerName={layerName(appearance.layerId)}
            relation={selectedRelation} types={relationTypes} name={id=>referenceRecordNames.get(id)??'未命名节点'} save={saveAppearance}/>}
        {relationDetails(selectedRelation,semanticEditHost)}
        {!projectReadOnly&&!reveal&&layerWorkspaceMode!=='preview'&&<div className="relation-edit-actions">
          {lineStyleTarget&&!isGrouped(selectedRelation.id)&&<button type="button" className="zoom-chip" disabled={stylePanelOpen||nodeStyleOpen||mode!=='explore'||layerEditorOpen}
            onClick={()=>setStylePanelOpen(true)}>编辑线条样式</button>}
          {activeLine&&!isGrouped(selectedRelation.id)&&<button type="button" className="zoom-chip" onClick={()=>setRemovingBranch(activeLine.renderId)}>移除此分支</button>}
          <button type="button" className="zoom-chip destructive-action" onClick={()=>optionallyDelete({
            type:'relation.delete',id:selectedRelation.id,expectedRevision:selectedRelation.revision??0,
          },relationName(selectedRelation.id))}>{isGrouped(selectedRelation.id)?'删除整条关系及所有判断':'删除共享关系'}</button>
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
        {workspaceCitations?.evidence&&(!previewReading||[...workspaceCitations.evidence.citations.values()].some(c=>
          c.target.kind==='relation'&&c.target.id===selectedRelation.id))&&<CitationEvidence key={selectedRelation.id} relation={selectedRelation} snapshot={workspaceCitations.evidence}
          sourceTitle={id=>referenceSourceNames.get(id)??'找不到原来源'}
          linked={relationEvidenceSummary(selectedRelation).evidence.sourceIds} {...citationActions}/>}
      </div>}
      {readingRecord&&
        <section className="record-selection-actions" aria-label="选中节点操作">
          {singleReader&&activeRoute&&<ReadingConnection route={activeRoute} originId={selectedRecord.id}
            origin={selectionTitle||'未命名记录'} destination={activeRoute.label.slice(activeRoute.prefix.length)}
            snapshot={snapshot} types={relationTypes} contexts={ws.contexts??[]} presentation={ws.presentation}
            citations={workspaceCitations?.evidence} citationError={!!workspaceCitations?.error}
            roleName={nameOfRole} recordName={id=>referenceRecordNames.get(id)??'找不到原记录'}
            sourceName={id=>referenceSourceNames.get(id)??'找不到原来源'}
            onBack={inspection.close} onTravel={()=>followLayerRoute(activeRoute.node,activeRoute.direction)}
            onFocus={locateParticipant}/>}
          {singleReader&&observation&&authoredConfig&&<ReadingObservations mode={observation} record={selectedRecord}
            partner={partner?.recordId} comparisonBody={comparisonBody} layerId={selectedNodeDisplay?.layerId} onWrite={readerWrite} onRelation={openDirectoryRelation}
            onCompare={(id,display)=>compareWith(id,nodeDisplayRenderId(ws.view.id,display))}
            onChangePartner={()=>inspection.open({kind:'compare'})}
            snapshot={snapshot} config={authoredConfig} schema={panelData!.schema}
            presentation={ws.presentation} contexts={ws.contexts??[]} citations={workspaceCitations?.evidence}
            labelField={ws.presentation.fieldRoles.label} dateField={ws.presentation.fieldRoles.date}
            recordName={id=>referenceRecordNames.get(id)??'未命名记录'} sourceName={id=>referenceSourceNames.get(id)??'未命名来源'}
            onClose={inspection.close} onHighlight={id=>inspection.highlight(id&&nodeDisplayRenderId(ws.view.id,id))}
            onLocate={locateObservation}/>}
          {singleReader&&<RecordReading shared={layerWorkspaceMode==='edit'&&selectedAppearances>1?
            {count:selectedAppearances,viewId:ws.view.id,views:availableViews,locate:canTravelLayer()?locateSharedRecord:undefined}:undefined}
            writer={writer} onWrite={readerWrite} citations={workspaceCitations?.evidence} citationActions={citationActions} hidden={!!activeRoute||!!observation} record={selectedRecord} type={panelData!.recordTypes.get(selectedRecord.typeId)} snapshot={snapshot}
            review={{field:ws.presentation.fieldRoles.evidenceStatus,label:evidenceStatusLabel(selectedRecord.fields[ws.presentation.fieldRoles.evidenceStatus],ws.presentation)}}
            title={readingTitle||'未命名记录'} displayId={selectedNodeDisplay?.nodeDisplayId}
            layer={selectedNodeDisplay&&layerName(selectedNodeDisplay.layerId)}
            visibility={layerWorkspaceMode==='edit'&&selectedNodeDisplay&&temporaryLayers.has(selectedNodeDisplay.layerId)?temporaryLabel:undefined}
            labelField={ws.presentation.fieldRoles.label} dateField={ws.presentation.fieldRoles.date}
            recordName={id=>referenceRecordNames.get(id)??'找不到记录'} sourceName={id=>referenceSourceNames.get(id)??'未命名来源'}
            back={!historyInBar&&canReturn&&<ReadingReturn destination={returnDestination} onTravel={returnToPreviousLayerVisit}/>}
            expanded={previewReading&&selectedNodeRenderId?expandedSummary===selectedNodeRenderId:undefined}
            onExpand={previewReading&&selectedNodeRenderId?open=>setExpandedSummary(open?selectedNodeRenderId:undefined):undefined}
            history={previewTools&&readingHistory}
            location={showTopicActions&&!reveal&&topicTools.location}
            structure={showTopicActions&&authoredConfig&&topicTools.structureActions(
              <button type="button" className="topic-rename" aria-label="重命名" title="重命名（F2）" aria-keyshortcuts="F2"
                disabled={!canvasEdits.rename} onClick={canvasEdits.rename}>重命名 <kbd>F2</kbd></button>
            )}
            tools={previewTools&&<>
              <button type="button" onClick={e=>inspection.open({kind:'compare'},e.currentTarget)}>比较</button>
              <button type="button" onClick={e=>inspection.open({kind:'time'},e.currentTarget)}>时间</button>
              {!projectReadOnly&&<button type="button" className="transfer-edit" onClick={()=>editSelected(true)}>转到编辑</button>}
            </>}
            onEdit={!projectReadOnly&&layerWorkspaceMode!=='preview'?()=>editSelected():undefined}
            navigation={<>
              {previewTools&&<ReadingLocations key={selectedNodeRenderId} locations={otherLocations(readerViews,ws.view.id)}
                onTravel={item=>readInView(item.viewId,item.node.id)}/>}
              {canTravelLayer()&&routeOptions.length>0&&<ReadingDestinations options={routeOptions} onTravel={followLayerRoute} currentRecordId={selectedRecord.id}
                source={previewReading&&selectedNodeDisplay?{view:ws.view,snapshot,displayId:selectedNodeDisplay.nodeDisplayId,
                  labelField:ws.presentation.fieldRoles.label}:undefined}
              active={inspection.active} onHighlight={inspection.highlight} onInspect={inspectRoute}/>}
            </>}/>}
          {showTopicActions&&topicTools.tools}
          {projectReadOnly||layerWorkspaceMode==='preview'||activeRoute?null:
          canvasSelection.length>1?<>
          <strong>已选择 {selectionSize} 个节点</strong><span>{canvasSelection.length} 处显示 · {selectionSize} 条记录</span>
          {authoredConfig&&<button type="button" className="zoom-chip" disabled={!!fusionSelection} onClick={()=>void (async()=>{
            const items=structuredClone(canvasSelectionRef.current),session=draftSession,viewId=ws?.view.id;
            await liveQueue.current;
            if(!viewId||session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||!sameValue(items,canvasSelectionRef.current)){setNotice('项目、视图或选择已变化，请重新选择。');return;}
            if(hasContextRestoreDraft(session)||hasBatchPositionDraft){setNotice('请先处理尚未生效的输入。');return;}
            if(!captureFusionSelection(items,session,viewId)){setNotice('请选择同一图层中两个不同对象的具体显示。');return;}
          })()}>比较并融合</button>}
          {displayActions}
          {removeDisplay}
          {canPositionBatch&&<button type="button" className="zoom-chip" aria-expanded={batchPositionOpen}
            aria-controls={batchPositionOpen?'batch-position-editor':undefined}
            onClick={()=>setBatchPositionOpen(value=>!value)}>移动选中节点</button>}
          {authoredConfig&&<button type="button" className="zoom-chip destructive-action" onClick={()=>void previewSelectionDelete('shared')}>删除选中记录</button>}
      {batchPositionOpen&&<section className="dock-subsection batch-position-editor" id="batch-position-editor"
        aria-label="批量移动节点" inert={projectPreparing||relationChoiceBusy||!!participantReview?true:undefined}>
        {(['x','y'] as const).map(axis=>{const state=ws&&batchPositionDrafts.current.state(batchPositionDraftKey(draftSession,ws.view.id,canvasSelection,axis)),invalid=state==='failed'||state==='unknown';return <label className="field" key={axis}>{axis==='x'?'水平位移':'垂直位移'}<input type="text" inputMode="decimal" placeholder="0" value={axis==='x'?batchOffsetX:batchOffsetY} aria-invalid={invalid||undefined}
          onFocus={()=>beginBatchPosition(axis)} onBlur={()=>{const group=batchPositionGroup.current;if(group?.axis===axis)finishBatchPosition(group);}}
          onCompositionStart={()=>{if(batchPositionGroup.current?.axis===axis)batchPositionGroup.current.composing=true;}}
          onCompositionEnd={event=>{if(batchPositionGroup.current?.axis===axis)batchPositionGroup.current.composing=false;queueBatchPosition(axis,event.currentTarget.value);}}
          onChange={event=>queueBatchPosition(axis,event.target.value)} onKeyDown={event=>{if(isSubmitEnter(event,batchPositionGroup.current?.composing??false)){event.preventDefault();event.stopPropagation();const input=batchPositionDrafts.current.receipt(batchPositionDraftKey(draftSession,ws!.view.id,canvasSelection,axis));if(input)queueBatchPosition(axis,event.currentTarget.value,input);}}}/>{invalid&&<span>输入未生效，请检查或重新选择。</span>}</label>;})}
      </section>}
      {selectedRecord&&mode==='explore'&&!projectReadOnly&&!layerEditorOpen&&!copyPanelOpen&&!selectedRelation&&!relationLineChoices.length&&!reveal&&canvasSelection.length>1&&!!search.trim()&&!!shownBatchOptions.length&&<section className="dock-subsection search-batch-editor" aria-label="批量字段编辑" inert={projectPreparing||relationChoiceBusy||!!participantReview?true:undefined} onKeyDownCapture={event=>{const target=event.target;if(!ws||!selectedBatchOptions.length||!(target instanceof HTMLInputElement||target instanceof HTMLTextAreaElement)||target.id!==`field-${selectedBatchOptions[0]!.field.id}`||!isSubmitEnter(event,!!searchBatchGroup.current?.composing,target instanceof HTMLTextAreaElement))return;const input=invalidSearchBatchValues.current.receipt(batchDraftKey(draftSession,ws.view.id,selectedBatchOptions));if(input){event.preventDefault();event.stopPropagation();queueSearchBatch(selectedBatchOptions,target.value,false,undefined,input);}}}>
        <h3>批量字段编辑</h3><strong>选择要编辑的命中字段</strong>
        {shownBatchOptions.map(option=><label className="search-batch-choice" key={option.key}><input type="checkbox" checked={batchFieldKeys.includes(option.key)} onChange={event=>{
          const checked=event.target.checked,session=draftSession,query=search,viewId=ws?.view.id;
          const apply=()=>{if(session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==viewId||currentSearch.current!==query)return;
            setActiveBatch(undefined);searchBatchGroup.current=undefined;setBatchFieldKeys(previous=>checked?[...new Set([...previous,option.key])]:previous.filter(key=>key!==option.key));};
          if(livePending)void liveQueue.current.then(apply);else apply();
        }}/>{visibleTypeName(option.typeId)} · {visibleFieldName(option.typeId,option.field)} · {option.recordIds.map(id=>referenceRecordNames.get(id)??'未命名对象').join('、')}</label>)}
        {!!selectedBatchOptions.length&&!batchCompatible&&<p role="status">请选择数据类型相同的字段组。</p>}
        {batchCompatible&&<><p>{listBatch?'所选对象的来源：':batchMixed?'多个原值；输入后替换所选对象的值。':`将编辑 ${new Set(selectedBatchOptions.flatMap(option=>option.recordIds)).size} 个对象。`}</p>{invalidBatchValue!==undefined&&<p role="status">保留了尚未生效的输入，请修改后重试。</p>}
          {listBatch?invalidListBatch?<p role="alert">来源列表格式无效，请先检查所选对象。</p>:<>
            <ul>{[...listSources].map(([sourceId,affected])=><li key={sourceId}>{listSourceLabel(sourceId)} · {Array.from(affected).join('、')}{' '}
              <button type="button" className="zoom-chip" aria-label={`从选中对象移除${listSourceLabel(sourceId)}`} onClick={()=>queueSearchBatch(selectedBatchOptions,sourceId,true,{kind:'remove',sourceId})}>移除</button></li>)}</ul>
            <ReferenceSelect label={`添加${visibleFieldName(selectedBatchOptions[0]!.typeId,selectedBatchOptions[0]!.field)}`} value="" options={referencesFor(selectedBatchOptions[0]!.field)??[]} placeholder="选择来源" onChange={sourceId=>{if(sourceId)queueSearchBatch(selectedBatchOptions,sourceId,true,{kind:'add',sourceId});}}/>
          </>:<FieldInput field={{...selectedBatchOptions[0]!.field,label:visibleFieldName(selectedBatchOptions[0]!.typeId,selectedBatchOptions[0]!.field)}} references={referencesFor(selectedBatchOptions[0]!.field)} batch live mixed={!activeBatch&&batchMixed}
            value={activeBatch?batchFieldRaw:invalidBatchValue??(batchMixed?(selectedBatchOptions[0]!.field.dataType==='source-reference-list'?'[]':''):fieldText(batchValues[0]))}
            onFocus={()=>{beginSearchBatch(selectedBatchOptions);setBatchFieldRaw(invalidBatchValue??(batchMixed?'':fieldText(batchValues[0])));}}
            onBlur={()=>{const group=searchBatchGroup.current;if(group)finishSearchBatch(group);}}
            onCompositionStart={()=>{if(searchBatchGroup.current)searchBatchGroup.current.composing=true;}}
            onCompositionEnd={value=>{if(searchBatchGroup.current)searchBatchGroup.current.composing=false;queueSearchBatch(selectedBatchOptions,value);}}
            onChange={value=>queueSearchBatch(selectedBatchOptions,value,['boolean','enum','record-reference','source-reference'].includes(selectedBatchOptions[0]!.field.dataType)||!!selectedBatchOptions[0]!.field.validation?.choices)}/>}</>}
      </section>}
          </>:<>
          {displayActions}
          <div className="display-commands">
            {authoredConfig?(selectedNodeDisplay?<button type="button" className="zoom-chip" onClick={()=>{
              setPositionDisplayId(selectedNodeDisplay.nodeDisplayId);changeMode('position');
            }}>调整位置</button>:<small>点选画布中要移动的节点显示。</small>):
              !semanticConfig?<button type="button" className="zoom-chip" onClick={()=>changeMode('position')}>移动节点</button>:
              context&&<button type="button" className="zoom-chip" onClick={()=>changeMode('context')}>专题布局</button>}
            {selectedStyleNode&&<button type="button" className="zoom-chip" disabled={stylePanelOpen||nodeStyleOpen}
              onClick={()=>setNodeStyleOpen(true)}>编辑节点样式</button>}
          </div>
          <div className="display-commands display-removals">
            {removeDisplay}
            <button type="button" className="zoom-chip destructive-action" onClick={()=>optionallyDelete({
              type:'record.delete',id:selectedRecord.id,expectedRevision:selectedRecord.revision??0,
            },selectedName||selectedRecord.id)}>
              <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 7v4M9 7v4"/></svg>
              {selectedAppearances>1?'删除共享记录':'删除记录'}</button>
          </div>
          {similarGroups.map(group=>group.displays.length===1?<button type="button" className="zoom-chip similar-record" disabled={!!fusionSelection} key={group.id} onClick={()=>void chooseSimilarDisplay(group.displays[0]!)}>可能相似：{authoredNodeDisplayName(group.displays[0]!,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名对象')}</button>:<details className="similar-record" key={group.id}><summary>可能相似：{referenceRecordNames.get(group.id)??'未命名对象'}</summary>{group.displays.map(node=><button type="button" className="zoom-chip similar-record" disabled={!!fusionSelection} key={node.id} onClick={()=>void chooseSimilarDisplay(node)}>{authoredNodeDisplayName(node,authoredConfig!.nodeDisplays,id=>referenceRecordNames.get(id)??'未命名对象')}</button>)}</details>)}
          </>}
        </section>}
      </>}
      {layerEditorOpen&&ws&&snapshot&&projection&&(authoredView?.status!=='absent'||initialLayerPreview?.scope===viewScopeId)&&<AuthoredLayerEditor key={viewScopeId} view={ws.view} snapshot={snapshot} projection={projection} initialDisplay={initialLayerPreview?.config} initialLayerId={authoringLayer?.id}
      focusReference={layerEditor?.focusReference} focusNewLayerName={layerEditor?.focusName} initialRecordId={layerEditor?.recordId} onAction={(action,initial)=>commitLayerAction(action,initial,ws.view.id,draftSession,ws)}
      onPreviewRemoval={async (id,config)=>{const result=await projectService.previewViewAction({kind:'remove-layer',viewId:ws.view.id,layerId:id,config});if(!result.removal)throw Error('无法预览图层删除');return {blockers:result.blockers??[],removal:result.removal};}}
      nameDrafts={invalidLayerNames.current} nameDraftKey={id=>JSON.stringify([draftSession,ws.view.id,id])}
      positionDrafts={invalidPositionValues.current} positionDraftKey={display=>JSON.stringify([draftSession,ws.view.id,display.entityId,display.id])}
      onPosition={(display,position,group,cancel,axis,input)=>queuePosition(position,group,cancel,ws.view.id,display.entityId,display.id,axis,input)}
      onUnfix={display=>queueViewEdit({viewId:ws.view.id,operations:[{type:'view.edit',viewId:ws.view.id,operations:[{type:'node-displays.position',layerId:display.layerId,items:[{id:display.id,position:null}]}]}]})}
      onReorderLayer={(layerId,index)=>queueViewEdit({viewId:ws.view.id,operations:[{type:'view.edit',viewId:ws.view.id,operations:[{type:'layer.move',id:layerId,index}]}]})}
      onRenameLayer={(_layerId,_name,_group,cancel,input)=>input?queueViewEdit({input,cancel}):Promise.reject(Error('图层输入已失效，请重新编辑。'))}
      recordOptions={fieldReferences['record-reference']} relationOptions={relationReferences()} roleName={canvasRoleName}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} relationName={relationName}
      relationEvidence={id=>{const relation=snapshot.relations.get(id);return relation?moveRelationEvidence({relation,
        type:relationTypes.find(type=>type.id===relation.typeId),contexts:ws.contexts??[],
        citations:workspaceCitations?.evidence?[...workspaceCitations.evidence.citations.values()]:undefined,
        citationError:workspaceCitations?.error,sourceName:sourceId=>referenceSourceNames.get(sourceId)}):undefined;}}
      revisionToken={JSON.stringify([workspaceCacheKey,projectSessionId,projectService.historyState()?.revision])}
      onMove={async (operation,expectedToken)=>{
        const current=latestWorkspace.current;
        if(!current||current.view.id!==ws.view.id||JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId,projectService.historyState()?.revision])!==expectedToken)
          throw Error('工作区已变化，请重新预览移动；输入内容仍然保留。');
        try{
          const plan=await projectService.previewDisplayMove(current.view.id,operation);
          if(plan.unchanged)return;
          const accepted=await confirmManualLayout(plan.requiresConfirmation);if(!accepted)throw Error('已取消移动');
          await commitUnifiedHistory(current,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitDisplayMove(plan,accepted));
        }catch(error){
          if(/stale|baseline changed|其他标签页|缓存已变化/i.test(String(error)))throw Error('工作区已变化，请重新预览移动；输入内容仍然保留。');
          throw error;
        }
        setNotice('已移动节点显示，可撤销。');
      }}
      canUndo={canPanelUndo} canRedo={canPanelRedo} onDraftChange={setLayerHistoryDraft} onOtherDraftChange={setLayerOtherHistoryDraft} onPositionOtherDraftChange={setLayerPositionOtherDraft} onUntrackedDraftChange={setLayerUntrackedDraft} onDraftInput={touchEditorDraft} outcomePending={historyOutcome?.session===draftSession} inputRevision={liveInputRevision} onHistory={restoreLayerHistory}
      onPreviewMove={async (operation,expectedToken)=>{
        const current=latestWorkspace.current;
        if(!current||JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId,projectService.historyState()?.revision])!==expectedToken)
          throw Error('工作区已变化，请重新预览移动；输入内容仍然保留。');
        const result=await projectService.previewViewAction({kind:'move-display',viewId:current.view.id,operation});
        if(!result.move)throw Error('无法预览移动。');return result.move;
      }} onClose={()=>setLayerEditor(undefined)}/>}
    {mode!=='explore'&&<section className="inspector" aria-label="研究编辑器" inert={relationChoiceBusy||!!participantReview?true:undefined} onChangeCapture={event=>{
      const target=event.target as HTMLElement;
      if(mode==='relation')setRelationError('');
      if(mode==='context'||mode==='position'||target.closest('[data-live-property]'))return;
      // Page and type pickers only change what is being inspected.
      if(target.closest('[data-inspector-navigation]'))return;
      if(mode==='record'){
        // Record inputs track their own changes. Selecting a file invalidates
        // outstanding actions without creating or replacing a record draft.
        if(target.closest('[data-record-import]'))touchEditorDraft();
        return;
      }
      markEditorDraft();
    }}>
      {mode==='position'&&ws&&selectedRecord&&<div className="form">
        {positionDisplay&&<p className="help">下方坐标仅影响「{layerName(positionDisplay.layerId)}」中的此处显示。</p>}
        <button type="button" className="zoom-chip" aria-pressed={!!placement} onClick={()=>setPlacingPosition(value=>!value)}
          disabled={!!positionDisplayId&&!positionRenderId}>{placement?'取消画布放置':'在画布点选新位置'}</button>
        {placement&&<p className="help">在画布上点一下以固定新位置，或按 Esc 取消。</p>}
        <RecordPositionPanel key={JSON.stringify([viewScopeId,selectedRecord.id,positionDisplayId])}
          allowUnfix={!positionDisplayId}
          recordId={selectedRecord.id} name={positionDisplay?`${selectedName} · ${layerName(positionDisplay.layerId)}`:selectedName}
          position={positionDisplayId?effectivePosition:ws.view.positions[selectedRecord.id]}
          canUndo={canPanelUndo} canRedo={canPanelRedo} historyBlocked={editorDraftDirty} onDraftChange={setPositionHistoryDraft} onDraftInput={touchEditorDraft}
          draftCache={invalidPositionValues.current} draftKey={JSON.stringify([draftSession,ws.view.id,selectedRecord.id,positionDisplayId])} outcomePending={historyOutcome?.session===draftSession} inputRevision={liveInputRevision}
          onLivePosition={(value,group,cancel,axis,input)=>queuePosition(value,group,cancel,ws.view.id,selectedRecord.id,positionDisplayId,axis,input)} onEdit={changeNodePosition}/>
      </div>}
      {mode==='context'&&ws&&<ResearchContextPanel layoutHost={authoredConfig&&detailsOpen&&!layerEditorOpen&&!previewReading&&!copyPanelOpen&&!cutPanelOpen&&!stylePanelOpen&&!nodeStyleOpen&&!fusionSelection?topicHost:null} key={JSON.stringify([draftSession,contextId])} workspace={ws} panelData={panelData!} document={context} state={contextState}
        recordName={id=>referenceRecordNames.get(id)??context?.claims.find(claim=>claim.id===id)?.statement??'找不到原记录'}
        sourceOptions={fieldReferences['source-reference']} relationOptions={relationReferences()}
        activeViewId={activeContextView} onChooseView={viewId=>{
          setContextView(viewId?{contextId,viewId}:undefined);setUnitScope(undefined);setUnitTrail([]);
        }} onChoose={id=>chooseContext(id)} pendingContextId={queuedRestoreChoice?.session===draftSession&&queuedRestoreChoice.kind==='context'?queuedRestoreChoice.id:undefined}
        onSave={async proposed=>{
          const plan=await projectService.previewContext({kind:'save',proposed});
          if(!plan.unchanged)await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitContext(plan));
          clearEditorDraft();
        }} onPreviewRestore={async (id,version)=>{
          await liveQueue.current;const current=latestWorkspace.current,key=cacheKeyRef.current,target=JSON.stringify([draftSession,id,'context',ws.view.id]);
          if(!current||contextRestoreTarget.current!==target||draftSession!==JSON.stringify([key,projectWriteContext.current.sessionId]))throw Error('项目或专题已变化，请重新选择版本。');
          const operation={type:'context.version.restore' as const,contextId:id,version,timestamp:new Date().toISOString()};
          try{
            const preview=await projectService.previewContext({kind:'restore',contextId:id,version,timestamp:operation.timestamp});
            if(latestWorkspace.current!==current||cacheKeyRef.current!==key||contextRestoreTarget.current!==target)throw Error('项目或专题已变化，请重新选择版本。');
            if(preview.summary.kind!=='restore')throw Error('专题预览不可用');
            if(!preview.summary.canCommit)throw Error(preview.summary.blockers.join('；'));
            contextRestorePlans.current.set(preview.summary.previewSha256,preview);
            return {operation:{...operation,expectedPreviewSha256:preview.summary.previewSha256},mappingGroups:preview.summary.mappingGroups};
          }catch(error){if(isContextRestoreConflict(error))throw new ContextRestoreConflict();throw error;}
        }} onRefreshRestore={async (id,version)=>{
          await liveQueue.current;const current=latestWorkspace.current,key=cacheKeyRef.current,target=JSON.stringify([draftSession,id,'context',ws.view.id]),draftRevision=draftClock.current;
          const canAdopt=()=>contextRestoreTarget.current===target&&draftSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&draftClock.current===draftRevision&&!hasContextRestoreDraft(draftSession);
          if(!current||contextRestoreTarget.current!==target)throw Error('项目或专题已变化，请重新选择版本。');
          if(!canAdopt())throw Error('请先处理尚未生效的输入，草稿仍然保留。');
          const refreshed=await projectService.refreshCurrent(canAdopt);
          if(!canAdopt())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
          setWs(refreshed.workspace);
          setHistoryState({key:refreshed.state.key,canUndo:refreshed.state.canUndo,canRedo:refreshed.state.canRedo});
          if(refreshed.workspace.view.id!==current.view.id)throw Error('原视图已变化，请重新选择专题和版本。');
          const refreshedRevision=revisionClock.current;
          const operation={type:'context.version.restore' as const,contextId:id,version,timestamp:new Date().toISOString()};
          const preview=await projectService.previewContext({kind:'restore',contextId:id,version,timestamp:operation.timestamp});
          if(!canAdopt()||revisionClock.current!==refreshedRevision||latestWorkspace.current!==refreshed.workspace)throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
          if(!canAdopt()||revisionClock.current!==refreshedRevision)throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');
          if(preview.summary.kind!=='restore')throw Error('专题预览不可用');
          if(!preview.summary.canCommit)throw Error(preview.summary.blockers.join('；'));
          contextRestorePlans.current.set(preview.summary.previewSha256,preview);
          return {operation:{...operation,expectedPreviewSha256:preview.summary.previewSha256},mappingGroups:preview.summary.mappingGroups};
        }} onConfirmRestore={async operation=>{
          const target=JSON.stringify([draftSession,operation.contextId,'context',ws.view.id]),failures=liveFailures.current,initial=latestWorkspace.current,initialRevision=revisionClock.current;
          restoringContext.current={session:draftSession,target};setRestoreWriting(true);
          try{
            await liveQueue.current;
            if(liveFailures.current!==failures)throw Error('先前输入尚未生效，请先处理后重新预览恢复。');
            const current=latestWorkspace.current;
            if(!current||contextRestoreTarget.current!==target||draftSession!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))throw Error('项目或专题已变化，请重新选择版本。');
            if(hasContextRestoreDraft(draftSession))throw Error('请先处理尚未生效的输入，草稿仍然保留。');
            if(initial&&revisionClock.current!==initialRevision){
              const before=await materializeWorkspace(initial),after=await materializeWorkspace(current);
              if(!sameValue(before,after)||current!==latestWorkspace.current)throw new ContextRestoreConflict();
            }
            const draftRevision=draftClock.current,canCommit=()=>contextRestoreTarget.current===target&&draftSession===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&draftClock.current===draftRevision&&!hasContextRestoreDraft(draftSession);
            const plan=operation.expectedPreviewSha256&&contextRestorePlans.current.get(operation.expectedPreviewSha256);
            if(!plan||plan.intent?.context.kind!=='restore'||plan.intent.context.contextId!==operation.contextId||plan.intent.context.version!==operation.version||plan.intent.context.timestamp!==operation.timestamp)throw new ContextRestoreConflict();
            try{await commitUnifiedHistory(current,{kind:'edit',operations:[operation]},canCommit,undefined,undefined,undefined,undefined,()=>projectService.commitContext(plan));contextRestorePlans.current.delete(operation.expectedPreviewSha256!);setQueuedRestoreChoice(value=>value&&({...value,ready:true}));}
            catch(error){if(error instanceof Error&&error.message.startsWith('已提交'))throw error;if(!canCommit())throw Error('项目或输入已变化，草稿仍然保留，请重新操作。');if(isContextRestoreConflict(error))throw new ContextRestoreConflict();throw Error('专题恢复未完成，请检查后重试。');}
          }
          finally{restoringContext.current=undefined;setRestoreWriting(false);}
        }} onLive={queueContextEdit} inputSession={draftSession} inputChannel={contextInputs.current} pinInputChannel={pinInputs.current} requestedPin={requestedPin} inputRevision={liveInputRevision} onInputStateChange={refreshLiveInputs} onLivePin={queueContextPin} canUndo={canPanelUndo} canRedo={canPanelRedo} onHistory={async direction=>{await liveQueue.current;const current=latestWorkspace.current;if(!current)throw Error('工作区不可用');await commitUnifiedHistory(current,{kind:direction});}}
        onDraftChange={reportContextDraft} onDraftInput={touchEditorDraft} onReplaceDraft={(dirty,action,target)=>{const session=draftSession,failures=liveFailures.current;const go=()=>{if(session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]))requestDraftAction({kind:'context',session,contextId:target??contextId},dirty||contextDraftDirtyRef.current||liveFailures.current!==failures,'reload',()=>{if((dirty||contextDraftDirtyRef.current)&&!historyOutcome){outcomeContext.current=undefined;resumedContext.current=undefined;}action();});};if(restoringContext.current)go();else if(livePendingRef.current)void liveQueue.current.then(go);else go();}} onFocus={focusContextMember} onExplore={(id,activity)=>{setUnitScope(undefined);setUnitTrail([]);if(authoredConfig||!contextPolicy)focusContextMember(id);else exploreContextMember(id,activity);}} onExploreSection={exploreSection} scopedSectionId={scopedSection?.id} selectedId={selected} onFollowSectionRecord={followSectionRecord} onReturnSection={unitTrail.length?returnToPreviousSection:undefined} onClearSection={()=>{setUnitScope(undefined);setUnitTrail([]);}} onReturnEntry={contextEntry?.scope===viewScopeId?()=>returnToContextEntry():undefined}
        authoredLocations={authoredConfig?(authoredCanvas.scene?.graph.nodes.flatMap(node=>{
          if(!node.entityId||!('nodeDisplayId' in node))return [];
          const display=authoredConfig.nodeDisplays.find(item=>item.id===node.nodeDisplayId);
          const layer=display&&authoredConfig.layers.find(item=>item.id===display.layerId&&item.visible);
          return display&&layer?[{recordId:node.entityId,renderId:node.renderId,label:`${layer.name} · ${nodeLabels.get(display.id)}`}]:[];
        })??[]):undefined}
        onLocateDisplay={(recordId,renderId)=>{if(!spatialControls.current?.locate(recordId,renderId,undefined,{visibleOnly:true})){setNotice('此显示当前无法定位，画布保持原位。');return;}selectCanvasRecord(recordId,renderId);}} onLayout={async intent=>{
          const session=draftSession,target=JSON.stringify([session,intent.contextId,'context',intent.viewId]);
          await liveQueue.current;
          const current=latestWorkspace.current,revision=draftClock.current;
          const valid=()=>session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&contextRestoreTarget.current===target&&latestWorkspace.current===current&&draftClock.current===revision&&!hasContextRestoreDraft(session);
          if(!current||!valid())throw Error('项目、专题或输入已变化，请重新操作。');
          const plan=await projectService.previewContext({kind:'layout',layout:intent});
          if(!valid())throw Error('项目、专题或输入已变化，请重新操作。');
          if(!plan.unchanged)await commitUnifiedHistory(current,{kind:'edit',operations:[]},valid,undefined,undefined,undefined,undefined,()=>projectService.commitContext(plan));
        }}/>}
      {mode==='schema'&&<div className="form">
        {ws&&snapshot&&canvasSchema&&<PublishedTypes key={draftSession} first={typeTarget} schema={canvasSchema} snapshot={snapshot}
          recordNames={typeOptions} relationNames={relationTypeOptions}
          hasDraft={editorDraftDirty} disabled={projectReadOnly||projectPreparing||!!historyOutcome}
          review={({target,id,version})=>projectService.previewSchemaMigration({mode:'remove',target,id,expectedVersion:version})}
          commit={async plan=>{
            const intent=plan.intent;
            if(!('mode' in intent)||intent.mode!=='remove'||!plan.removal?.canCommit)throw Error('请重新检查类型用途。');
            const valid=()=>modeRef.current==='schema'&&!editorDraftDirtyRef.current&&projectService.historyState()?.revision===plan.revision;
            await commitUnifiedHistory(ws,{kind:'edit',operations:[]},valid,undefined,undefined,undefined,undefined,()=>projectService.commitSchemaMigration(plan));
            if(intent.target==='record'){
              if(typeId===intent.id){setTypeId('');setValues({});}
              if(schemaTargetId===intent.id)chooseSchemaTarget('');
            }else if(relationType===intent.id){setRelationType('');setRelRoles({});setRelationValues({});}
            setNotice('已删除类型，可撤销。');
          }}/>}
        {typeTarget==='record'?<>
        {!!types.length&&<label className="field">记录类型操作<select data-inspector-navigation value={schemaTargetId} onChange={event=>chooseSchemaTarget(event.target.value)}>
          <option value="">新建记录类型</option>
          {typeOptions.map(type=>
            <option key={type.id} value={type.id}>修改「{type.label}」</option>)}
        </select></label>}
        <label className="field">类型名称<input value={newLabel} onChange={e=>setNewLabel(e.target.value)}/></label>
        <FieldDefinitionEditor title="记录字段" addLabel="添加记录字段" fields={recordTypeFields} onChange={fields=>{
          if(fields.length!==recordTypeFields.length)markEditorDraft();
          setRecordTypeFields(fields);setConfirmSchemaDrop(false);
        }}/>
        {existingDraftType&&<>
          <p className="help">迁移影响 {[...snapshot?.records.values()??[]].filter(record=>record.typeId===existingDraftType.id).length} 条现有记录。修改字段名称会保留它的值。</p>
          {addedSchemaFields.map(field=><FieldInput key={field.id} references={referencesFor(field)}
            field={{...field,label:`为旧记录填写「${field.label||'新字段'}」默认值`,required:false}}
            value={Object.hasOwn(migrationDefaults,field.id)?migrationDefaults[field.id]??'':''} onChange={value=>setMigrationDefaults(previous=>({...previous,[field.id]:value}))}/>)}
          {!!removedSchemaFields.length&&!schemaReminderDisabled&&!!schemaImpact?.impacts.length&&<section aria-label="字段变更对样式和标签的影响">
            <p>删除字段时会清理失效的专属样式规则和标签引用；其他类型仍使用的共享配置保留。相关节点的颜色或标签可能回退。</p>
            <ul>{schemaImpact.impacts.map((impact,index)=><li key={`${impact.viewId}:${impact.kind}:${impact.location}:${impact.fieldId}:${index}`}>
              {impact.viewName} · {impact.location} · {removedSchemaFields.find(field=>field.id===impact.fieldId)?.label??impact.fieldId}（{impact.scope==='type'?'仅此类型':impact.scope==='shared'?'共享配置':'此节点显示'}）
            </li>)}</ul>
          </section>}
          {!!removedSchemaFields.length&&!schemaReminderDisabled&&<p>删除字段时将同时解除该字段的文献关联，文献保留。受影响关联：{[...snapshot?.records.values()??[]].filter(record=>record.typeId===existingDraftType?.id).reduce((total,record)=>total+(readFieldSources(record.mailuoFieldSources,existingDraftType?.fields??[])?.fields.filter(entry=>removedSchemaFields.some(field=>field.id===entry.fieldId)).reduce((count,entry)=>count+entry.sourceIds.length,0)??0),0)} 条。</p>}
          {!!removedSchemaFields.length&&!!schemaImpact?.uninspectable.length&&<p role="alert">无法检查这些视图的样式：{schemaImpact.uninspectable.join('、')}。请先检查，当前不能执行删除。</p>}
          {!!removedSchemaFields.length&&schemaImpact?.error&&<p role="alert">无法检查字段影响：{schemaImpact.error}</p>}
          {!!removedSchemaFields.length&&!schemaReminderDisabled&&<label className="field">
            <input type="checkbox" checked={confirmSchemaDrop} onChange={event=>{
              const checked=event.target.checked;
              schemaReview.current=checked&&ws?{workspace:ws,key:cacheKeyRef.current,typeId:existingDraftType.id,draftRevision:draftClock.current}:undefined;
              setConfirmSchemaDrop(checked);
            }}/>
            确认移除字段「{removedSchemaFields.map(field=>field.label??field.id).join('、')}」及其值
          </label>}
          {!!removedSchemaFields.length&&!schemaReminderDisabled&&<label className="field"><input type="checkbox" checked={suppressSchemaReminder} onChange={event=>{
            setSuppressSchemaReminder(event.target.checked);
            if(schemaReview.current)schemaReview.current={...schemaReview.current,draftRevision:draftClock.current};
          }}/>本项目不再提醒</label>}
        </>}
        <button className="primary" onClick={publishSchema}>{existingDraftType?'执行类型迁移':'创建记录类型'}</button>
        {ws&&<SchemaImportPanel onPublish={async value=>{
          if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
          const plan=await projectService.previewSchemaMigration({mode:'publish',target:'record',value});
          await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitSchemaMigration(plan));
          setTypeId(value.id);setValues({});setMode('record');clearEditorDraft();
          setNotice('已导入记录类型');
        }}/>}
        </>:ws&&<RelationSchemaPanel recordTypes={typeOptions} onStructureChange={markEditorDraft} onPublish={async value=>{
          if(writingWorkspace.current)throw Error('请等待当前工作区操作完成');
          const plan=await projectService.previewSchemaMigration({mode:'publish',target:'relation',value});
          await commitUnifiedHistory(ws,{kind:'edit',operations:[]},undefined,undefined,undefined,undefined,undefined,()=>projectService.commitSchemaMigration(plan));
          setActiveRelationRole(null);setRelationType(value.id);setEditingRelation(undefined);
          setRelRoles({});setRelationValues({});setMode('relation');clearEditorDraft();
          setNotice('已发布关系类型');
        }}/>}
      </div>}
      {mode==='record'&&<div className="form">
        {recordDraftTarget&&selectedNodeDisplay&&snapshot?.records.size===1&&!projectReadOnly&&topicTools.addActions(leaveRecordForTopic)}
        {recordDraftTarget?<p className="help">正在编辑：{getName(snapshot?.records.get(recordDraftTarget.record.id),ws?.presentation)}{(appearances.get(recordDraftTarget.record.id)??0)>1&&' · 同步更新 '+appearances.get(recordDraftTarget.record.id)+' 处显示'}</p>:
          recordLayerId?<p className="help" role="status">目标图层：{explicitRecordLayer?.name??'原图层已不存在'}{explicitRecordLayer&&!explicitRecordLayer.visible?'（临时显示，保存后仍隐藏）':''}</p>:authoringLayerSelector()}
        {editedRecord&&snapshot&&citationActions&&workspaceCitations?.evidence&&<RecordSources key={JSON.stringify([draftSession,editedRecord.id])}
          editing writer={writer} record={editedRecord} type={chosenType} snapshot={snapshot} citations={workspaceCitations.evidence}
          citationActions={citationActions} title={getName(editedRecord,ws?.presentation)||'未命名记录'}
          sourceName={id=>referenceSourceNames.get(id)??'未命名来源'}/>}
        {!recordDraftTarget&&types.length>0&&<label className="field">记录类型<select value={typeId} onChange={e=>{setTypeId(e.target.value);setValues({});clearEditorDraft();}}><option value="">默认空类型</option>{typeOptions.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>}
        {chosenType?chosenType.fields.map(f=>{const references=referencesFor(f),discrete=!!references||f.dataType==='boolean'||!!f.validation?.choices;
          const currentRecord=editedRecord;
          const literatureKey=JSON.stringify([draftSession,currentRecord?.id,f.id]);
          return <div key={f.id} data-live-property={recordDraftTarget?'true':undefined} onKeyDownCapture={event=>resumeFieldOnEnter(event,f,'record')} onKeyDown={createRecordOnEnter}><FieldInput field={f} references={references} value={Object.hasOwn(values,f.id)?values[f.id]??'':''} live={!!recordDraftTarget}
            onFocus={()=>{if(recordDraftTarget&&!discrete)beginRecordField(f);}}
            onBlur={()=>{if(liveRecordGroup.current?.fieldId===f.id){liveInputs.current.close(liveRecordGroup.current.id);liveRecordGroup.current=undefined;}}}
            onCompositionStart={()=>{if(liveRecordGroup.current?.fieldId===f.id)liveRecordGroup.current.composing=true;}}
            onCompositionEnd={value=>{if(liveRecordGroup.current?.fieldId===f.id)liveRecordGroup.current.composing=false;queueRecordField(f,value);}}
            onChange={value=>recordDraftTarget?queueRecordField(f,value,discrete):changeRecordValues({...values,[f.id]:value})}/>
            {currentRecord&&(literature?<FieldLiterature key={literatureKey} fieldLabel={f.label??f.id} sourceIds={literature.fields.find(item=>item.fieldId===f.id)?.sourceIds??[]} options={fieldReferences['source-reference']} disabled={projectReadOnly} title={literatureDrafts[literatureKey]??''} confirmedTitle={confirmedLiterature[literatureKey]} outcomePending={historyOutcome?.session===draftSession} onTitleChange={value=>{if(confirmedLiterature[literatureKey]!==undefined&&value!==confirmedLiterature[literatureKey])setConfirmedLiterature(previous=>{const next={...previous};delete next[literatureKey];return next;});changeLiteratureDraft(literatureKey,value);}} onRequestClose={close=>{requestDraftAction({kind:'record',session:draftSession,recordId:currentRecord.id},!!literatureDrafts[literatureKey]?.trim(),'close',()=>{changeLiteratureDraft(literatureKey,'');close();});}} onChange={action=>editFieldLiterature(currentRecord.id,f.id,action)}/>:<p role="alert">资料文献关联包含无法识别的数据，不能修改关联。</p>)}
          </div>;
        }):<label className="field">名称<input ref={firstNodeName} autoFocus={empty&&!types.length} value={values.name??''} onKeyDown={createRecordOnEnter} onChange={event=>changeRecordValues({...values,name:event.target.value})} placeholder="未命名节点"/></label>}
        {!recordDraftTarget&&<EditButton className="primary" disabled={historyOutcome?.session===draftSession||!!recordLayerId&&!(explicitRecordLayer?.visible||recordLayerId===revealedEditingLayer)} ref={createRecordButton} onAction={createRecord}>{firstNodeForm?'创建节点':'创建新记录'}</EditButton>}
        {recordDraftTarget&&selectedRecord&&!semanticConfig&&selectedNodeDisplay&&<p className="help">下方坐标仅影响「{layerName(selectedNodeDisplay.layerId)}」中的此处显示。</p>}
        {ws&&selectedRecord&&!semanticConfig&&<RecordPositionPanel key={JSON.stringify([viewScopeId,selectedRecord.id])}
          recordId={selectedRecord.id} name={selectedName} position={selectedNodeDisplay&&authoredConfig?authoredConfig.nodeDisplays.find(node=>node.id===selectedNodeDisplay.nodeDisplayId)?.position:ws.view.positions[selectedRecord.id]}
          canUndo={canPanelUndo} canRedo={canPanelRedo} historyBlocked={editorDraftDirty} onDraftChange={setPositionHistoryDraft} onDraftInput={touchEditorDraft}
          draftCache={invalidPositionValues.current} draftKey={JSON.stringify([draftSession,ws.view.id,selectedRecord.id,selectedNodeDisplay?.nodeDisplayId])} outcomePending={historyOutcome?.session===draftSession} inputRevision={liveInputRevision}
          onLivePosition={(value,group,cancel,axis,input)=>queuePosition(value,group,cancel,ws.view.id,selectedRecord.id,selectedNodeDisplay?.nodeDisplayId,axis,input)} onEdit={persistViewChange}/>}
        {recordDraftTarget&&<button type="button" className="zoom-chip" onClick={()=>startNewRecord()}>新建记录</button>}
        {ws&&<div data-record-import><InstanceImportPanel onPreview={async content=>{
          await liveInputs.current.idle();const current=latestWorkspace.current,session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
          if(!current||writingWorkspace.current||projectReadOnly||liveInputs.current.hasUnprocessed(session))throw Error('请先处理当前输入，再预览实例导入。');
          const plan=await projectService.previewInstanceImport(content);
          if(latestWorkspace.current!==current)throw Error('工作区已变化，请重新预览实例导入');return plan;
        }} onImport={async plan=>{
          const current=latestWorkspace.current;
          await liveInputs.current.idle();const session=JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId]);
          if(!current||writingWorkspace.current||projectReadOnly||latestWorkspace.current!==current||liveInputs.current.hasUnprocessed(session))
            throw Error('工作区已变化，请重新预览实例导入');
          writingWorkspace.current=true;
          try{
            const result=await projectService.commitInstanceImport(plan);setWs(result.workspace);
            setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
          }catch(error){
            if(error instanceof Error&&/stale|baseline|缓存|其他标签页|changed/i.test(error.message))throw Error('工作区已变化，请重新预览实例导入');
            throw error;
          }finally{writingWorkspace.current=false;}
          touchEditorDraft();setNotice('实例已导入，可撤销本次导入');
        }}/></div>}
      </div>}
      {mode==='relation'&&<div className="form relation-editor">
        <span className="sr-only" role="status">{relationParticipantNotice}</span>
        {canvasLinkCompletion&&<div className="relation-endpoints" role="status">
          <span>起点 <strong>{referenceRecordNames.get(canvasLinkCompletion.sourceRecordId)??'未命名节点'}</strong></span>
          <span>终点 <strong>{referenceRecordNames.get(canvasLinkCompletion.targetRecordId)??'未命名节点'}</strong></span>
        </div>}
        <fieldset className="relation-draft-fields" disabled={savingRelation} data-inspector-navigation>
          <ReferenceSelect label="现有关系" value={editingRelation?.id??''} placeholder="新建关系" onChange={showRelation}
            options={relationReferences()}/>
        </fieldset>
        {editingRelation&&snapshot?.relations.get(editingRelation.id)?.mailuoSemantics&&directPair(editingRelation)
          ?relationDetails(snapshot.relations.get(editingRelation.id)!):<>
        <fieldset className="relation-draft-fields" disabled={savingRelation}>
        <label className="field">关系类型<select value={relationType} disabled={!!editingRelation} onChange={e=>{
          setRelationType(e.target.value);
          setActiveRelationRole(null);
          setRelRoles({});setRelationDisplayChoices({});
          setRelationValues({});
        }}><option value="">待分类关系</option>{relationTypeOptions.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        {!editingRelation&&!canvasLinkCompletion&&authoringLayerSelector()}
        {Object.entries(relationDraftType?.roles??{}).map(([role,rule])=>{
          const participants=relRoles[role]??[],title=roleLabel(role,rule.label);
          const name=(id:string)=>referenceRecordNames.get(id)??'找不到原记录';
          const options=fieldReferences['record-reference'];
          return <RelationRolePicker key={role} rule={rule} title={title} participants={participants} name={name}
            options={rule.allowedTypes?.length?options.filter(record=>rule.allowedTypes!.includes(snapshot?.records.get(record.id)?.typeId??'')):options}
            picking={activeRelationRole===role} onPick={()=>setActiveRelationRole(current=>current===role?null:role)}
            onAdd={id=>addRelationParticipant(role,id)}
            onRemove={index=>{
              const id=participants[index]!;
              setRelRoles(old=>({...old,[role]:participants.filter((_,position)=>position!==index)}));
              markEditorDraft();setRelationError('');
              setRelationParticipantNotice('已移除'+title+'「'+name(id)+'」');
            }}/>;
        })}
        {!editingRelation&&authoredConfig&&Object.entries(relationDraftType?.roles??{}).flatMap(([role,rule])=>
          (relRoles[role]??[]).map(id=>{
            if(id===canvasLinkCompletion?.sourceRecordId||id===canvasLinkCompletion?.targetRecordId)return null;
            const displays=authoredConfig.nodeDisplays.filter(node=>(canvasLinkCompletion||node.layerId===authoringLayer?.id)&&node.entityId===id);
            if(displays.length<=1)return null;
            const key=JSON.stringify([role,id]),name=referenceRecordNames.get(id)??'找不到原记录';
            return <label key={key} className="field">{roleLabel(role,rule.label)}「{name}」的显示位置
              <select value={relationDisplayChoices[key]??''} onChange={event=>{
                const display=event.currentTarget.value;
                setRelationDisplayChoices(old=>({...old,[key]:display}));markEditorDraft();setRelationError('');
              }}>
                <option value="">请选择</option>{displays.map((display,position)=><option key={display.id} value={display.id}>第 {position+1} 处{display.position?`（${display.position.x}, ${display.position.y}）`:''}</option>)}
              </select>
            </label>;
          }))}
        {chosenRelation?.fields?.map(f=>{const references=referencesFor(f),discrete=!!references||f.dataType==='boolean'||!!f.validation?.choices;
          return <div key={f.id} data-live-property={editingRelation?'true':undefined} onKeyDownCapture={event=>resumeFieldOnEnter(event,f,'relation')}><FieldInput field={f} references={references} value={Object.hasOwn(relationValues,f.id)?relationValues[f.id]??'':''} live={!!editingRelation}
            onFocus={()=>{if(editingRelation&&!discrete)beginRelationField(f);}}
            onBlur={()=>{if(liveRelationGroup.current?.fieldId===f.id){liveInputs.current.close(liveRelationGroup.current.id);liveRelationGroup.current=undefined;}}}
            onCompositionStart={()=>{if(liveRelationGroup.current?.fieldId===f.id)liveRelationGroup.current.composing=true;}}
            onCompositionEnd={value=>{if(liveRelationGroup.current?.fieldId===f.id)liveRelationGroup.current.composing=false;if(editingRelation)queueRelationField(f,value);}}
            onChange={value=>{if(editingRelation)queueRelationField(f,value,discrete);else{setRelationValues(old=>({...old,[f.id]:value}));}}}/></div>;
        })}
        </fieldset>
        {(!editingRelation||editorDraftDirty)&&<footer className="relation-save-footer">
          {relationError&&<p role="alert">{relationError}</p>}
          <button type="button" disabled={savingRelation} onClick={()=>changeMode('explore',false,()=>{loadRelationDraft(undefined);})}>取消</button>
          <EditButton className="primary" disabled={savingRelation||historyOutcome?.session===draftSession}
            onAction={()=>createRelation()}>{editingRelation?'保存参与者':'建立关系'}</EditButton>
        </footer>}
        </>}
      </div>}
      {mode==='source'&&<div className="form source-library">
        <details ref={sourceComposer} className="source-composer" key={editingSource?.id??'new'} open><summary>{editingSource?'编辑来源':'新增来源'}</summary><label className="field">来源标题<input data-live-property={editingSource?'true':undefined} value={sourceTitle} disabled={projectReadOnly} onKeyDown={event=>createSourceOnEnter(event,'title')} onFocus={()=>beginSourceField('title')} onBlur={()=>{if(liveSourceGroup.current)liveInputs.current.close(liveSourceGroup.current.id);liveSourceGroup.current=undefined;}} onCompositionStart={()=>{if(liveSourceGroup.current)liveSourceGroup.current.composing=true;}} onCompositionEnd={e=>{if(liveSourceGroup.current)liveSourceGroup.current.composing=false;if(editingSource)queueSourceField('title',e.currentTarget.value);}} onChange={e=>editingSource?queueSourceField('title',e.target.value):(setSourceTitle(e.target.value),markEditorDraft())}/></label><label className="field">链接或档案定位<input data-live-property={editingSource?'true':undefined} value={sourceUri} disabled={projectReadOnly} onKeyDown={event=>createSourceOnEnter(event,editingSource?.locator??'uri')} onFocus={()=>{if(editingSource)beginSourceField(editingSource.locator);}} onBlur={()=>{if(liveSourceGroup.current)liveInputs.current.close(liveSourceGroup.current.id);liveSourceGroup.current=undefined;}} onCompositionStart={()=>{if(liveSourceGroup.current)liveSourceGroup.current.composing=true;}} onCompositionEnd={e=>{if(liveSourceGroup.current)liveSourceGroup.current.composing=false;if(editingSource)queueSourceField(editingSource.locator,e.currentTarget.value);}} onChange={e=>editingSource?queueSourceField(editingSource.locator,e.target.value):(setSourceUri(e.target.value),markEditorDraft())}/></label>{editingSource&&<details><summary>引用此来源的专题主张</summary><ul>{(ws?.contexts??[]).flatMap(document=>document.claims
        .filter(claim=>claim.evidence.sourceIds.includes(editingSource.id))
        .map(claim=><li key={claim.id}>{document.context.label} · {claim.statement}</li>))}</ul></details>}
        {!editingSource&&<>
          <SourceTextInput disabled={projectReadOnly} file={sourceFile} text={sourceText} onPick={selectSourceText}
            onEdit={value=>{
              if(!value||sourceFile?.loading){sourceFileRead.current++;setSourceFile(undefined);}
              setSourceText(value);markEditorDraft();
            }}/>
          <div className="source-commit">
            <EditButton className="primary" ref={createSourceButton} disabled={projectReadOnly||sourceFile?.loading} onAction={saveSource}>
              {sourceFile&&!sourceFile.loading?'确认添加资料':'创建来源'}
            </EditButton>{' '}
            {editorDraftDirty&&<button type="button" onClick={()=>loadSource('',false,true)}>取消</button>}
          </div>
        </>}

        {editingSource&&<button disabled={projectReadOnly} onClick={()=>loadSource('')}>新建来源</button>}
        </details>
        {!!snapshot?.sources.size&&<h2>来源目录</h2>}
        {workspaceCitations?.evidence&&<SourceSearch snapshot={workspaceCitations.evidence}
          sourceName={id=>referenceSourceNames.get(id)??'未命名来源'} recordName={id=>referenceRecordNames.get(id)??'找不到记录'}/>}
        {sourceCatalog.map(source=><details className="source-entry" key={source.id}
          ref={source.id===catalogTarget?.id?catalogEntry:undefined} open={source.id===catalogTarget?.id?true:undefined}>
          <summary>{referenceSourceNames.get(source.id)}</summary>
          <button disabled={projectReadOnly} onClick={()=>loadSource(source.id)}>编辑此来源</button>
          <dl>{Object.entries(source).filter(([key,value])=>key!=='title'&&key!=='id'&&typeof value==='string'&&value).map(([key,value])=><div key={key}>
            <dt>{({url:'链接',uri:'链接或档案定位',archive_id:'档案号',date:'日期',evidence_level:'证据层级',reviewStatus:'审核状态',note:'说明'} as Record<string,string>)[key]??key}</dt>
            <dd>{(key==='url'||key==='uri')&&/^https?:\/\//i.test(String(value))?<SourceLink href={String(value)}>{String(value)}</SourceLink>:key==='reviewStatus'&&value==='unverified'?'未核实':String(value)}</dd>
          </div>)}</dl>
          {workspaceCitations?.evidence&&<SourceVersionEditor extract={extract} sourceId={source.id} saving={savingCitation||projectReadOnly} reveal={source.id===catalogTarget?.id?catalogTarget:undefined}
            versions={catalogVersions.get(source.id)??[]}
            onSave={version=>commitCitation({type:'source.version.upsert',value:version})}/>}
          <details><summary>技术信息</summary><dl><div><dt>来源 ID</dt><dd>{source.id}</dd></div></dl></details>
        </details>)}
        <details><summary>批量导入来源</summary><label className="field">来源 JSONL<textarea ref={sourceImport} disabled={projectReadOnly} rows={5} placeholder="每行一条来源，填写 id 和 title；链接或档案定位可选"/></label><button disabled={projectReadOnly} onClick={importSources}>导入来源</button></details>
      </div>}
    </section>}
      {inspector.grip}
    </aside>
    {fusionSelection&&(()=>{
      const stillCurrent=()=>fusionSelection.session===JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])&&latestWorkspace.current?.view.id===fusionSelection.viewId&&revisionClock.current===fusionSelection.revision&&sameValue(canvasSelectionRef.current,fusionSelection.items);
      return <RecordFusionPanel key={JSON.stringify([fusionSelection.session,fusionSelection.viewId,fusionSelection.items])} stale={!stillCurrent()} separated={fusionSelection.separated} revision={fusionSelection.revision} view={fusionSelection.view} nodes={fusionSelection.nodes} records={fusionSelection.records} types={fusionSelection.types} snapshot={fusionSelection.snapshot} appearances={fusionSelection.appearances}
        relationTypes={fusionSelection.relationTypes} labelField={fusionSelection.labelField}
        recordName={id=>fusionSelection.recordNames.get(id)??'未命名对象'} sourceName={id=>fusionSelection.sourceNames.get(id)??`找不到来源（${id}）`} relationName={id=>fusionSelection.relationNames.get(id)??'找不到关系'} roleName={(id,role)=>fusionSelection.roleNames.get(JSON.stringify([id,role]))??'未命名角色'} viewName={id=>fusionSelection.viewNames.get(id)??'未命名视图'}
        renderField={(field,value,onChange)=><FieldInput field={field} value={value} onChange={onChange} references={field.dataType==='source-reference-list'?fusionSelection.references['source-reference']:field.dataType==='source-reference'||field.dataType==='record-reference'?fusionSelection.references[field.dataType]:undefined}/>} parse={parseFieldValue}
        onPreview={async operation=>{await liveQueue.current;if(!stillCurrent()||hasContextRestoreDraft(fusionSelection.session))throw Error('项目、选择或输入已变化，请重新选择。');const result=await projectService.previewFusion(operation);if(!stillCurrent())throw Error('选择已变化，请重新选择。');return result;}}
        onCommit={async(operation,preview)=>{await liveQueue.current;const current=latestWorkspace.current;if(!current||!stillCurrent()||hasContextRestoreDraft(fusionSelection.session))throw Error('项目、选择或输入已变化，请重新预览。');
          await liveInputs.current.idle();if(liveInputs.current.hasUnprocessed(fusionSelection.session)||writingWorkspace.current||!stillCurrent())throw Error('请先核对并处理已接受的输入。');
          writingWorkspace.current=true;
          try{const result=await projectService.commitFusion(preview);setWs(result.workspace);
            setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});}
          finally{writingWorkspace.current=false;}
          const chosen=fusionSelection.items.find(item=>item.nodeDisplayId===operation.keepDisplayId)!;const next={...chosen,recordId:operation.keepRecordId};canvasSelectionRef.current=[next];setCanvasSelection([next]);setSelected(operation.keepRecordId);setSelectedNodeRenderId(chosen.renderId);setSearchPicked([]);setActiveBatch(undefined);setBatchFieldKeys([]);setFusionSelection(undefined);setFusionDraftDirty(false);setNotice('已融合对象，可撤销。');}}
        onSeparate={async separate=>{await liveQueue.current;const current=latestWorkspace.current;if(!current||!stillCurrent())throw Error('项目或选择已变化，请重新选择。');await commitUnifiedHistory(current,{kind:'edit',operations:[{type:'record.separation.set',recordIds:fusionSelection.items.map(item=>item.recordId),separate}]},stillCurrent);setFusionSelection(previous=>previous===fusionSelection?{...previous,revision:revisionClock.current,separated:separate}:previous);setNotice(separate?'已设为不同对象，可撤销；比较输入仍保留。':'已取消保持分开，可撤销；比较输入仍保留。');}} onDraftChange={()=>setFusionDraftDirty(true)} onClose={()=>{setFusionSelection(undefined);setFusionDraftDirty(false);}}/>;
    })()}
    {stylePanelOpen&&ws&&snapshot&&<AuthoredEdgeStylePanel view={styleDraftView(ws.view)} snapshot={snapshot}
      selection={lineStyleTarget??latestLine.current??{displayId:''}}
      workspaceToken={ws.editor} sessionKey={draftSession} inputDrafts={styleRawDrafts()} requestedScope={requestedStyle?.kind==='edge'?requestedStyle:undefined} outcomePending={historyOutcome?.session===draftSession} recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} relationName={relationName}
      roleName={(role,relation)=>canvasRoleName(relation.id,role)}
      relationTypeName={id=>relationTypes.find(type=>type.id===id)?.label??'未命名关系类型'}
      relationFieldName={(typeId,fieldId)=>relationTypes.find(type=>type.id===typeId)?.fields.find(field=>field.id===fieldId)?.label??'未命名字段'}
      inputGroups={liveInputs.current} onLive={queueStyleEdit} onRaw={queueStyleRaw} canUndo={styleHistoryReady&&canPanelUndo} canRedo={styleHistoryReady&&canPanelRedo} onDraftChange={setEdgeHistoryDraft}
      onHistory={applyStyleHistory} onClose={()=>{setRequestedStyle(undefined);setStylePanelOpen(false);}}/>}
    {import.meta.env.DEV&&inspectOpen&&<InspectPanel selection={inspectSelection()} onClose={()=>setInspectOpen(false)}
      camera={()=>spatialControls.current?.snapshot().camera}
      canvas={()=>document.querySelector<HTMLCanvasElement>('.spatial-canvas-host canvas')??undefined}/>}
    {nodeStyleOpen&&ws&&snapshot&&<AuthoredNodeStylePanel view={styleDraftView(ws.view)} snapshot={snapshot} schema={panelData!.definitions}
      nodeDisplayId={selectedStyleNode?.nodeDisplayId??latestNodeDisplay.current??''} workspaceToken={ws.editor} sessionKey={draftSession} requestedScope={requestedStyle?.kind==='node'?requestedStyle:undefined} outcomePending={historyOutcome?.session===draftSession}
      inputGroups={liveInputs.current} onLive={queueStyleEdit} onRaw={queueStyleRaw}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'} sourceName={id=>referenceSourceNames.get(id)??'找不到原来源'}
      canUndo={styleHistoryReady&&canPanelUndo} canRedo={styleHistoryReady&&canPanelRedo} onDraftChange={setNodeHistoryDraft}
      onHistory={applyStyleHistory} onClose={()=>{setRequestedStyle(undefined);setNodeStyleOpen(false);}}/>}
    {copyDisplayIds&&ws&&snapshot&&<LayerCopyPanel key={viewScopeId} view={ws.view} snapshot={snapshot} selectedDisplayIds={copyDisplayIds}
      recordName={id=>referenceRecordNames.get(id)??'找不到原记录'}
      recordMatchName={id=>getName(snapshot.records.get(id),ws.presentation)||'未命名记录'}
      relationName={relationName} onPreview={previewLayerCopy} onApply={applyLayerCopy} onClose={()=>{copyPlanRef.current=undefined;setCopyDisplayIds(undefined);}}/>}
    {layerWorkspaceMode==='edit'&&cutPanelOpen&&cutMark&&ws&&authoredConfig&&cutMark.session===draftSession&&<CutPastePanel
      key={JSON.stringify([cutMark.session,ws.view.id,cutMark.nodes.map(node=>node.id)])} nodes={cutMark.nodes} moveUnder={topicTools.moveUnder}
      layers={authoredConfig.layers.map(layer=>({id:layer.id,name:layer.name}))} initialLayerId={ws.view.id===cutMark.viewId?cutMark.initialLayerId:authoringLayer?.id??authoredConfig.layers[0]?.id??''}
      roleName={canvasRoleName} relationName={relationName} recordName={id=>referenceRecordNames.get(id)??'找不到原记录'}
      onInvalidate={()=>{projectService.cancelCutPreview();cutPreviewSelection.current=undefined;}}
      onPreview={async (targets,removeTransitions)=>{
        const selection=structuredClone(canvasSelectionRef.current);await liveQueue.current;
        await liveInputs.current.idle();if(liveInputs.current.hasUnprocessed(draftSession))throw Error('请先核对并处理已接受的输入。');
        if(cutMark.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==ws.view.id||!sameValue(selection,canvasSelectionRef.current))
          throw Error('项目、视图或选择已变化，请重新预览。');
        const result=await projectService.previewCut(ws.view.id,targets,removeTransitions);
        if(!sameValue(selection,canvasSelectionRef.current)){projectService.cancelCutPreview();throw Error('选择已变化，请重新预览。');}
        cutPreviewSelection.current=selection;return result;
      }} onConfirm={async preview=>{
        await liveQueue.current;
        await liveInputs.current.idle();if(liveInputs.current.hasUnprocessed(draftSession))throw Error('请先核对并处理已接受的输入。');
        const layoutChanges=preview.requiresConfirmation??[];
        if(layoutChanges.length&&!await confirmManualLayout(layoutChanges))return;
        if(!cutPreviewSelection.current||!sameValue(cutPreviewSelection.current,canvasSelectionRef.current)||
          cutMark.session!==JSON.stringify([cacheKeyRef.current,projectWriteContext.current.sessionId])||latestWorkspace.current?.view.id!==ws.view.id)
          throw Error('项目、视图或选择已变化，请重新预览。');
        if(writingWorkspace.current)throw Error('请等待当前操作完成。');
        writingWorkspace.current=true;clearTimeout(autoSaveTimer.current);
        try{const result=await projectService.confirmCut(ws.view.id,preview,JSON.stringify(cutPreviewSelection.current),layoutChanges.length>0);setWs(result.workspace);
          setHistoryState({key:result.state.key,canUndo:result.state.canUndo,canRedo:result.state.canRedo});
          setCutMark(undefined);setCutPanelOpen(false);setNotice('已粘贴，可撤销。');
        }finally{writingWorkspace.current=false;}
      }} onCancel={()=>{projectService.cancelCutPreview();cutPreviewSelection.current=undefined;setCutPanelOpen(false);}}/>}


    {notice&&!restoreWriting&&queuedRestoreChoice?.session!==draftSession&&<div className="toast" role="status" onClick={()=>setNotice('')}>{notice}</div>}
  </div></>;
}
export {App};
export default App;
