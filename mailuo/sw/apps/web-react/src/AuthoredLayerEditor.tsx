import {EditButton} from './EditButton';
import {useViewInputFocus} from './useViewInputFocus';
import {ProjectEditOutcomeError,projectEditFailureMessage,type ProjectLayerRemovalSummary} from './project-service';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {AuthoredDisplayConfig,AuthoredLayerTransition,AuthoredRelationBranch,AuthoredViewNodeDisplay,GraphProjection,GraphSnapshot,RelationTypeDefinition,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {authoredLayerLayoutMode,formatNodeDisplayMoveLayers,inspectAuthoredDisplay,moveAuthoredLayer,
  type NodeDisplayMoveOp,type NodeDisplayMovePreview} from '../../../packages/view-engine/src/index.js';
import {ReferenceSelect,type ReferenceOption} from './ReferenceSelect';
import {relationMoveConflict} from './move-conflict';
import {layerParticipants} from './layer-participants';
import {LayerTransitionEditor} from './LayerTransitionEditor';
import {DisplaySemantics} from './DisplaySemantics';
import type {MoveRelationEvidence} from './move-evidence-preview';
import {isSubmitEnter} from './keyboard-submit';
import type {EntityInputChannel,LiveInputReceipt,PositionInputChannel} from './live-input-coordinator';

export type LayerEditorAction=
  |{type:'add-layer';id:string;name:string;autoLayout:boolean}
  |{type:'set-layout';id:string;mode:'auto'|'manual'}
  |{type:'visibility';id:string;visible:boolean}
  |{type:'rename-layer';id:string;name:string}
  |{type:'remove-layer';id:string;expected:AuthoredDisplayConfig;revisionToken:string}
  |{type:'add-node';display:AuthoredViewNodeDisplay}
  |{type:'remove-node';id:string;entityId:string}
  |{type:'add-relation';display:AuthoredDisplayConfig['relationDisplays'][number]}
  |{type:'remove-relation';id:string;relationId:string}
  |{type:'remove-branch';displayId:string;branchId:string}
  |{type:'transitions';before:readonly AuthoredLayerTransition[];after:readonly AuthoredLayerTransition[]};

type Props={
  view:ViewDefinition;
  snapshot:GraphSnapshot;
  projection:GraphProjection;
  positions?:ReadonlyMap<string,{x:number;y:number}>;
  recordName:(id:string)=>string;
  relationName:(id:string)=>string;
  recordOptions:readonly ReferenceOption[];
  relationOptions:readonly ReferenceOption[];
  relationTypes?:readonly RelationTypeDefinition[];
  roleName:(relationId:string,role:string,semanticId?:string)=>string;
  relationEvidence:(id:string)=>MoveRelationEvidence|undefined;
  onAction:(action:LayerEditorAction,initial:AuthoredDisplayConfig)=>Promise<AuthoredDisplayConfig>;
  onPreviewRemoval:(id:string,config:AuthoredDisplayConfig)=>Promise<{blockers:string[];removal:ProjectLayerRemovalSummary}>;
  onRenameLayer?:(layerId:string,name:string,groupId:string,cancel:boolean,input?:LiveInputReceipt<string>)=>Promise<void>;
  nameDrafts?:EntityInputChannel;
  nameDraftKey?:(layerId:string)=>string;
  onReorderLayer?:(layerId:string,index:number)=>Promise<void>;
  onPosition?:(display:AuthoredViewNodeDisplay,position:{x:number;y:number},groupId:string,cancel:boolean,axis:'x'|'y',input?:LiveInputReceipt<string>)=>Promise<void>;
  onUnfix?:(display:AuthoredViewNodeDisplay)=>Promise<void>;
  positionDrafts?:PositionInputChannel;
  positionDraftKey?:(display:AuthoredViewNodeDisplay)=>string;
  revisionToken:string;
  onMove:(operation:NodeDisplayMoveOp,revisionToken:string)=>Promise<void>;
  onPreviewMove:(operation:NodeDisplayMoveOp,revisionToken:string)=>Promise<NodeDisplayMovePreview>;
  onHistory:(direction:'undo'|'redo')=>Promise<void>;
  onDraftChange?:(dirty:boolean)=>void;
  onOtherDraftChange?:(dirty:boolean)=>void;
  onPositionOtherDraftChange?:(dirty:boolean)=>void;
  onUntrackedDraftChange?:(dirty:boolean)=>void;
  onDraftInput?:()=>void;
  outcomePending?:boolean;
  inputRevision?:number;
  canUndo:boolean;
  canRedo:boolean;
  initialLayerId?:string;
  initialRecordId?:string;
  initialDisplay?:AuthoredDisplayConfig;
  focusNewLayerName?:boolean;
  focusReference?:'record'|'relation';
  onClose:()=>void;
};

const initialConfig=():AuthoredDisplayConfig=>({
  format:'mailuo-authored-display',version:1,layers:[],nodeDisplays:[],relationDisplays:[],
});
const newId=(prefix:string)=>`${prefix}:${crypto.randomUUID()}`;

export function authoredNodeDisplayName(display:AuthoredViewNodeDisplay,displays:readonly AuthoredViewNodeDisplay[],recordName:(id:string)=>string){
  const name=recordName(display.entityId);
  const matching=displays.filter(other=>other.layerId===display.layerId&&recordName(other.entityId)===name);
  return matching.length>1?`${name} · 同名第 ${matching.findIndex(item=>item.id===display.id)+1} 个`:name;
}

export function AuthoredLayerEditor({view,snapshot,projection,positions,recordName,relationName,recordOptions,relationOptions,relationTypes=[],roleName,relationEvidence,onAction,onPreviewRemoval,onRenameLayer,nameDrafts,nameDraftKey,onReorderLayer,onPosition,onUnfix,positionDrafts,positionDraftKey,revisionToken,onMove,onPreviewMove,onHistory,onDraftChange,onOtherDraftChange,onPositionOtherDraftChange,onUntrackedDraftChange,onDraftInput,outcomePending,inputRevision,canUndo,canRedo,initialLayerId,initialRecordId,initialDisplay,focusNewLayerName,focusReference,onClose}:Props){
  const inspection=useMemo(()=>inspectAuthoredDisplay(view),[view]);
  const [draft,setDraft]=useState<AuthoredDisplayConfig>(()=>{const base=inspection.status==='authored'?structuredClone(inspection.config):
    inspection.status==='absent'?(initialDisplay?structuredClone(initialDisplay):initialConfig()):initialConfig();
    return {...base,layers:base.layers.map(layer=>{const value=nameDraftKey?nameDrafts?.get(nameDraftKey(layer.id)):undefined;return value===undefined?layer:{...layer,name:value};})};});
  const [layerId,setLayerId]=useState(draft.layers.some(layer=>layer.id===initialLayerId)?initialLayerId!:draft.layers[0]?.id??'');
  // A projected layer is a creation proposal, never a live rename target.
  // Retain its bindings and positions when the author names it.
  const fromCanvas=inspection.status==='absent'?initialDisplay?.layers[0]:undefined;
  const [creating,setCreating]=useState(!!focusNewLayerName||!!fromCanvas||!draft.layers.length);
  const [newName,setNewName]=useState('');
  const [newLayerAutoLayout,setNewLayerAutoLayout]=useState(true);

  // A search suggestion is navigation. Only an explicit selection is a draft.
  const [recordChoice,setRecordChoice]=useState<string>();
  const recordId=recordChoice??initialRecordId??'';
  const [nodeId,setNodeId]=useState('');
  const [x,setX]=useState('');
  const [y,setY]=useState('');
  const [relationId,setRelationId]=useState('');
  const [visibleSemantics,setVisibleSemantics]=useState<readonly string[]|null>(null);
  const [bindings,setBindings]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false);
  const actionBusy=useRef(false);
  const [error,setError]=useState('');
  const [outcomeError,setOutcomeError]=useState(false);
  const outcomeMessage=useRef<string|undefined>(undefined);
  useEffect(()=>{if(!outcomePending&&outcomeError){const previous=outcomeMessage.current;outcomeMessage.current=undefined;setOutcomeError(false);const pending=!!layer&&!!nameDraftKey&&!!nameDrafts?.has(nameDraftKey(layer.id))||!!node&&!!positionDraftKey&&!!positionDrafts?.has(positionDraftKey(node));setError(value=>value===previous?(pending?'图层输入尚未生效，请按回车或继续修改以应用。':''):value);}},[outcomePending,outcomeError]);
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  const [removalCheck,setRemovalCheck]=useState<{pending:boolean;blockers:string[];removal?:ProjectLayerRemovalSummary}>({pending:false,blockers:[]});
  const removalGeneration=useRef(0);
  const removalBaseline=useRef<AuthoredDisplayConfig|undefined>(undefined);
  const removalRevision=useRef('');
  const [moveTarget,setMoveTarget]=useState('');
  const [moveX,setMoveX]=useState('');
  const [moveY,setMoveY]=useState('');
  const [moveDuplicate,setMoveDuplicate]=useState(false);
  const [moveTransitions,setMoveTransitions]=useState<string[]>([]);
  const [movePlan,setMovePlan]=useState<{preview:NodeDisplayMovePreview;token:string}>();
  const [transitionDraft,setTransitionDraft]=useState(false);
  const {focus:renameFocus,close:closeRename}=useViewInputFocus<{id:string;initial:string;composing:boolean}>(nameDrafts);
  const newNameComposing=useRef(false);
  const positionFocus=useRef<{id:string;initial:string;node:AuthoredViewNodeDisplay}|undefined>(undefined);
  useEffect(()=>()=>{if(positionFocus.current)positionDrafts?.close(positionFocus.current.id);},[positionDrafts]);
  const layerIndex=draft.layers.findIndex(item=>item.id===layerId);
  const layer=draft.layers[layerIndex];
  const layerLayoutMode=(()=>{try{return layer?authoredLayerLayoutMode(layer,draft.nodeDisplays.filter(node=>node.layerId===layer.id)):undefined;}catch{return 'unknown' as const;}})();
  function renameLayer(name:string,force=false){
    if(!layer||!onRenameLayer||inspection.status!=='authored')return;
    const saved=inspection.config.layers.find(item=>item.id===layer.id);if(!saved)return;
    const focus=renameFocus.current??{id:crypto.randomUUID(),initial:saved.name,composing:false};renameFocus.current=focus;
    const key=nameDraftKey?.(layer.id),input=key?(force?nameDrafts?.receipt(key):undefined)??nameDrafts?.accept(key,focus.id,name,focus.composing):undefined;
    const baseline=input?nameDrafts?.captureBaseline(input,saved.name):focus.initial;
    if(!name.trim()){if(input)nameDrafts?.settle(input,'failed');setError('请输入图层名称。');return;}
    if(focus.composing)return;
    void onRenameLayer(layer.id,name,input?.groupId??focus.id,name===baseline,input).then(()=>{
      setError('');
    }).catch(cause=>{
      outcomeMessage.current=cause instanceof ProjectEditOutcomeError?cause.message:undefined;setOutcomeError(cause instanceof ProjectEditOutcomeError);
      setError(projectEditFailureMessage(cause,`图层名称尚未生效：${String(cause)}`));
    });
  }
  const removal=confirmRemoval?removalCheck.removal:undefined;
  const affectedLayers=removal&&new Set(removal.affectedLayers);
  const node=draft.nodeDisplays.find(item=>item.id===nodeId&&item.layerId===layerId);
  const relation=snapshot.relations.get(relationId);
  const layerNodes=draft.nodeDisplays.filter(item=>item.layerId===layerId);
  const existingAppearances=recordId?layerNodes.filter(node=>node.entityId===recordId).length:0;
  const layerRelations=draft.relationDisplays.filter(item=>item.layerId===layerId);
  const otherVisibleLayers=draft.layers.filter(item=>item.id!==layerId&&item.visible).length;
  const layerSummary=useRef<HTMLDivElement>(null);
  const focusNewLayer=useRef<string|undefined>(undefined);
  useLayoutEffect(()=>{
    const requested=focusNewLayer.current;if(!requested)return;
    focusNewLayer.current=undefined;
    if(requested===layer?.id)layerSummary.current?.focus();
  },[layer?.id]);
  function nodePoint(display:AuthoredViewNodeDisplay|undefined){
    if(!display)return undefined;
    const owner=draft.layers.find(item=>item.id===display.layerId);
    try{if(owner&&authoredLayerLayoutMode(owner,draft.nodeDisplays.filter(node=>node.layerId===owner.id))==='auto')return positions?.get(display.id)??display.position;}
    catch{/* An unknown marker remains unavailable for edits. */}
    return display.position;
  }

  function nodeLabel(display:AuthoredViewNodeDisplay){
    return authoredNodeDisplayName(display,draft.nodeDisplays,recordName);
  }
  function transitionLabel(id:string){
    const route=draft.transitions?.find(candidate=>candidate.id===id);
    return route?[route.upperNodeDisplayId,route.lowerNodeDisplayId].map(nodeId=>{
      const display=draft.nodeDisplays.find(candidate=>candidate.id===nodeId);
      return display?nodeLabel(display):'未找到的节点';
    }).join(' ↔ '):'未找到的对应';
  }

  function pickNode(display:AuthoredViewNodeDisplay|undefined){
    setNodeId(display?.id??'');
    const key=display&&positionDraftKey?positionDraftKey(display):undefined,storedX=key?positionDrafts?.getAxis(key,'x'):undefined,storedY=key?positionDrafts?.getAxis(key,'y'):undefined;
    const point=nodePoint(display);
    setX(storedX??(point?String(point.x):''));
    setY(storedY??(point?String(point.y):''));
    setError(storedX!==undefined||storedY!==undefined?'坐标输入尚未生效，请按回车或继续修改以应用。':'');
    setMoveTarget('');setMoveX(point?String(point.x):'');
    setMoveY(point?String(point.y):'');setMoveDuplicate(false);setMoveTransitions([]);setMovePlan(undefined);
  }
  function selectLayer(id:string){
    removalGeneration.current++;setLayerId(id);pickNode(undefined);
    if(recordChoice!==undefined)setRecordChoice('');
    setRelationId('');setVisibleSemantics(null);setBindings({});setConfirmRemoval(false);
  }
  function reorderLayer(id:string,index:number){
    setDraft(moveAuthoredLayer(draft,id,index));
    if(onReorderLayer&&inspection.status==='authored'&&inspection.config.layers.some(item=>item.id===id))
      void onReorderLayer(id,index).catch(cause=>setError(projectEditFailureMessage(cause,`图层顺序尚未生效：${String(cause)}`)));
  }
  async function perform(action:LayerEditorAction):Promise<AuthoredDisplayConfig>{
    if(actionBusy.current)throw Error('请等待当前图层操作完成');
    actionBusy.current=true;setBusy(true);setError('');
    try{const result=await onAction(action,draft);setDraft(result);return result;}
    catch(cause){setError(String(cause));throw cause;}
    finally{actionBusy.current=false;setBusy(false);}
  }
  async function addLayer(){
    const name=newName.trim();
    if(!name||actionBusy.current)return;
    const id=fromCanvas?.id??newId('layer');
    const origin=document.activeElement;
    try{
      await perform(fromCanvas?{type:'rename-layer',id,name}:{type:'add-layer',id,name,autoLayout:newLayerAutoLayout});
      setNewName('');setNewLayerAutoLayout(true);setCreating(false);
      if(document.activeElement===origin||document.activeElement===document.body)focusNewLayer.current=id;
      selectLayer(id);
    }catch{/* Keep the input on failure. */}
  }
  const focusBinding=useRef<string|undefined>(undefined);
  async function addObject(id=recordId,participantKey?:string){
    if(!layer||!snapshot.records.has(id)||actionBusy.current)return;
    const display={id:newId('node'),entityId:id,layerId};
    const origin=document.activeElement;
    try{
      const result=await perform({type:'add-node',display});
      const added=result.nodeDisplays.find(item=>item.id===display.id&&item.layerId===layerId&&item.entityId===id);
      if(!added)return;
      pickNode(added);
      if(id===recordId)setRecordChoice('');
      if(participantKey){
        if(document.activeElement===origin||document.activeElement===document.body)focusBinding.current=participantKey;
        setBindings(previous=>({...previous,[participantKey]:added.id}));
      }
    }catch{/* Reuse the normal node action and preserve all pending choices on failure. */}
  }
  function setBinding(key:string,value:string|undefined){
    setBindings(previous=>{
      const next={...previous};
      if(value===undefined)delete next[key];else next[key]=value;
      return next;
    });
  }
  async function removeNode(){
    if(!node)return;
    if(draft.transitions?.some(route=>route.upperNodeDisplayId===node.id||route.lowerNodeDisplayId===node.id)){
      setError('请先移除引用此节点显示的层间对应');return;
    }
    if(draft.relationDisplays.some(display=>display.branches.some(branch=>branch.nodeDisplayId===node.id))){
      setError('请先移除引用此节点显示的关系显示');return;
    }
    try{await perform({type:'remove-node',id:node.id,entityId:node.entityId});pickNode(undefined);}catch{/* Preserve the selection. */}
  }
  function savePosition(fixed:boolean){
    if(!node)return;
    const point={x:Number(x),y:Number(y)};
    if(fixed&&(!x.trim()||!y.trim()||!Number.isFinite(point.x)||!Number.isFinite(point.y))){
      setError('请输入有限的横、纵坐标');return;
    }
    const updated={...node,fixed};
    if(fixed)updated.position=point;
    else delete updated.position;
    setDraft({...draft,nodeDisplays:draft.nodeDisplays.map(display=>display.id===node.id?updated:display)});
    pickNode(updated);setError('');
  }
  function changePosition(axis:'x'|'y',raw:string,retry?:LiveInputReceipt<string>){
    if(axis==='x')setX(raw);else setY(raw);
    if(!node||!onPosition||inspection.status!=='authored'||!inspection.config.nodeDisplays.some(item=>item.id===node.id))return;
    const nextX=axis==='x'?raw:x,nextY=axis==='y'?raw:y,point={x:Number(nextX),y:Number(nextY)};
    const key=positionDraftKey?.(node),saved=inspection.config.nodeDisplays.find(item=>item.id===node.id)??node;
    const focus=retry?{id:retry.groupId,initial:axis==='x'?x:y,node:structuredClone(saved)}:positionFocus.current??{id:crypto.randomUUID(),initial:axis==='x'?x:y,node:structuredClone(saved)};if(!retry)positionFocus.current=focus;
    const input=retry??(key?positionDrafts?.accept(key,axis,focus.id,{x:nextX,y:nextY}):undefined),initial=input?positionDrafts?.captureBaseline(input,String(nodePoint(saved)?.[axis]??focus.initial)):focus.initial;
    if(!nextX.trim()||!nextY.trim()||!Number.isFinite(point.x)||!Number.isFinite(point.y)){if(input)positionDrafts?.settleIncomplete(input);setError('请输入有效的坐标，当前输入尚未生效。');return;}
    const updated=raw===initial&&!retry?focus.node:{...node,position:point,fixed:true};setDraft({...draft,nodeDisplays:draft.nodeDisplays.map(item=>item.id===node.id?updated:item)});
    if(!moveTarget){setMoveX(nextX);setMoveY(nextY);}setError('');
    if(input)positionDrafts?.preparePublish(input);void onPosition(node,point,focus.id,raw===initial,axis,input).then(()=>{if(input)positionDrafts?.settle(input,'applied');}).catch(cause=>{if(!input||positionDrafts?.settle(input,cause instanceof ProjectEditOutcomeError?'unknown':'failed')){outcomeMessage.current=cause instanceof ProjectEditOutcomeError?cause.message:undefined;setOutcomeError(cause instanceof ProjectEditOutcomeError);setError(projectEditFailureMessage(cause,`坐标尚未生效：${String(cause)}`));}});
  }

  const participants=relation?layerParticipants(relation.roles,layerNodes,bindings):[];
  const unresolvedParticipants=participants.filter(item=>item.value===undefined);
  const hasDisplayedParticipant=participants.some(item=>!!item.value);
  async function addRelation(){
    if(!layer||!relation||unresolvedParticipants.length||!hasDisplayedParticipant)return;
    const branches:AuthoredRelationBranch[]=participants.flatMap(({role,id,value})=>
      value?[{id:newId('branch'),role,participantId:id,nodeDisplayId:value}]:[]);
    if(!branches.length){setError('请为要显示的角色选择已有节点');return;}
    const display={id:newId('display'),relationId:relation.id,layerId,branches,...(visibleSemantics?{mailuoVisibleSemanticIds:[...visibleSemantics]}:{})};
    try{await perform({type:'add-relation',display});setRelationId('');setVisibleSemantics(null);setBindings({});}catch{/* Preserve the selection. */}
  }
  async function restore(direction:'undo'|'redo'){
    setBusy(true);setError('');
    try{await onHistory(direction);}
    catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }

  const baseline=inspection.status==='authored'?inspection.config:initialDisplay;
  const hasChanges=baseline?JSON.stringify(baseline)!==JSON.stringify(draft):!!draft.layers.length;
  const hasOtherChanges=inspection.status==='authored'?JSON.stringify(inspection.config)!==JSON.stringify({...draft,layers:draft.layers.map(item=>{
    const original=inspection.config.layers.find(layer=>layer.id===item.id);return original?{...item,name:original.name}:item;
  })}):hasChanges;
  useEffect(()=>{
    // A removal or move preview belongs to one revision. Visibility commands
    // from the layer list can change it while this panel is still mounted.
    removalGeneration.current++;
    setConfirmRemoval(false);setMovePlan(undefined);
  },[revisionToken]);
  const inspectionSignature=inspection.status==='authored'?JSON.stringify(inspection.config):'';
  useEffect(()=>{
    if(!onRenameLayer||inspection.status!=='authored')return;const config=inspection.config;
    setDraft(previous=>{
        const layers=config.layers.map(saved=>{const local=previous.layers.find(item=>item.id===saved.id),input=nameDraftKey?nameDrafts?.get(nameDraftKey(saved.id)):undefined;return input!==undefined?{...saved,name:input}:renameFocus.current&&local?{...saved,name:local.name}:saved;});
        const nodeDisplays=config.nodeDisplays.map(saved=>{const local=previous.nodeDisplays.find(item=>item.id===saved.id);return positionFocus.current?.node.id===saved.id&&local?{...saved,position:local.position,fixed:local.fixed}:saved;});
        return {...config,layers,nodeDisplays};
    });
    if(!positionFocus.current){const saved=config.nodeDisplays.find(item=>item.id===nodeId);if(saved){const key=positionDraftKey?.(saved),point=nodePoint(saved);setX((key&&positionDrafts?.getAxis(key,'x'))??(point?String(point.x):''));setY((key&&positionDrafts?.getAxis(key,'y'))??(point?String(point.y):''));if(!moveTarget){setMoveX(point?String(point.x):'');setMoveY(point?String(point.y):'');}}}
  },[inspectionSignature,inputRevision,positions]);
  // The toolbar and panel share history. Reconcile their committed target
  // here, so a removed layer never falls back to the first option in a select.
  useLayoutEffect(()=>{
    if(busy)return;
    if(layerId&&!layer){onClose();return;}
    if(nodeId&&!node)pickNode(undefined);
  },[busy,layerId,layer,nodeId,node,onClose]);
  const nodePosition=nodePoint(node);
  const hasPendingSelection=!!newName||!!recordChoice||!!relationId||!!moveTarget||transitionDraft;
  const hasInputDraft=busy||hasChanges||hasPendingSelection||
    !!node&&(x!==(nodePosition?.x.toString()??'')||y!==(nodePosition?.y.toString()??'')||
      moveX!==(nodePosition?.x.toString()??'')||moveY!==(nodePosition?.y.toString()??''));
  useEffect(()=>{onDraftChange?.(hasInputDraft);return ()=>onDraftChange?.(false);},[hasInputDraft,onDraftChange]);
  const hasOtherInputDraft=busy||hasOtherChanges||hasPendingSelection||
    !!node&&(x!==(nodePosition?.x.toString()??'')||y!==(nodePosition?.y.toString()??'')||
      moveX!==(nodePosition?.x.toString()??'')||moveY!==(nodePosition?.y.toString()??''));
  useEffect(()=>{onOtherDraftChange?.(hasOtherInputDraft);return ()=>onOtherDraftChange?.(false);},[hasOtherInputDraft,onOtherDraftChange]);
  const positionOnly=inspection.status==='authored'?{...draft,nodeDisplays:draft.nodeDisplays.map(item=>{
    const saved=inspection.config.nodeDisplays.find(value=>value.id===item.id),key=positionDraftKey?.(item);if(!saved||!key||!positionDrafts?.has(key))return item;
    const next={...item};if(saved.position)next.position=structuredClone(saved.position);else delete next.position;if(saved.fixed!==undefined)next.fixed=saved.fixed;else delete next.fixed;return next;
  })}:draft;
  const selectedPositionPending=!!node&&!!positionDraftKey&&!!positionDrafts?.has(positionDraftKey(node));
  const hasPositionOtherDraft=busy||(inspection.status==='authored'?JSON.stringify(inspection.config)!==JSON.stringify(positionOnly):hasChanges)||hasPendingSelection||
    !!node&&!selectedPositionPending&&(x!==(nodePosition?.x.toString()??'')||y!==(nodePosition?.y.toString()??'')||moveX!==(nodePosition?.x.toString()??'')||moveY!==(nodePosition?.y.toString()??''));
  useEffect(()=>{onPositionOtherDraftChange?.(hasPositionOtherDraft);return ()=>onPositionOtherDraftChange?.(false);},[hasPositionOtherDraft,onPositionOtherDraftChange]);
  const trackedOnly=inspection.status==='authored'?{...positionOnly,layers:positionOnly.layers.map(item=>{const saved=inspection.config.layers.find(value=>value.id===item.id),key=nameDraftKey?.(item.id);return saved&&key&&nameDrafts?.has(key)?{...item,name:saved.name}:item;})}:positionOnly;
  const untracked=busy||(inspection.status==='authored'?JSON.stringify(inspection.config)!==JSON.stringify(trackedOnly):hasChanges)||hasPendingSelection||!!node&&((!selectedPositionPending&&(x!==(nodePosition?.x.toString()??'')||y!==(nodePosition?.y.toString()??'')))||moveX!==(nodePosition?.x.toString()??'')||moveY!==(nodePosition?.y.toString()??''));
  useEffect(()=>{onUntrackedDraftChange?.(untracked);return ()=>onUntrackedDraftChange?.(false);},[untracked,onUntrackedDraftChange]);
  async function previewMove(){
    if(busy)return;
    setBusy(true);
    try{
      if(hasChanges)throw Error('请先保存或取消当前图层修改，再预览移动。');
      if(!node||!moveTarget||!moveX.trim()||!moveY.trim())throw Error('请选择目标图层并输入目标位置。');
      const operation:NodeDisplayMoveOp={type:'node-display.move',id:node.id,targetLayerId:moveTarget,
        x:Number(moveX),y:Number(moveY),expectedEntityId:node.entityId,
        ...(moveDuplicate?{duplicate:'keep-both'}:{}),...(moveTransitions.length?{removeTransitions:moveTransitions}:{})};
      setMovePlan({preview:await onPreviewMove(operation,revisionToken),token:revisionToken});setError('');
    }catch(cause){setMovePlan(undefined);setError(String(cause));}finally{setBusy(false);}
  }
  async function commitMove(){
    if(!movePlan?.preview.canCommit||busy)return;
    setBusy(true);setError('');
    try{await onMove(movePlan.preview.operation,movePlan.token);onClose();}
    catch(cause){setError(String(cause));}
    finally{setBusy(false);}
  }
  return <aside className="inspector authored-layer-editor" aria-label="图层编辑器" onChangeCapture={()=>onDraftInput?.()}>
    <div className="inspector-title"><span>图层编辑</span><button type="button" aria-label="关闭图层编辑" disabled={busy} onClick={onClose}>×</button></div>
    <div className="form">
      {inspection.status==='occupied'?<p role="alert">当前视图的作者图层字段由其他扩展占用。</p>:<>
        {creating?<fieldset className="layer-editor-group" disabled={busy}>
          <legend>{fromCanvas?'当前画布 · '+draft.nodeDisplays.length+' 个节点':'图层'}</legend>
          <label className="field">新图层名称<input autoFocus value={newName} onCompositionStart={()=>{newNameComposing.current=true;}} onCompositionEnd={()=>{newNameComposing.current=false;}} onKeyDown={event=>{if(isSubmitEnter(event,newNameComposing.current)&&newName.trim()&&!busy){event.preventDefault();event.stopPropagation();addLayer();}}} onChange={event=>setNewName(event.target.value)}/></label>
          {!fromCanvas&&<label><input type="checkbox" checked={newLayerAutoLayout} onChange={event=>setNewLayerAutoLayout(event.target.checked)}/>默认为节点自动选择最优位置</label>}
          <EditButton type="button" className="zoom-chip" disabled={!newName.trim()} onAction={addLayer}>{fromCanvas?'将画布保存为图层':'添加图层'}</EditButton>
        </fieldset>:<fieldset className="layer-editor-group" disabled={busy}>
          <legend>图层</legend>
          {!!draft.layers.length&&<label className="field">正在编辑的图层<select value={layerId} onChange={event=>selectLayer(event.target.value)}>
            {draft.layers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>}
          <button type="button" className="zoom-chip" disabled={hasInputDraft} onClick={()=>setCreating(true)}>新建图层</button>
        </fieldset>}
        {!creating&&!fromCanvas&&layer&&<>
          <div className="layer-editor-summary" ref={layerSummary} tabIndex={-1} role="status">
            <strong>{layer.name}</strong>{!layer.visible&&' · 已隐藏'} · {layerNodes.length} 个节点 · {layerRelations.length} 条关系{otherVisibleLayers>0&&` · 另有 ${otherVisibleLayers} 层可见`}
          </div>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend className="sr-only">引用已有记录</legend>
            {initialRecordId&&recordChoice===undefined&&<p className="help">将此记录显示在「{layer.name}」{layer.visible?'':'（已隐藏）'}。添加显示会沿用原记录。</p>}
            <ReferenceSelect label="引用已有记录" autoFocus={!!initialRecordId||focusReference==='record'} value={recordId} onChange={setRecordChoice} placeholder="选择记录"
              options={recordOptions}/>
            <EditButton type="button" className="zoom-chip" disabled={!recordId} onAction={addObject}>
              {existingAppearances?'本层已有 '+existingAppearances+' 处 · 再显示一处':'添加节点'}
            </EditButton>
          </fieldset>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend className="sr-only">引用已有关系</legend>
            <ReferenceSelect label="引用已有关系" autoFocus={focusReference==='relation'} value={relationId} onChange={value=>{setRelationId(value);setVisibleSemantics(null);setBindings({});}} placeholder="选择关系"
              options={relationOptions}/>
            {!!relation?.mailuoSemantics?.items.length&&<DisplaySemantics
              key={relation.id} visibleIds={visibleSemantics} layerName={layer.name}
              relation={relation} types={relationTypes} name={recordName}
              save={async ids=>setVisibleSemantics(ids)}/>}
            {participants.map(({role,id,key,matches,value})=>{
              const label=roleName(relationId,role)+' · '+recordName(id);
              if(!matches.length)return <div role="group" aria-label={label} className="field layer-missing-role" key={key}>
                <span>{label}</span>
                <div>
                  <EditButton className="zoom-chip" disabled={!snapshot.records.has(id)}
                    onAction={()=>addObject(id,key)}>引用到本层</EditButton>
                  <button type="button" className="zoom-chip" aria-pressed={value===''}
                    onClick={()=>setBinding(key,value===''?undefined:'')}>暂不显示</button>
                </div>
              </div>;
              let pending='__pending__';while(matches.some(item=>item.id===pending))pending+='_';
              return <label className="field" key={key}>{label}
                <select value={value??pending} onChange={event=>setBinding(key,event.target.value)}
                  ref={control=>{
                    if(control&&!busy&&focusBinding.current===key){
                      focusBinding.current=undefined;control.focus();
                    }
                  }}>
                  <option value={pending} disabled>请选择显示位置</option>
                  <option value="">暂不显示</option>
                  {matches.map(item=><option key={item.id} value={item.id}>
                    {layer.name} · {nodeLabel(item)}
                  </option>)}
                </select>
              </label>;
            })}
            {!!unresolvedParticipants.length&&<p role="status">还有 {unresolvedParticipants.length} 个角色待选</p>}
            {!!relationId&&!unresolvedParticipants.length&&!hasDisplayedParticipant&&<p role="status">请至少选择一个角色的节点显示。</p>}
            <EditButton type="button" className="zoom-chip" disabled={!relationId||!!unresolvedParticipants.length||!hasDisplayedParticipant} onAction={addRelation}>添加连线</EditButton>
          </fieldset>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend>图层属性</legend>
            <label className="field">图层名称<input value={layer.name} onFocus={()=>{const saved=inspection.status==='authored'?inspection.config.layers.find(item=>item.id===layer.id):undefined;renameFocus.current={id:crypto.randomUUID(),initial:saved?.name??layer.name,composing:false};}} onBlur={closeRename} onCompositionStart={()=>{if(renameFocus.current)renameFocus.current.composing=true;}} onCompositionEnd={event=>{if(renameFocus.current)renameFocus.current.composing=false;renameLayer(event.currentTarget.value);}} onKeyDown={event=>{const key=nameDraftKey?.(layer.id);if(key&&nameDrafts?.has(key)&&isSubmitEnter(event,!!renameFocus.current?.composing)){event.preventDefault();event.stopPropagation();renameLayer(event.currentTarget.value,true);}}} onChange={event=>{
              const name=event.target.value;
              setDraft({...draft,layers:draft.layers.map(item=>item.id===layerId?{...item,name}:item)});
              renameLayer(name);
            }}/></label>
            <label><input type="checkbox" disabled={layerLayoutMode==='unknown'} checked={layerLayoutMode==='auto'} onChange={event=>{
              void perform({type:'set-layout',id:layer.id,mode:event.target.checked?'auto':'manual'}).catch(()=>{});
            }}/>自动排布</label>
            {layerLayoutMode==='unknown'&&<p role="alert">图层排布设置包含无法识别的数据。</p>}
            {nameDraftKey&&nameDrafts?.has(nameDraftKey(layer.id))&&!outcomePending&&<p role="status">图层名称尚未生效，按回车或继续修改以应用。</p>}
            <div className="layer-order-controls" aria-label="图层顺序">
              <span>第 {layerIndex+1} 层，共 {draft.layers.length} 层</span>
              <button type="button" className="zoom-chip" disabled={layerIndex===0} onClick={()=>reorderLayer(layer.id,layerIndex-1)}>上移图层</button>
              <button type="button" className="zoom-chip" disabled={layerIndex===draft.layers.length-1} onClick={()=>reorderLayer(layer.id,layerIndex+1)}>下移图层</button>
              <button type="button" className="zoom-chip destructive-action" onClick={()=>{const captured=structuredClone(draft),generation=++removalGeneration.current;removalBaseline.current=captured;removalRevision.current=revisionToken;setConfirmRemoval(true);setRemovalCheck({pending:true,blockers:[]});void onPreviewRemoval(layer.id,captured).then(result=>{if(removalGeneration.current===generation)setRemovalCheck({pending:false,...result});}).catch(cause=>{if(removalGeneration.current===generation)setRemovalCheck({pending:false,blockers:[String(cause)]});});}}>删除图层</button>
            </div>
            {confirmRemoval&&<section className="layer-remove-preview" aria-label="删除图层影响">
              {removal&&<>
              <p>移除「{layer.name}」后，当前视图将少 {removal.nodes} 个节点显示、{removal.relations} 个关系显示。其余关系显示将移除 {removal.branches} 条分支。</p>
              {!!affectedLayers?.size&&<p>受影响的其他图层：{draft.layers.filter(item=>affectedLayers.has(item.id)).map(item=>item.name).join('、')}。</p>}
              {!!removal.transitions&&<p>涉及此图层的 {removal.transitions} 组层间对应也会移除。</p>}
              <p>此图层及被移除显示的局部样式会一并移除；仅匹配此层的样式规则 {removal.removedStyleRules} 条也会移除。</p>
              <p>共享记录、关系和来源仍保留。</p>
              </>}
              {removalCheck.pending&&<p role="status">正在检查关联资料…</p>}
              {removalCheck.blockers.map((blocker,index)=><p role="alert" key={index}>{blocker}</p>)}
              <button type="button" className="zoom-chip destructive-action" disabled={!removal||removalCheck.pending||!!removalCheck.blockers.length} onClick={()=>{
                void perform({type:'remove-layer',id:layer.id,expected:removalBaseline.current??draft,revisionToken:removalRevision.current}).then(config=>selectLayer(config.layers[Math.min(layerIndex,config.layers.length-1)]?.id??'')).catch(()=>{});
              }}>确认移除图层</button>{' '}
              <button type="button" className="zoom-chip" onClick={()=>{removalGeneration.current++;setConfirmRemoval(false);}}>保留图层</button>
            </section>}
          </fieldset>
          <LayerTransitionEditor config={draft} nodeName={nodeLabel} busy={busy} onDraftChange={setTransitionDraft} onChange={async transitions=>{await perform({type:'transitions',before:draft.transitions??[],after:transitions});}}/>
          <fieldset className="layer-editor-group" disabled={busy}>
            <legend>节点显示</legend>
            <label className="field">当前节点显示<select value={nodeId} onChange={event=>pickNode(draft.nodeDisplays.find(item=>item.id===event.target.value))}>
              <option value="">选择节点显示</option>
              {layerNodes.map(item=><option key={item.id} value={item.id}>
                {nodeLabel(item)}
              </option>)}
            </select></label>
            {node&&<>
              <div className="record-position-coordinates">
                <label className="field">横坐标<input type="number" step="any" value={x} onFocus={()=>{const saved=inspection.status==='authored'?inspection.config.nodeDisplays.find(item=>item.id===node.id):undefined;positionFocus.current={id:crypto.randomUUID(),initial:String(nodePoint(saved)?.x??x),node:structuredClone(saved??node)};}} onBlur={()=>{if(positionFocus.current)positionDrafts?.close(positionFocus.current.id);positionFocus.current=undefined;}} onKeyDown={event=>{const key=positionDraftKey?.(node),input=key&&positionDrafts?.receipt(key,'x');if(input&&isSubmitEnter(event)){event.preventDefault();event.stopPropagation();changePosition('x',event.currentTarget.value,input);}}} onChange={event=>changePosition('x',event.target.value)}/></label>
                <label className="field">纵坐标<input type="number" step="any" value={y} onFocus={()=>{const saved=inspection.status==='authored'?inspection.config.nodeDisplays.find(item=>item.id===node.id):undefined;positionFocus.current={id:crypto.randomUUID(),initial:String(nodePoint(saved)?.y??y),node:structuredClone(saved??node)};}} onBlur={()=>{if(positionFocus.current)positionDrafts?.close(positionFocus.current.id);positionFocus.current=undefined;}} onKeyDown={event=>{const key=positionDraftKey?.(node),input=key&&positionDrafts?.receipt(key,'y');if(input&&isSubmitEnter(event)){event.preventDefault();event.stopPropagation();changePosition('y',event.currentTarget.value,input);}}} onChange={event=>changePosition('y',event.target.value)}/></label>
              </div>
              {(!onPosition||inspection.status!=='authored'||!inspection.config.nodeDisplays.some(item=>item.id===node.id))&&<button type="button" className="zoom-chip" onClick={()=>savePosition(true)}>固定此显示</button>}{' '}
              {!onPosition&&<button type="button" className="zoom-chip" disabled={!node.position} onClick={()=>{
                if(onUnfix&&inspection.status==='authored'&&inspection.config.nodeDisplays.some(item=>item.id===node.id)){
                  const updated={...node,fixed:false};delete updated.position;setDraft({...draft,nodeDisplays:draft.nodeDisplays.map(item=>item.id===node.id?updated:item)});pickNode(updated);
                  void onUnfix(node).catch(cause=>setError(projectEditFailureMessage(cause,`坐标尚未生效：${String(cause)}`)));
                }else savePosition(false);
              }}>解除固定</button>}
              <EditButton type="button" className="zoom-chip" onAction={removeNode}>移除节点显示</EditButton>
              {draft.layers.length>1&&<fieldset className="layer-editor-group">
                <legend>移动到其他图层</legend>
                <label className="field">目标图层<select value={moveTarget} onChange={event=>{setMoveTarget(event.target.value);setMovePlan(undefined);}}>
                  <option value="">选择目标图层</option>
                  {draft.layers.filter(item=>item.id!==node.layerId).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                <div className="record-position-coordinates">
                  <label className="field">目标横坐标<input type="number" step="any" value={moveX} onChange={event=>{setMoveX(event.target.value);setMovePlan(undefined);}}/></label>
                  <label className="field">目标纵坐标<input type="number" step="any" value={moveY} onChange={event=>{setMoveY(event.target.value);setMovePlan(undefined);}}/></label>
                </div>
                <EditButton type="button" className="zoom-chip" onAction={()=>previewMove()}>预览移动</EditButton>
                {movePlan&&<section aria-label="移动影响预览">
                  <p>{movePlan.preview.entityLabel}：{movePlan.preview.sourceLayerLabel} → {movePlan.preview.targetLayerLabel}。</p>
                  <p>关联 {movePlan.preview.relations.length} 条关系、{movePlan.preview.transitions.length} 条层间对应；节点资料和来源保留。</p>
                  {movePlan.preview.relations.map(item=>{
                    const change=formatNodeDisplayMoveLayers(item,draft.layers);
                    const display=draft.relationDisplays.find(candidate=>candidate.id===item.displayId);
                    const roles=[...new Set(display?.branches.filter(branch=>item.branchIds.includes(branch.id)).map(branch=>roleName(item.relationId,branch.role,branch.semanticId))??[])];
                    const evidence=relationEvidence(item.relationId);
                    return <div key={item.displayId}>
                      <p>{relationName(item.relationId)}{roles.length?` · ${roles.join('、')}`:''}：{change.before} → {change.after}</p>
                      {!!evidence?.sources.length&&<p>来源：{evidence.sources.map(source=>source.name).join('、')}</p>}
                      {evidence?.citations.map(citation=><p key={citation.id}>引文：{citation.sourceName} · {citation.status==='verified'?'已标记核验':'待核验'}</p>)}
                      {evidence?.citationState==='unavailable'&&<p>当前工作区未提供引文索引。</p>}
                      {evidence?.citationState==='error'&&<p role="alert">无法读取引文资源，请先检查来源数据。</p>}
                    </div>;
                  })}
                  {movePlan.preview.transitions.map(item=>{
                    const change=formatNodeDisplayMoveLayers(item,draft.layers);
                    return <p key={item.transitionId}>导航对应 {transitionLabel(item.transitionId)}：{change.before} → {change.after}{item.becomesSameLayer?'，需要处理':''}</p>;
                  })}
                  {movePlan.preview.conflicts.map(conflict=>conflict.kind==='duplicate-node-display'?<label className="field" key="duplicate">
                    <input type="checkbox" checked={moveDuplicate} onChange={event=>{setMoveDuplicate(event.target.checked);setMovePlan(undefined);}}/>
                    目标图层已有同一节点，保留两次显示
                  </label>:conflict.kind==='transition-same-layer'?<label className="field" key={conflict.transitionId}>
                    <input type="checkbox" checked={moveTransitions.includes(conflict.transitionId)} onChange={event=>{
                      setMoveTransitions(previous=>event.target.checked?[...previous,conflict.transitionId]:previous.filter(id=>id!==conflict.transitionId));setMovePlan(undefined);
                    }}/>
                    移除移动后处于同层的导航对应：{transitionLabel(conflict.transitionId)}
                  </label>:<p role="alert" key={conflict.id}>{relationMoveConflict(conflict,relationName(conflict.relationId),draft.layers)}</p>)}
                  {!movePlan.preview.canCommit&&<p>选择处理方式后再次预览，或取消移动。</p>}
                  <EditButton type="button" className="primary" disabled={!movePlan.preview.canCommit} onAction={()=>commitMove()}>确认移动</EditButton>
                </section>}
              </fieldset>}
            </>}
          </fieldset>
          {!!layerRelations.length&&<fieldset className="layer-editor-group" disabled={busy}>
            <legend>关系显示</legend>
            <ul className="layer-display-list">
              {layerRelations.map(display=><li key={display.id}>
                {relationName(display.relationId)} · {display.branches.length} 条分支{' '}
                <button type="button" className="zoom-chip" onClick={()=>{
                  void perform({type:'remove-relation',id:display.id,relationId:display.relationId}).catch(()=>{});
                }}>移除显示</button>
              </li>)}
            </ul>
          </fieldset>}
        </>}
      </>}
    </div>
    <footer className="layer-editor-footer">
      {error&&<p role="alert">{error}</p>}
      <button type="button" className="zoom-chip" disabled={busy} onClick={()=>{if(creating&&!fromCanvas&&draft.layers.length){setCreating(false);setNewName('');setNewLayerAutoLayout(true);}else onClose();}}>取消</button>
      {!confirmRemoval&&inspection.status==='authored'&&!hasChanges&&<>
        <EditButton type="button" className="zoom-chip" disabled={busy||hasInputDraft||!canUndo} onAction={()=>restore('undo')}>撤销上一步</EditButton>
        <EditButton type="button" className="zoom-chip" disabled={busy||hasInputDraft||!canRedo} onAction={()=>restore('redo')}>重做上一步</EditButton>
      </>}
    </footer>
  </aside>;
}
