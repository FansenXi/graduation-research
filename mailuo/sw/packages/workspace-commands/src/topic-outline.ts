import {preserveTopicSides} from '../../view-engine/src/topic-sides.js';
import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay} from '../../core-model/src/index.js';
import type {PortablePack,PortablePackV2,PortablePackV3} from '../../package-io/src/index.js';
import {checkAuthoredDisplay,createInitialAuthoredLayer} from '../../view-engine/src/index.js';
import {authoredLayerLayoutMode,placeManualTopicChildren,TOPIC_COLUMN,TOPIC_ROW} from '../../view-engine/src/authored-layer-layout.js';
import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import {mayContainIdentity} from './identity-reservations.js';
import {planQuickRecord} from './default-authoring.js';
import {workspaceStartingViews} from './structural-view-plan.js';

export type TopicOutline={type:'topic.outline';viewId:string;parentId:string|null;typeId:string;layerId:string;
  items:Array<{name:string;recordId:string;nodeId:string;depth:number}>};

const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const id=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
function exactKeys(value:Record<string,unknown>,keys:readonly string[]):boolean{
  return Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}

/** Validate the complete outline before preparing any records or displays. */
function checkOperation(op:TopicOutline):void{
  if(!object(op)||!exactKeys(op,['type','viewId','parentId','typeId','layerId','items'])||op.type!=='topic.outline'||
    !id(op.viewId)||!id(op.layerId)||!id(op.typeId)||!/^[a-zA-Z][\w.:-]*$/.test(op.typeId)||
    (op.parentId!==null&&!id(op.parentId))||!Array.isArray(op.items)||!op.items.length)
    throw Error('大纲命令无效或包含未知字段。');
  const recordIds=new Set<string>(),nodeIds=new Set<string>();
  let previous=-1;
  for(const item of op.items){
    if(!object(item)||!exactKeys(item,['name','recordId','nodeId','depth'])||!id(item.name)||!id(item.recordId)||!id(item.nodeId)||
      !Number.isSafeInteger(item.depth)||item.depth<0||item.depth>previous+1)
      throw Error('大纲条目无效：请检查名称、标识和层级。');
    if(recordIds.has(item.recordId)||nodeIds.has(item.nodeId))throw Error('大纲中的主题或显示标识重复。');
    recordIds.add(item.recordId);nodeIds.add(item.nodeId);previous=item.depth;
  }
}

/** Add the entire forest to one validated workspace snapshot. History and
 * file publication see one command and validate the complete candidate. */
export function applyTopicOutline(workspace:Record<string,unknown>,op:TopicOutline):Record<string,unknown>{
  checkOperation(op);
  return applyOutline(workspace,op,false);
}

/** Create one extracted topic using the same placement and identity rules as
 * an outline. Extraction may also create a root in an existing layer. */
export function applyTopicExtractItem(workspace:Record<string,unknown>,item:{viewId:string;layerId:string;parentId:string|null;
  typeId:string;recordId:string;nodeId:string;name:string}):Record<string,unknown>{
  const op:TopicOutline={type:'topic.outline',viewId:item.viewId,layerId:item.layerId,parentId:item.parentId,typeId:item.typeId,
    items:[{recordId:item.recordId,nodeId:item.nodeId,name:item.name,depth:0}]};
  checkOperation(op);
  return applyOutline(workspace,op,true);
}

