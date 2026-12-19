import type {SpatialAdapterResult,ReadingContext} from './contracts.js';
import type {SpatialNode,Vec3} from '../../../../packages/spatial-engine/src/index.js';
import {overviewReading} from '../preview-reading.js';
import {overheadLayout} from './overhead.js';
import {focusedRoleGroups} from './authored-edge-visibility.js';
import {pyramidLayout,READING_DISTANCE,READING_PITCH,type ReadingViewport} from './pyramid.js';

export {READING_DISTANCE,READING_PITCH};

/** The focused preview has its own local coordinate system. It is never used for
 * an edit, an exported position, or a full view. All endpoints (including
 * multi-party hubs) and hit tests share this one world-space projection. */
type Side=NonNullable<SpatialNode['labelPlacement']>;
type Slot={x:number;y:number;side:Side};

/** Preserve authored branch geometry inside a preview band. Projected
 * positions already include manual placements and any layer transforms. */
function topicSlots(items:readonly SpatialNode[],slots:Map<string,Slot>,center:number,
  vertical:number,subject?:SpatialNode){
  let left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity;
  for(const {position:[x,y]} of items){
    left=Math.min(left,x);right=Math.max(right,x);
    top=Math.max(top,y);bottom=Math.min(bottom,y);
  }
  const cx=subject?.position[0]??(left+right)/2,cy=subject?.position[1]??(top+bottom)/2;
  const sx=.34/(Math.max(right-cx,cx-left)||1),sy=vertical/(Math.max(top-cy,cy-bottom)||1);
  for(const node of items){
    const x=(node.position[0]-cx)*sx,y=(node.position[1]-cy)*sy;
    slots.set(node.renderId,{x,y:center+y,side:y<0?'below':'above'});
  }
}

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
  const focused=nodes.find(node=>node.renderId===subject);
  if(focused?.topic&&peers.length)topicSlots([focused,...peers],slots,center,(incoming.length||outgoing.length) ? .12 : .25,focused);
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

// In a set of letters with the same correspondents, alternating every
// participant left/right sends the branches through the subject. Give
// shared correspondents the middle row, each letter and its unique
// participants the outside of its own junction, and direct peers the
// opposite row. Keep authored paths and topic branches out of these rows.
function separateSharedPeers(slots:Map<string,Slot>,subject:string,peers:readonly string[],
  groups:ReadonlyMap<string,ReadonlySet<string>>,degree:ReadonlyMap<string,number>,hubs:readonly {hub:string}[]){
  const center=slots.get(subject)!;
  const shared=peers.filter(id=>(degree.get(id)??0)>1);
  const direct=peers.filter(id=>!degree.has(id));
  // Two junctions per side, with room for two captions per outer group.
  // Larger and irregular memberships retain the general fan.
  if(hubs.length>4||!shared.length||shared.length>2||direct.length>3||
    shared.some(id=>degree.get(id)!==hubs.length))return;
  const columns=hubs.map(({hub})=>({hub,leaves:peers.filter(id=>degree.get(id)===1&&groups.get(hub)!.has(id))}));
  if(columns.filter(column=>!column.leaves.length).length>1||columns.some(column=>column.leaves.length>2))return;
  const sign=center.side==='below'?1:-1;
  const top=sign===1?'above':'below';
  shared.forEach((id,i)=>slots.set(id,{x:i ? .09 : -.09,y:center.y+sign*.17,side:top}));
  direct.forEach((id,i)=>slots.set(id,{x:(i-(direct.length-1)/2)*.265,y:center.y-sign*.218,side:center.side}));
  const split=Math.floor(columns.length/2);
  for(const side of [-1,1]){
    const column=side<0?columns.slice(0,split):columns.slice(split);
    for(const [i,{hub,leaves}] of column.entries()){
      // A junction with no exclusive members fits inside the triangle
      // of shared participants. The lower row clears the subject caption.
      if(!leaves.length){
        slots.set(hub,{x:side*.025,y:center.y+sign*.055,side:top});
        continue;
      }
      const y=center.y+sign*(column.length===1 ? .135 : i ? .05 : .22);
      slots.set(hub,{x:side*.17,y,side:i?center.side:top});
      leaves.forEach((id,j)=>slots.set(id,{x:side*.335,y:y+(j-(leaves.length-1)/2)*.085,side:j?'above':'below'}));
    }
  }
  return true;
}

/** A centroid makes every letter with the same writer and recipient converge
 * on the same junction. Give competing groups two ordered columns between the
 * subject and its peers. Shared participants have less influence on ordering
 * than a participant unique to a group, such as the particular letter. */
function placeRoleGroups(slots:Map<string,Slot>,subject:string,groups:ReadonlyMap<string,ReadonlySet<string>>,peers?:readonly string[]){
  const center=slots.get(subject);
  if(!center||groups.size<2)return;
  const degree=new Map<string,number>();
  for(const members of groups.values())for(const id of members)degree.set(id,(degree.get(id)??0)+1);
  const hubs=[];
  for(const [hub,members] of groups){
    let x=0,y=0,weight=0;
    for(const id of members){
      const peer=slots.get(id);
      if(!peer||id===subject)continue;
      const w=1/degree.get(id)!;
      x+=w*peer.x;y+=w*peer.y;weight+=w;
    }
    if(weight)hubs.push({hub,x:x/weight,y:y/weight});
  }
  hubs.sort((a,b)=>a.x-b.x||a.y-b.y||a.hub.localeCompare(b.hub));
  if(peers&&separateSharedPeers(slots,subject,peers,groups,degree,hubs))return;
  const split=Math.floor(hubs.length/2);
  for(const side of [-1,1]){
    const column=side<0?hubs.slice(0,split):hubs.slice(split);
    column.sort((a,b)=>a.y-b.y);
    const middle=center.side==='above'?Math.ceil(column.length/2):Math.floor(column.length/2);
    for(const [i,{hub}] of column.entries()){
      // Keep every branch away from the horizontal row through the subject.
      // The larger half of an odd column sits opposite its caption.
      const below=i<middle,count=below?middle:column.length-middle;
      const row=below?middle-i-1:i-middle;
      const offset=.105+.078*row/Math.max(1,count-1);
      slots.set(hub,{x:side*.133,y:center.y+(below?-offset:offset),side:below?'below':'above'});
    }
  }
}

