import type {AuthoredDisplayConfig,AuthoredViewNodeDisplay} from '../../../packages/core-model/src/index.js';
import {authoredNodeHeading,authoredNodeLabel,type AuthoredCanvasNodeStyle} from './authored-node-styles';
import {nodeDisplayRenderId} from './preview-reading';
import type {SearchDisplayTitle} from './search-fields';

interface SearchLocation extends SearchDisplayTitle {
  node:AuthoredViewNodeDisplay;
  renderId:string;
  ordinal?:number;
  heading?:string;
}

/** Index the whole authored view, including locations outside the current
 * reading projection. Selection and viewport changes do not rename records. */
export function indexSearchDisplays(config:AuthoredDisplayConfig,viewId:string,reading:boolean,
  styles:ReadonlyMap<string,AuthoredCanvasNodeStyle>|undefined,recordName:(id:string)=>string){
  const layers=new Map(config.layers.map(layer=>[layer.id,layer]));
  const byId=new Map<string,AuthoredViewNodeDisplay>();
  const byRecord=new Map<string,SearchLocation[]>();
  for(const node of config.nodeDisplays){
    byId.set(node.id,node);
    const renderId=nodeDisplayRenderId(viewId,node.id);
    const style=styles?.get(renderId);
    let heading:string|undefined,titles:string[]|undefined;
    if(style){
      const name=recordName(node.entityId);
      const selected=authoredNodeHeading(style,name,reading);
      if(selected!==name)heading=selected;
      // A zoom label may be different from the heading shown after clicking.
      const labels=new Set([selected,authoredNodeLabel(style,'overview',name),authoredNodeLabel(style,'detail',name)]);
      labels.delete(name);labels.delete('');
      if(labels.size)titles=[...labels];
    }
    const location={node,id:node.id,renderId,heading,titles};
    const group=byRecord.get(node.entityId);
    if(group)group.push(location);else byRecord.set(node.entityId,[location]);
  }
  for(const group of byRecord.values()){
    if(group.length===1)continue;
    const counts=new Map<string,number>();
    for(const {node} of group)counts.set(node.layerId,(counts.get(node.layerId)??0)+1);
    const seen=new Map<string,number>();
    for(const item of group){
      const layer=item.node.layerId;
      if(counts.get(layer)!<2)continue;
      item.ordinal=(seen.get(layer)??0)+1;
      seen.set(layer,item.ordinal);
    }
  }
  return {byId,byRecord,layers};
}
