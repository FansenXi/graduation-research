import type {AuthoredDisplayConfig} from '../../core-model/src/index.js';
import type {Position} from '../../layout-engine/src/index.js';

type Settings=Pick<AuthoredDisplayConfig,'layers'|'nodeDisplays'>;
export type AuthoredArrangement=readonly [string,readonly (readonly [number,number])[]];

/** Only geometry that determines ownership and placement belongs here.
 * Descriptive text, edges, visibility and the camera can change independently. */
export function arrangementKey(scope:string,unitScale:number,config:Settings){
  return JSON.stringify([scope,unitScale,
    config.layers.map(l=>[l.id,l.mailuoLayoutMode,'mailuoLayerDepth' in l?l.mailuoLayerDepth:null,
      'mailuoLayerSpace' in l?l.mailuoLayerSpace:null]),
    config.nodeDisplays.map(n=>[n.id,n.entityId,n.layerId,n.position?.x,n.position?.y,n.fixed,n.mailuoParentDisplayId,n.mailuoTopicSide])]);
}

export function captureArrangement(scope:string,unitScale:number,config:Settings,positions:ReadonlyMap<string,Position>):AuthoredArrangement|undefined{
  const points:[number,number][]=[];
  for(const node of config.nodeDisplays){
    const p=positions.get(node.id);
    if(!p)return;
    points.push([p.x,p.y]);
  }
  return [arrangementKey(scope,unitScale,config),points];
}

/** An automatic arrangement may be supplied as a proposed starting point
 * for manual placement. Never let it replace authored points, manufacture
 * displays, change the layer transform or carry unknown point metadata. */
export function readArrangement(value:unknown,scope:string,unitScale:number,config:Settings){
  if(!Array.isArray(value)||value.length!==2||value[0]!==arrangementKey(scope,unitScale,config))return;
  const points=value[1];
  if(!Array.isArray(points)||points.length!==config.nodeDisplays.length)return;
  const automatic=new Set(config.layers.filter(l=>l.mailuoLayoutMode==='auto').map(l=>l.id));
  const result=new Map<string,Position>();
  for(const [i,n] of config.nodeDisplays.entries()){
    const p=points[i];
    if(!Array.isArray(p)||p.length!==2||!p.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7))return;
    if(n.position&&!automatic.has(n.layerId)&&(n.position.x!==p[0]||n.position.y!==p[1]))return;
    result.set(n.id,{x:p[0],y:p[1]});
  }
  return result;
}
