import type {WorkspaceEditor,EditOperation} from '../../command-engine/src/index.js';
import type {AuthoredDisplayConfig,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,createInitialAuthoredLayer,readAuthoredDisplay,type ViewEditor} from '../../view-engine/src/index.js';
import {planQuickRecord} from './default-authoring.js';
import {stageLayerAuthoring,type LayerCreationInput} from './layer-authoring.js';
import {sameValue} from './value-equality.js';

export type CanvasNodeIdKind='record'|'type'|'node-display'|'layer';
export type CanvasNodeIdFactory=(kind:CanvasNodeIdKind)=>string;
export type CanvasNodeTarget={kind:'initial'}|{kind:'existing';layerId:string;visible:boolean;/** The layer is shown by navigation even though its persisted visibility is false. */revealed?:boolean};
export interface CanvasNodeCreationInput {target:CanvasNodeTarget;position:{x:number;y:number};name:string;}
export interface CanvasNodeBaseline {
  graphRevision:number;graph:ReturnType<WorkspaceEditor['exportSession']>;view:ReturnType<ViewEditor['exportSession']>;target:CanvasNodeTarget;
}
export interface CanvasNodeCreationPlan {input:LayerCreationInput;recordId:string;displayId:string;layerId:string;typeId:string;baseline:CanvasNodeBaseline;}

/** Capture when the user picks a point, before opening the naming draft. */
export function captureCanvasNodeBaseline(editor:WorkspaceEditor,viewEditor:ViewEditor,target:CanvasNodeTarget):CanvasNodeBaseline{
  const graph=editor.exportSession();
  return {graphRevision:graph.current.revision,graph,view:viewEditor.exportSession(),target:structuredClone(target)};
}

/** Reject a draft or plan when the graph, view, active target or effective visibility changed. */
export function assertCanvasNodeBaseline(editor:WorkspaceEditor,viewEditor:ViewEditor,baseline:CanvasNodeBaseline,currentTarget:CanvasNodeTarget):void{
  const graph=editor.exportSession(),view=viewEditor.exportSession();
  if(graph.current.revision!==baseline.graphRevision||!sameValue(graph,baseline.graph)||!sameValue(view,baseline.view)||!sameValue(currentTarget,baseline.target))
    throw Error('画布或当前图层已变化，请重新选择位置。');
}

function randomId(kind:CanvasNodeIdKind):string{
  if(!globalThis.crypto?.randomUUID)throw Error('无法生成节点标识，请重试。');
  const id=globalThis.crypto.randomUUID();
  return kind==='type'?`record.default.${id}`:kind==='record'?`user:${id}`:`${kind}:${id}`;
}

/** Derive recoverable identities from the one random request identity. */
export function canvasNodeRequestIds(requestId:string):CanvasNodeIdFactory{
  if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId))
    throw Error('请求身份无效');
  const counts=new Map<CanvasNodeIdKind,number>();
  return kind=>{
    if(!['record','type','node-display','layer'].includes(kind))throw Error('无法生成有效标识，请重试。');
    const count=counts.get(kind)??0;counts.set(kind,count+1);
    const suffix=count?`${requestId}.${count}`:requestId;
    return kind==='type'?`record.default.${suffix}`:kind==='record'?`user:${suffix}`:`${kind}:${suffix}`;
  };
}

/** Prepare the same graph-and-display transaction used by the layer authoring form, without mutating either editor. */
export function planCanvasNodeCreation(editor:WorkspaceEditor,viewEditor:ViewEditor,input:CanvasNodeCreationInput,
  createId:CanvasNodeIdFactory=randomId):CanvasNodeCreationPlan{
  const {input:creation,...intent}=planCanvasNodeIntent(editor,viewEditor.view,input,createId);
  return {...intent,baseline:captureCanvasNodeBaseline(editor,viewEditor,input.target),input:creation};
}

/** For the project service the checked session itself is the baseline. The
 * standalone editor API still captures both editors for later revalidation. */
