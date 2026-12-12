import type {SpatialAdapterResult,ReadingContext} from './contracts.js';
import type {SpatialNode,Vec3} from '../../../../packages/spatial-engine/src/index.js';

/** The focused preview has its own local coordinate system. It is never used for
 * an edit, an exported position, or a full view. All endpoints (including
 * multi-party hubs) and hit tests share this one world-space projection. */
export const READING_DISTANCE=14;
export const READING_PITCH=-.4;
type Side=NonNullable<SpatialNode['labelPlacement']>;
type Slot={x:number;y:number;side:Side};

/** Place incoming and outgoing authored routes in opposite fans. Adjacent
 * spokes progressively shorten towards the sides, leaving room for titles
 * outside each fan. The centre slot follows authored order (wheel priority). */
export function readingSlots(nodes:readonly SpatialNode[],context:ReadingContext):Map<string,Slot>{
  const slots=new Map<string,Slot>();
  const subject=context.subjectRenderId;
  if(!subject)return slots;
  const incoming:string[]=[],outgoing:string[]=[];
  for(const id of context.targetRenderIds)(context.inwardRenderIds?.has(id)?outgoing:incoming).push(id);
  const peers=nodes.filter(node=>node.kind==='record'&&node.layerId===context.layerId&&node.renderId!==subject)
    .sort((a,b)=>a.position[0]-b.position[0]||a.position[1]-b.position[1]);
  const both=incoming.length>0&&outgoing.length>0;
  const center=both?0:outgoing.length?.13:incoming.length?-.13:0;
  slots.set(subject,{x:0,y:center,side:incoming.length>outgoing.length?'below':'above'});
  const peerRows=Math.ceil(peers.length/2);
  const peerSpread=peerRows>1?Math.min(.12,(peerRows-1)*.05):0;
  for(const [i,node] of peers.entries()){
    const j=Math.floor(i/2);
    const offset=peerSpread*(2*j/Math.max(1,peerRows-1)-1);
    slots.set(node.renderId,{x:(i%2?1:-1)*.315,y:center+offset,side:offset<0?'below':'above'});
  }
  function fan(ids:string[],direction:1|-1){
    const outside=direction>0?'above':'below';
    const count=Math.floor(ids.length/2);
    const reach=direction>0?.31:.34;
    const gap=.11+peerSpread;
    const span=reach-direction*center-gap;
    const paired=count*2;
    if(ids.length>paired)slots.set(ids[0],{x:0,y:direction*reach,side:outside});
    for(let i=0;i<paired;i++){
      const side=i%2?1:-1;
      const row=Math.floor(i/2);
      const fraction=count>1?row/(count-1):.5;
      const y=center+direction*(gap+span*(.14+.75*fraction));
      const x=side*(.225-.11*fraction);
      slots.set(ids[i+ids.length-paired],{x,y,side:side<0?'left':'right'});
    }
  }
  fan(incoming,1);
  fan(outgoing,-1);
  return slots;
}

export function focusReadingAdapter(adapter:SpatialAdapterResult,reading:ReadingContext|undefined,aspect:number,fov:number):SpatialAdapterResult{
  if(reading?.scope!=='focus'||!reading.subjectRenderId||!adapter.authoredLayers)return adapter;
  const projection=adapter.projection;
  const slots=readingSlots(projection.nodes,reading);
  const scale=2*READING_DISTANCE*Math.tan(fov*Math.PI/360);
  const positions=new Map<string,Vec3>();
  for(const [id,{x,y}] of slots)positions.set(id,[x*scale*Math.min(1.55,aspect),
    y*scale*Math.cos(READING_PITCH),-y*scale*Math.sin(READING_PITCH)]);
  const members=new Map<string,Set<string>>();
  for(const edge of projection.edges){
    const [hub,participant]=edge.endpointRenderIds;
    const ids=members.get(hub)??new Set<string>();
    ids.add(participant);
    members.set(hub,ids);
  }
  for(const [hub,ids] of members){
    const points=[...ids].flatMap(id=>positions.has(id)?[positions.get(id)!]:[]);
    if(points.length)positions.set(hub,[0,1,2].map(axis=>points.reduce((total,p)=>total+p[axis],0)/points.length) as Vec3);
  }
  const nodePositions=new Map<string,Vec3>();
  const nodes=projection.nodes.map(node=>{
    const position=positions.get(node.renderId);
    if(!position)return node;
    if(node.entityId)nodePositions.set(node.entityId,position);
    return {...node,position,anchorPosition:position,labelPlacement:slots.get(node.renderId)?.side};
  });
  return {...adapter,projection:{...projection,nodes},nodePositions,macroPositions:nodePositions};
}
