import type {AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import type {Workspace} from './workspace';

// Each published editor owns a new graph and schema. Its public getters
// deliberately copy their results. Detach once per editor for the read-only
// panel tree, even when a view changes. Drafts keep their own values.
export function readPanelData(editor:Workspace['editor'],rendered?:EditorPanelData):EditorPanelData{
  if(rendered?.editor===editor)return rendered;
  const {snapshot,schema}=editor;
  const definitions=schema.toJSON();
  return {editor,snapshot,schema,definitions,
    recordTypes:new Map(definitions.recordTypes.map(type=>[type.id,type])),
    relationTypes:new Map(definitions.relationTypes.map(type=>[type.id,type]))};
}

/** One window's queued handlers may read a new version before its React
 * render, or outlive the render that captured them. Resolve using the
 * exact editor handle without holding older versions alive. */
export function createPanelReader(){
  const panels=new WeakMap<Workspace['editor'],EditorPanelData>();
  return (editor:Workspace['editor']):EditorPanelData=>{
    const existing=panels.get(editor);
    if(existing)return existing;
    const data=readPanelData(editor);
    panels.set(editor,data);
    return data;
  };
}

type Definitions=ReturnType<Workspace['editor']['schema']['toJSON']>;
export interface EditorPanelData {
  readonly editor:Workspace['editor'];
  readonly snapshot:Workspace['editor']['snapshot'];
  readonly schema:Workspace['editor']['schema'];
  readonly definitions:Definitions;
  readonly recordTypes:ReadonlyMap<string,Definitions['recordTypes'][number]>;
  readonly relationTypes:ReadonlyMap<string,Definitions['relationTypes'][number]>;
}

// Number equal display labels by occurrence within a layer. Counting
// occurrences first avoids searching every display again for each label.
export function displayLabels(displays:readonly AuthoredViewNodeDisplay[],recordName:(id:string)=>string):ReadonlyMap<string,string>{
  const layers=new Map<string,Map<string,string[]>>();
  for(const node of displays){
    let names=layers.get(node.layerId);
    if(!names)layers.set(node.layerId,names=new Map());
    const label=recordName(node.entityId);
    const ids=names.get(label);
    if(ids)ids.push(node.id);
    else names.set(label,[node.id]);
  }
  const result=new Map<string,string>();
  for(const names of layers.values())for(const [label,ids] of names){
    ids.forEach((id,index)=>result.set(id,ids.length===1?label:`${label} · 同名第 ${index+1} 个`));
  }
  return result;
}