/** All layers at once. Keep each record in the same place when selecting,
 * hovering or following a route. Authored order determines the bands and the
 * saved planar coordinates determine order inside each band. */
export function overviewSlots(nodes:readonly SpatialNode[],layers:readonly {id:string}[],aspect:number):Map<string,Slot>{
  const records=new Map(layers.map(layer=>[layer.id,[] as SpatialNode[]]));
  for(const node of nodes)if(node.kind==='record')records.get(node.layerId)?.push(node);
  const bands=[...records.values()].filter(items=>items.length);
  const total=bands.reduce((count,items)=>count+items.length,0);
  const columns=Math.max(3,Math.ceil(Math.sqrt(total*Math.min(1.6,aspect))));
  const rows=bands.map(items=>Math.ceil(items.length/columns));
  const separation=.46;
  const height=rows.reduce((a,b)=>a+b,0)+separation*(bands.length-1);
  const slots=new Map<string,Slot>();
  let offset=0;
  for(const [index,items] of bands.entries()){
    if(items.some(node=>node.topic)){
      const count=rows[index];
      topicSlots(items,slots,.355-.77*(offset+count/2)/height,.28*count/height);
      offset+=count+separation;
      continue;
    }
    const count=rows[index],perRow=Math.ceil(items.length/count);
    items.sort((a,b)=>b.position[1]-a.position[1]||a.position[0]-b.position[0]);
    for(let row=0;row<count;row++){
      const line=items.slice(row*perRow,(row+1)*perRow).sort((a,b)=>a.position[0]-b.position[0]);
      const step=.89/Math.max(2,line.length);
      const y=.355-.77*(offset+row+.5)/height;
      line.forEach((node,i)=>slots.set(node.renderId,{
        x:(i-(line.length-1)/2)*step,y:y+(i%2?.009:-.009),side:row%2?'below':'above',
      }));
    }
    offset+=count+separation;
  }
  return slots;
}

export function focusReadingAdapter(adapter:SpatialAdapterResult,reading:ReadingContext|undefined,aspect:number,fov:number,
  viewport?:ReadingViewport):SpatialAdapterResult{
  if(!reading?.scope||reading.scope==='space'||reading.scope==='focus'&&!reading.subjectRenderId||!adapter.authoredLayers)return adapter;
  const projection=adapter.projection;
  const layout=reading.scope==='overhead'?overheadLayout:reading.scope==='pyramid'?pyramidLayout:undefined;
  const stack=layout?layout(projection.nodes,projection.layers,
    viewport??{width:aspect*720,height:632,canvasHeight:720},fov):undefined;
  const slots=stack?new Map<string,Slot>():overviewReading(reading.scope)?overviewSlots(projection.nodes,projection.layers,aspect):readingSlots(projection.nodes,reading);
  if(reading.scope==='focus'&&reading.subjectRenderId&&adapter.authoredEdgeStyles){
    const groups=focusedRoleGroups(adapter.semanticGeometry?.edges??projection.edges,reading.subjectRenderId,adapter.authoredEdgeStyles);
    const peers=groups.size>1&&reading.targetRenderIds.size<=1&&!projection.nodes.some(node=>node.topic)
      ?[...slots.keys()].filter(id=>id!==reading.subjectRenderId&&!reading.targetRenderIds.has(id)):undefined;
    placeRoleGroups(slots,reading.subjectRenderId,groups,peers);
  }
  const scale=2*READING_DISTANCE*Math.tan(fov*Math.PI/360);
  const positions=stack?.positions??new Map<string,Vec3>();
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
    if(slots.has(hub))continue;
    const points=[...ids].flatMap(id=>positions.has(id)?[positions.get(id)!]:[]);
    if(!points.length)continue;
    const centroid=[0,1,2].map(axis=>points.reduce((total,p)=>total+p[axis],0)/points.length) as Vec3;
    // A hub located on its own participant would silently drop a zero-length
    // branch. Keep the junction on the same plane and outside marker radii.
    if(points.some(point=>Math.hypot(point[0]-centroid[0],point[1]-centroid[1])<.24)){
      const pitch=reading.scope==='overhead'?0:READING_PITCH;
      centroid[1]+=.47*Math.cos(pitch);
      centroid[2]-=.47*Math.sin(pitch);
    }
    positions.set(hub,centroid);
  }
  const nodePositions=new Map<string,Vec3>();
  const nodes=projection.nodes.map(node=>{
    const position=positions.get(node.renderId);
    if(!position)return node;
    if(node.entityId)nodePositions.set(node.entityId,position);
    return {...node,position,anchorPosition:position,labelPlacement:slots.get(node.renderId)?.side};
  });
  return {...adapter,...(stack&&{readingPlanes:stack.planes}),projection:{...projection,nodes},nodePositions,macroPositions:nodePositions};
}
