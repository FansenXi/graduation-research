import type {AuthoredEdgeStyle,AuthoredNodeStyle,AuthoredStylesConfig} from '../../core-model/src/index.js';
import type {AuthoredDisplayGraph} from '../../view-engine/src/index.js';

type Fields=Record<string,unknown>;
type Values={typeId:string;fields:Fields};
type Binding=Values&{roles:Record<string,string[]>};
type Edge=Binding&{semantics?:Map<string,Binding>};
const empty=Object.freeze(Object.create(null)) as Readonly<Record<string,never>>;

// Keep only actual dependencies of the validated style program. For example,
// a label can use a quantity or date range, but not arbitrary source history
// stored alongside it. Null-prototype bags preserve fields named "__proto__".
function pick(input:Fields,keys:Set<string>):Fields{
  if(!keys.size)return empty;
  const selected:Fields=Object.create(null);
  for(const key of Object.keys(input)){
    if(!keys.has(key))continue;
    const value=input[key];
    selected[key]=value!==null&&typeof value==='object'?structuredClone(value):value;
  }
  return selected;
}

export function captureStyleGraph(styles:AuthoredStylesConfig,graph:AuthoredDisplayGraph,
  nodes:Iterable<{entityId:string}>,displays:Iterable<{relationId:string}>){
  const labels=new Set<string>(),fields=new Set<string>(),roles=new Set<string>();
  function readNode(style?:AuthoredNodeStyle){
    for(const stage of ['overview','detail','selected'] as const)
      for(const field of style?.labels?.[stage]?.fields??[])labels.add(field.fieldId);
  }
  function readEdge(style?:AuthoredEdgeStyle){
    if(typeof style?.widthPx==='object')fields.add(style.widthPx.fieldId);
    if(typeof style?.direction==='object'){
      roles.add(style.direction.fromRole);
      roles.add(style.direction.toRole);
    }
  }
  readNode(styles.node?.defaults);
  for(const layer of styles.node?.layers??[])readNode(layer.style);
  for(const rule of styles.node?.rules??[]){
    if(rule.match.field)labels.add(rule.match.field.fieldId);
    readNode(rule.style);
  }
  for(const display of styles.node?.displays??[])readNode(display.style);
  readEdge(styles.edge?.defaults);
  for(const layer of styles.edge?.layers??[])readEdge(layer.style);
  for(const rule of styles.edge?.rules??[]){
    if(rule.match.field)fields.add(rule.match.field.fieldId);
    readEdge(rule.style);
  }
  for(const display of styles.edge?.displays??[]){
    readEdge(display.style);
    for(const branch of display.branches??[])readEdge(branch.style);
  }

  const records=new Map<string,Values>(),relations=new Map<string,Edge>();
  for(const {entityId:id} of nodes){
    if(records.has(id))continue;
    const record=graph.records.get(id);
    if(record)records.set(id,{typeId:record.typeId,fields:pick(record.fields,labels)});
  }
  // An arrow may name a participant with no display. Capture existence for
  // the referenced IDs only, including missing ones via their absence.
  const participants=new Set<string>();
  function endpoints(input:Binding['roles']):Binding['roles']{
    if(!roles.size)return empty;
    const selected:Binding['roles']=Object.create(null);
    for(const role of Object.keys(input)){
      if(!roles.has(role))continue;
      const values=input[role];
      if(!Array.isArray(values))continue;
      const ids:string[]=[];
      for(const id of values){
        ids.push(typeof id==='string'?id:structuredClone(id));
        if(graph.records.has(id))participants.add(id);
      }
      selected[role]=ids;
    }
    return selected;
  }
  const binding=(typeId:string,value:{fields:Fields;roles:Binding['roles']}):Binding=>
    ({typeId,fields:pick(value.fields,fields),roles:endpoints(value.roles)});
  for(const {relationId:id} of displays){
    if(relations.has(id))continue;
    const relation=graph.relations.get(id);
    if(!relation)continue;
    const edge:Edge=binding(relation.typeId,relation);
    if(relation.mailuoSemantics){
      const semantics=edge.semantics=new Map<string,Binding>();
      for(const item of relation.mailuoSemantics.items)
        if(!semantics.has(item.id))semantics.set(item.id,binding(item.relationTypeId,item));
    }
    relations.set(id,edge);
  }
  return {records,relations,participants};
}