function applyOutline(workspace:Record<string,unknown>,op:TopicOutline,allowExistingRoot:boolean):Record<string,unknown>{
  if(workspace.format!=='mailuo-workspace'||typeof workspace.formatVersion!=='string'||!['0.5.1','0.5.2','0.5.3'].includes(workspace.formatVersion))
    throw Error('不支持的工作区版本。');
  const raw=workspace as unknown as PortablePack|PortablePackV2|PortablePackV3;
  const views=workspaceStartingViews(raw.views??[]),view=views.find(item=>item.id===op.viewId);
  if(!view)throw Error('目标视图已不存在。');
  const empty=raw.records.length===0&&raw.relations.length===0;
  if(op.parentId===null&&!empty&&!allowExistingRoot)throw Error('请选择当前图层中的父主题。');

  let config:AuthoredDisplayConfig,initialLayer=false;
  if(!Object.hasOwn(view,'authoredDisplay')){
    if(!empty||op.parentId!==null)throw Error('当前视图没有可编辑的图层。');
    config=createInitialAuthoredLayer(view,{records:new Map(),relations:new Map()},{nodes:[],edges:[]},()=>op.layerId);
    initialLayer=true;
  }else{
    if(!checkAuthoredDisplay(view.authoredDisplay))throw Error('当前视图的图层格式无法编辑。');
    config=view.authoredDisplay;
  }
  const layer=config.layers.find(item=>item.id===op.layerId);
  if(!layer)throw Error('目标图层已不存在。');
  const byId=new Map(config.nodeDisplays.map(node=>[node.id,node]));
  const parent=op.parentId===null?undefined:byId.get(op.parentId);
  if(op.parentId!==null&&(!parent||parent.layerId!==layer.id))throw Error('目标父主题不在当前图层。');

  // Both identity screening and the reference index are performed once for
  // the entire batch, including an optional newly allocated layer.
  const newIds=new Set(op.items.flatMap(item=>[item.recordId,item.nodeId]));
  if(initialLayer)newIds.add(op.layerId);
  if(mayContainIdentity(workspace,text=>newIds.has(text))){
    const occupied=indexWorkspaceIdentityOccurrences(workspace);
    if(initialLayer&&occupied.has(op.layerId,{domain:'layer',viewId:view.id}))throw Error('图层标识已被使用。');
    for(const item of op.items)if(occupied.has(item.recordId,{domain:'record'})||occupied.has(item.nodeId,{domain:'node-display',viewId:view.id}))
      throw Error('主题或显示标识已被使用。');
  }

  const first=op.items[0]!;
  const planned=planQuickRecord(raw.schema.recordTypes,first.recordId,first.name,()=>op.typeId);
  const type=planned.definition??raw.schema.recordTypes.find(item=>item.id===planned.record.typeId)!;
  const schema=planned.definition?{...raw.schema,recordTypes:[...raw.schema.recordTypes,planned.definition]}:raw.schema;
  const records=op.items.map((item,index)=>({...(index===0?planned.record:
    planQuickRecord([type],item.recordId,item.name,()=>op.typeId).record),revision:1}));

  const ancestors:string[]=[],newNodes:AuthoredViewNodeDisplay[]=[];
  for(const item of op.items){
    const parentId=item.depth===0?op.parentId:ancestors[item.depth-1]!;
    newNodes.push({id:item.nodeId,entityId:item.recordId,layerId:layer.id,...(parentId?{mailuoParentDisplayId:parentId}:{})});
    ancestors[item.depth]=item.nodeId;ancestors.length=item.depth+1;
  }
  const open=new Set<string>();
  for(let current=parent;current;current=current.mailuoParentDisplayId?byId.get(current.mailuoParentDisplayId):undefined){
    if(current.layerId!==layer.id||open.has(current.id))throw Error('父主题层级无效。');
    open.add(current.id);
  }
  const existing=config.nodeDisplays.map(node=>{
    if(!node.mailuoCollapsed||!open.has(node.id))return node;
    const {mailuoCollapsed:_,...expanded}=node;return expanded;
  });

  const oldLayerNodes=config.nodeDisplays.filter(node=>node.layerId===layer.id);
  let additions=newNodes;
  if(authoredLayerLayoutMode(layer,oldLayerNodes)==='manual'){
    if(parent){
      additions=placeManualTopicChildren(config,layer.id,newNodes);
    }else{
      // Place an independent forest beyond the old layer bounds, preserving every
      // existing coordinate and leaving room for relation hubs and branches.
      // All rows are separated, including rows in different root trees.
      let top=Infinity,bottom=-Infinity;
      for(const node of oldLayerNodes){
        if(!node.position)throw Error('此图层的手动坐标不完整，请先确认排布。');
        top=Math.min(top,node.position.y);bottom=Math.max(bottom,node.position.y);
      }
      let start=0,step=TOPIC_ROW;
      if(oldLayerNodes.length){
        const spacing=(value:number)=>Math.max(TOPIC_ROW,Math.abs(value)*Number.EPSILON*8);
        step=spacing(bottom);start=bottom+Math.max(256,step*3);
        if(!Number.isFinite(start+(op.items.length-1)*step)||start<=bottom){
          step=-spacing(top);start=top-Math.max(256,-step*3);
          if(!Number.isFinite(start+(op.items.length-1)*step)||start>=top)throw Error('无法为大纲找到可用坐标。');
        }
      }
      const originX=0,offset=0;
      additions=newNodes.map((node,index)=>{
        const proposedX=originX+(op.items[index]!.depth+offset)*TOPIC_COLUMN;
        return {...node,position:{x:Number.isFinite(proposedX)?proposedX:originX,y:start+index*step},fixed:true};
      });
    }
  }
  const edited={...view,authoredDisplay:{...config,nodeDisplays:preserveTopicSides(config.nodeDisplays,[...existing,...additions],config.layers)}};
  return {...workspace,schema,records:[...raw.records,...records],views:views.map(item=>item===view?edited:item)};
}
