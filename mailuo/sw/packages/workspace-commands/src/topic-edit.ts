import type {AuthoredViewNodeDisplay as Display} from '../../core-model/src/index.js';
import type {PortablePack,PortablePackV2,PortablePackV3} from '../../package-io/src/index.js';
import {checkAuthoredDisplay,initialTopicPosition} from '../../view-engine/src/index.js';
import {retainTopicParents} from '../../view-engine/src/topic-integrity.js';
import {indexWorkspaceIdentityOccurrences} from './deletion-opaque-references.js';
import {planQuickRecord} from './default-authoring.js';

type NewTopic={action:'child'|'sibling';name:string;recordId:string;nodeId:string;typeId:string};
export type TopicEdit={type:'topic.edit';viewId:string;displayId:string}&(
  NewTopic|{action:'collapse';collapsed:boolean}|{action:'parent';parentId:string|null}
);

// Only a literal occurrence of one of these two identities could bind to
// the new display or record. Most commands supply fresh random identifiers;
// avoid classifying every path in that case. A possible match must still go
// through the full classifier, including opaque keys and foreign view scope.
function mayContainIdentity(value:unknown,recordId:string,nodeId:string):boolean{
  if(typeof value==='string')return value===recordId||value===nodeId;
  if(!value||typeof value!=='object')return false;
  if(Array.isArray(value)){
    for(const item of value)if(mayContainIdentity(item,recordId,nodeId))return true;
  }else{
    for(const key of Object.keys(value)){
      if(key===recordId||key===nodeId||mayContainIdentity((value as Record<string,unknown>)[key],recordId,nodeId))return true;
    }
  }
  return false;
}

const id=(value:unknown):value is string=>typeof value==='string'&&!!value.trim();
function checkOperation(op:TopicEdit){
  if(!op||op.type!=='topic.edit'||!id(op.viewId)||!id(op.displayId))throw Error('请选择当前视图中的主题。');
  const keys=['type','viewId','displayId','action'];
  switch(op.action){
    case 'child':case 'sibling':
      keys.push('name','nodeId','recordId','typeId');
      if(!id(op.name)||!id(op.nodeId)||!id(op.recordId)||!id(op.typeId)||!/^[a-zA-Z][\w.:-]*$/.test(op.typeId))throw Error('请填写主题名称和有效标识。');
      break;
    case 'collapse':
      keys.push('collapsed');
      if(typeof op.collapsed!=='boolean')throw Error('请选择展开或折叠。');
      break;
    case 'parent':
      keys.push('parentId');
      if(op.parentId!==null&&!id(op.parentId))throw Error('请选择父主题或移到顶层。');
      break;
    default:throw Error('不支持的主题操作。');
  }
  if(Object.keys(op).length!==keys.length||keys.some(key=>!Object.hasOwn(op,key)))throw Error('主题操作字段不完整或包含未知字段。');
}

/** An edit on a validated, immutable workspace. The workspace command layer
 * validates the result and places both record and display in one history entry. */
export function applyTopicEdit(workspace:Record<string,unknown>,op:TopicEdit):Record<string,unknown>{
  checkOperation(op);
  if(workspace.format!=='mailuo-workspace'||typeof workspace.formatVersion!=='string'||!['0.5.1','0.5.2','0.5.3'].includes(workspace.formatVersion))
    throw Error('不支持的工作区版本。');
  const raw=workspace as unknown as PortablePack|PortablePackV2|PortablePackV3;
  const view=raw.views.find(v=>v.id===op.viewId);
  if(!view||!checkAuthoredDisplay(view.authoredDisplay))throw Error('当前视图没有可编辑的主题。');
  const config=view.authoredDisplay;
  const byId=new Map(config.nodeDisplays.map(n=>[n.id,n]));
  const anchor=byId.get(op.displayId);
  if(!anchor||!config.layers.some(layer=>layer.id===anchor.layerId))throw Error('主题或图层已不存在。');

  let records=raw.records,schema=raw.schema;
  const nodes=config.nodeDisplays.slice();
  if(op.action==='collapse'){
    if(op.collapsed&&!nodes.some(n=>n.mailuoParentDisplayId===anchor.id))throw Error('此主题没有可折叠的子主题。');
    const changed={...anchor};
    if(op.collapsed)changed.mailuoCollapsed=true;else delete changed.mailuoCollapsed;
    nodes[nodes.indexOf(anchor)]=changed;
  }else{
    const parentId=op.action==='parent'?op.parentId:op.action==='child'?anchor.id:anchor.mailuoParentDisplayId;
    // A new child or a reparented subtree must not disappear behind an old fold.
    const expand=new Set<string>();
    for(let current=parentId;current;){
      const parent=byId.get(current);
      if(!parent||parent.layerId!==anchor.layerId)throw Error('请选择当前图层中的父主题。');
      if(op.action==='parent'&&parent===anchor)throw Error('主题不能归入自身或自己的下级。');
      if(parent.mailuoCollapsed)expand.add(parent.id);
      current=parent.mailuoParentDisplayId;
    }
    if(expand.size)nodes.forEach((node,i)=>{
      if(expand.has(node.id)){const {mailuoCollapsed,...opened}=node;nodes[i]=opened;}
    });
    if(op.action==='parent'){
      const changed={...anchor};
      if(parentId)changed.mailuoParentDisplayId=parentId;else delete changed.mailuoParentDisplayId;
      nodes[nodes.indexOf(anchor)]=changed;
    }else{
      if(mayContainIdentity(workspace,op.recordId,op.nodeId)){
        const occupied=indexWorkspaceIdentityOccurrences(workspace);
        if(occupied.has(op.recordId,{domain:'record'})||occupied.has(op.nodeId,{domain:'node-display',viewId:view.id}))
          throw Error('主题或显示标识已被使用。');
      }
      const {record,definition}=planQuickRecord(schema.recordTypes,op.recordId,op.name,()=>op.typeId);
      if(definition)schema={...schema,recordTypes:[...schema.recordTypes,definition]};
      records=[...records,{...record,revision:1}];
      const position=initialTopicPosition(config,anchor,op.action);
      const display:Display={id:op.nodeId,entityId:op.recordId,layerId:anchor.layerId,
        ...(parentId?{mailuoParentDisplayId:parentId}:{}),...(position?{position,fixed:true}:{})};
      if(op.action==='sibling')nodes.splice(nodes.indexOf(anchor)+1,0,display);
      else nodes.push(display);
    }
  }
  const nodeDisplays=op.action==='parent'?retainTopicParents(nodes):nodes;
  const edited={...view,authoredDisplay:{...config,nodeDisplays}};
  return {...workspace,schema,records,views:raw.views.map(v=>v===view?edited:v)};
}