export function planCanvasNodeIntent(editor:Pick<WorkspaceEditor,'snapshot'|'schema'>,view:ViewDefinition,input:CanvasNodeCreationInput,
  createId:CanvasNodeIdFactory=randomId):Omit<CanvasNodeCreationPlan,'baseline'>{
  const position=input?.position;
  if(!position||typeof position.x!=='number'||typeof position.y!=='number'||!Number.isFinite(position.x)||!Number.isFinite(position.y))
    throw Error('落点坐标无效，请重新选择位置。');
  if(typeof input.name!=='string')throw Error('节点名称无效。');
  const graph=editor.snapshot,display=readAuthoredDisplay(view);
  let initialConfig:AuthoredDisplayConfig|undefined,layerId:string;
  const nextId=(kind:CanvasNodeIdKind)=>{
    const id=createId(kind);
    if(typeof id!=='string'||!id.trim())throw Error('无法生成有效标识，请重试。');
    return id;
  };
  if(input.target?.kind==='initial'){
    if(Object.hasOwn(view,AUTHORED_DISPLAY_KEY)||graph.records.size||graph.relations.size)throw Error('当前视图不能新建默认图层，请重新选择图层。');
    initialConfig=createInitialAuthoredLayer(view,graph,{nodes:[],edges:[]},kind=>{
      if(kind!=='layer')throw Error('默认图层的初始内容无效。');
      return nextId('layer');
    });
    layerId=initialConfig.layers[0]!.id;
  }else if(input.target?.kind==='existing'){
    if(!display)throw Error('当前视图没有可编辑的图层。');
    if(typeof input.target.layerId!=='string'||!input.target.layerId.trim())throw Error('请选择当前编辑层。');
    const targetId=input.target.layerId;
    const layer=display.layers.find(item=>item.id===targetId);
    if(!layer)throw Error('所选图层已不存在，请重新选择。');
    if((!layer.visible&&input.target.revealed!==true)||input.target.visible!==true)throw Error('目标图层已隐藏，请先显示或切换图层。');
    layerId=layer.id;
  }else throw Error('请选择当前编辑层。');

  // Preserve the pre-callback conflict set even with a caller-supplied ID
  // factory. Only the display identifiers are needed once the layer is known.
  const existingIds=(display??initialConfig!).nodeDisplays.map(item=>item.id);
  const recordId=nextId('record'),displayId=nextId('node-display');
  if(graph.records.has(recordId))throw Error('生成的节点标识已存在，请重试。');
  if(existingIds.includes(displayId))throw Error('生成的节点显示标识已存在，请重试。');
  const {record,definition}=planQuickRecord(editor.schema.listRecordTypes(),recordId,input.name,()=>nextId('type'));
  const typeId=record.typeId;
  const graphOperations:EditOperation[]=[];
  if(definition)graphOperations.push({type:'schema.publish',value:definition});
  graphOperations.push({type:'record.upsert',value:record});
  return {recordId,displayId,layerId,typeId,input:{graphOperations,
    ...(initialConfig?{initialConfig}:{}),
    display:{kind:'node',id:displayId,recordId,layerId,position:{x:position.x,y:position.y},fixed:true}}};
}

/** Optionally stage on private editor copies; installing or persisting them remains the caller's responsibility. */
export function stageCanvasNodeCreation(editor:WorkspaceEditor,viewEditor:ViewEditor,input:CanvasNodeCreationInput,
  createId?:CanvasNodeIdFactory){
  const plan=planCanvasNodeCreation(editor,viewEditor,input,createId);
  return stageCanvasNodeCreationPlan(editor,viewEditor,plan,input.target);
}

/** Recheck the plan immediately before staging, so an earlier preview cannot target a changed workspace. */
export function stageCanvasNodeCreationPlan(editor:WorkspaceEditor,viewEditor:ViewEditor,plan:CanvasNodeCreationPlan,currentTarget:CanvasNodeTarget){
  assertCanvasNodeBaseline(editor,viewEditor,plan.baseline,currentTarget);
  return {...plan,...stageLayerAuthoring(editor,viewEditor,plan.input)};
}
