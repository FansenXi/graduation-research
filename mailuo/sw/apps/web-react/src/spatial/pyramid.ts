import type {SpatialNode,Vec3} from '../../../../packages/spatial-engine/src/index.js';

export const READING_DISTANCE=14;
export const READING_PITCH=-.4;
const DESCENT_ANGLE=.42;
// A title cell combines a one-line name and breathing room for its marker.
// Use the same units for the plane footprint and its label collision pass.
export const titleCellWidth=96;
export const titleLineHeight=24;
const cellHeight=2*titleLineHeight;
export interface ReadingViewport {
  /** Full height determines the vertical field of view. Width and height exclude covered UI. */
  canvasHeight:number;
  width:number;
  height:number;
}

export interface ReadingPlane {
  id:string;
  count:number;
  /** Expanded terraces use the same lens at every stop and travel between bands. */
  terraceTarget?:Vec3;
  /** Resting width for captions on a structured layer (CSS pixels). */
  topicTitleCapacity?:number;
  /** An axial camera centred on this deck. Ordinary terraces use stopAt. */
  overhead?:{depth:number;distance:number;pitch:number};
  /** Back left, back right, front right, front left. */
  corners:[Vec3,Vec3,Vec3,Vec3];
}

// Reading coordinates in the reference camera's orthonormal basis. The near
// edge really is closer to the camera, so orbit, dolly and picking all use
// the same points, including when the camera is between two stops.
function world(x:number,up:number,towardEye:number):Vec3{
  const c=Math.cos(READING_PITCH),s=Math.sin(READING_PITCH);
  return [x,up*c+towardEye*s,-up*s+towardEye*c];
}

/** Move the eye down the stack without moving any plane or record. Layer
 * identity alone determines the stop, including when comparing neighbours. */
export function readingStop(planes:readonly ReadingPlane[],layerId?:string){
  const index=planes.findIndex(plane=>plane.id===layerId);
  const terrace=(planes[index]??planes[0])?.terraceTarget;
  if(terrace)return {...stopAt(0),target:terrace};
  const stop=planes[index]?.overhead??planes[0]?.overhead;
  if(stop){
    const {depth,distance,pitch}=stop;
    return {readingDepth:depth,target:[0,0,depth] as Vec3,yaw:0,pitch,distance,fitDistance:distance,extraZoom:1};
  }
  const progress=Math.max(0,index)/Math.max(1,planes.length-1);
  return stopAt(progress);
}

function stopAt(progress:number){
  // Descend in an arc. Keeping the aim near the upper levels at first
  // compresses the visited planes. Lowering it later brings the widest
  // plane toward the centre instead of pushing it through the footer.
  const pitch=READING_PITCH-DESCENT_ANGLE*progress;
  const aim=-.88*progress*progress;
  const target:Vec3=[0,aim*Math.cos(pitch),-aim*Math.sin(pitch)];
  return {readingDepth:undefined,target,yaw:0,pitch,distance:READING_DISTANCE*(1-.135*progress),
    fitDistance:READING_DISTANCE,extraZoom:1};
}

/** A look around the current stop. Wide planes swing farther for the
 * same rotation. Limit that travel and keep the far planes face up. */
export function readingOrbitLimits(planes:readonly ReadingPlane[],layerId:string|undefined,aspect:number){
  const {pitch}=readingStop(planes,layerId);
  if(planes[0]?.overhead)return {yawLimit:Math.min(.19,.24/aspect),pitchMin:pitch-.16,pitchMax:.08};
  return {
    yawLimit:Math.min(.26,.32/aspect),
    pitchMin:Math.max(READING_PITCH-DESCENT_ANGLE,pitch-.16),
    pitchMax:pitch+.1,
  };
}

// A marker's screen height does not depend on its horizontal displacement.
// Reserve its horizontal clearance at both ends of the camera path. Vertical
// perspective compresses rows toward the lower stop, even at fixed zoom.
interface Row {y:number;scale:number}
interface Placement {id:string;u:number;v:number;rows:Row[]}
function rowAt([x,y,z]:Vec3,stop:ReturnType<typeof readingStop>,focal:number):Row{
  const c=Math.cos(stop.pitch),s=Math.sin(stop.pitch);
  y-=stop.target[1];z-=stop.target[2];
  const scale=focal/(stop.distance-y*s-z*c);
  return {y:(y*c-z*s)*scale,scale:x*scale};
}

// Sweep in each direction, leaving uncluttered points unchanged and
// distributing local conflicts to both sides. A skyline per pixel row
// bounds work per marker even when all authored coordinates coincide.
function clearRows(points:Placement[],gap:number){
  if(points.length<2)return 1;
  const edge=.94;
  const sorted=points.slice().sort((a,b)=>a.u*a.rows[0].scale-b.u*b.rows[0].scale||(a.id<b.id?-1:1));
  function sweep(items:Placement[],sign:number){
    const limits=items[0].rows.map(()=>new Map<number,{x:number;y:number}>());
    let last=-Infinity;
    return items.map(({u,rows})=>{
      let next=Math.max(-edge,last/rows[0].scale,sign*u);
      for(const [i,row] of rows.entries()){
        const lane=limits[i];
        for(let k=Math.floor(row.y-gap);k<=Math.floor(row.y+gap);k++){
          const prior=lane.get(k);
          if(!prior)continue;
          const dy=prior.y-row.y;
          if(Math.abs(dy)<gap)next=Math.max(next,(prior.x+Math.sqrt(gap*gap-dy*dy))/row.scale);
        }
      }
      for(const [i,row] of rows.entries()){
        const lane=limits[i],k=Math.floor(row.y),x=next*row.scale;
        if((lane.get(k)?.x??-Infinity)<x)lane.set(k,{x,y:row.y});
      }
      last=next*rows[0].scale;
      return next*sign;
    });
  }
  const left=sweep(sorted,1);
  if(left.every((u,i)=>u===sorted[i].u))return 1;
  const right=sweep(sorted.slice().reverse(),-1).reverse();
  for(const [i,p] of sorted.entries())p.u=(left[i]+right[i])*.5;
  // Push an overflowing cluster inward instead of clipping several markers
  // to the same point. If a row is physically too long, retain its ordering.
  for(const sign of [1,-1]){
    if(!sorted.some(p=>sign*p.u<-edge))continue;
    const order=sign>0?sorted:sorted.slice().reverse();
    const fit=sweep(order,sign);
    for(const [i,p] of order.entries())p.u=fit[i];
  }
  // A row wider than the viewport is pannable. Never scale the collision
  // solution down to fit the decorative plane: that reintroduces overlaps.
  const extent=sorted.reduce((size,p)=>Math.max(size,Math.abs(p.u)),edge);
  if(extent>edge){
    const [lo,hi]=sorted.reduce(([lo,hi],p)=>[Math.min(lo,p.u),Math.max(hi,p.u)],[Infinity,-Infinity]);
    for(const p of sorted)p.u-=(lo+hi)/2;
    return (hi-lo)/(2*edge);
  }
  return 1;
}

/** A disposable view of the complete set of authored displays. Neither the
 * selection nor navigation edges are inputs. Empty levels consume no space
 * here but retain their position in the author's navigation order. */
export function pyramidLayout(nodes:readonly SpatialNode[],layers:readonly {id:string}[],
  view:ReadingViewport,fov:number){
  const groups=new Map(layers.map(layer=>[layer.id,[] as SpatialNode[]]));
  for(const n of nodes)if(n.kind==='record')groups.get(n.layerId)?.push(n);
  const bands=[...groups].filter(([,items])=>items.length);
  const positions=new Map<string,Vec3>();
  const stops=[stopAt(0),stopAt(1)];
  const planes:ReadingPlane[]=[];
  const {canvasHeight,width,height}=view;
  const focal=canvasHeight/(2*Math.tan(fov*Math.PI/360));
  // The toolbar sits over the top of the canvas. The camera offset already
  // reserves a footer; use part of that spare space for the widest plane.
  const top=Math.min(54,height*.15);
  const bottom=height+Math.min(32,(canvasHeight-height)*.38);
  const step=(bottom-top)/Math.max(1,bands.length);
  // Reserve space for the dolly at the bottom. The taper refers to the
  // front edges in the initial view. The camera supplies the rest.
  const frontWidths=bands.map((_,i)=>bands.length===1?.85:.38+.34*i/(bands.length-1));
  const weight=frontWidths.reduce((sum,w)=>sum+w,0);
  let y=top;
  for(const [i,[id,items]] of bands.entries()){
    const progress=bands.length===1?1:i/(bands.length-1);
    const slot=(bottom-top)*frontWidths[i]/weight;
    // The front and back edges include margins. Budget a marker and a
    // second marker of breathing room in both axes, using usable area.
    const area=width*frontWidths[i]*.82*slot*.64;
    // Keep enough room for the outline, not just the dots. Shape and density
    // belong to the authored layer, independent of selection and text zoom.
    const topicArea=items.some(node=>node.topic)?items.length*titleCellWidth*cellHeight:0;
    if(Math.max(items.length*20**2,topicArea)>area)
      return expandedTerraces(bands,view,focal);
    const middle=y+slot*.47;
    y+=slot;
    const distance=READING_DISTANCE*(1.16-.23*progress);
    const fall=Math.min(slot*.405,(slot-.16*step)*.5);
    // Limit the depth of each plane in terms of its projected height.
    // Otherwise the steeper look up the stack would show its underside.
    const relief=Math.min(.06,fall/focal*(.9-.64*progress));
    const halfWidth=width*.5*frontWidths[i]*(1-relief);
    // The linear plane transform is solved for the projected front edge.
    // Dividing by camera depth afterwards gives a true perspective taper.
    const point=(u:number,v:number):Vec3=>{
      const z=distance*(1-relief*v);
      return world(halfWidth*u*distance/focal,((height/2-middle)*z-fall*(1-relief)*distance*v)/focal,
        READING_DISTANCE-z);
    };
    planes.push({id,count:items.length,...(topicArea&&{topicTitleCapacity:area/cellHeight}),corners:[point(-1,-1),point(1,-1),point(1,1),point(-1,1)]});
    const widthNeeded=placeOnPlane(items,point,stops,focal,positions,.82+.09*progress,.8,{spreadColumn:true});
    if(widthNeeded>1)return expandedTerraces(bands,view,focal);
  }
  return {positions,planes};
}

/** The compact stack cannot always provide usable marker separation. Give
 * each terrace its own vertical budget and translate the camera along the
 * stack. A stop is independent of selection. Free panning and the explicit
 * overview remain available even when another plane is out of frame. */
function expandedTerraces(bands:[string,SpatialNode[]][],view:ReadingViewport,focal:number){
  const planes:ReadingPlane[]=[];
  const positions=new Map<string,Vec3>();
  const {width,height}=view;
  const unit=READING_DISTANCE/focal;
  const outline=bands.some(([,items])=>items.some(node=>node.topic));
  const topWidth=outline ? .7 : .58;
  let bottom=0;
  for(const [i,[id,items]] of bands.entries()){
    const progress=i/Math.max(1,bands.length-1);
    const rows=Math.ceil(Math.sqrt(items.length));
    // Reserve a little of the next layer beyond the front edge. Very large
    // layers are allowed to extend beyond both sides of the aperture.
    const w=Math.max(width*(topWidth+(.9-topWidth)*progress),rows*38);
    const columns=Math.max(1,Math.floor(w*.85/titleCellWidth));
    const captionRows=Math.max(rows,Math.ceil(items.length/columns));
    // Leave room above, across and below each row in a tree. Keep a
    // visible sliver of the next layer even for a deep or very wide tree.
    const topicHeight=items.some(n=>n.topic)?Math.min(height*.68,captionRows*(3*titleLineHeight+8)):0;
    const h=Math.max(height*.26,rows*34,topicHeight);
    const centre=bottom+h/2;
    bottom+=h+Math.max(58,height*.10);
    // Reserve the wrapped reading toolbar and one title above the first row.
    const inset=66+(topicHeight?titleLineHeight:0);
    const aim=i===0?Math.max(centre,height*.5-inset):centre;
    const terraceTarget=world(0,-aim*unit,0);
    const point=(u:number,v:number):Vec3=>world(w/2*u*unit,-(centre+h/2*v)*unit,.85*v);
    const plane:ReadingPlane={id,count:items.length,terraceTarget,
      ...(topicHeight&&{topicTitleCapacity:w*.85*h*.8/cellHeight}),
      corners:[point(-1,-1),point(1,-1),point(1,1),point(-1,1)]};
    planes.push(plane);
    const stop=readingStop([plane],id);
    const extent=placeOnPlane(items,point,[stop],focal,positions,.85,.8,{gap:18,spreadColumn:true});
    if(extent>1)plane.corners=[point(-extent,-1),point(extent,-1),point(extent,1),point(-extent,1)];
  }
  return {positions,planes};
}

/** Both readings preserve authored ordering and use the same collision sweep.
 * The world plane and the cameras used for clearance belong to each view. */
export function placeOnPlane(items:readonly SpatialNode[],point:(u:number,v:number)=>Vec3,
  stops:readonly ReturnType<typeof readingStop>[],focal:number,positions:Map<string,Vec3>,spread:number,vertical:number,
  {gap=12,spreadColumn=false}:{gap?:number;spreadColumn?:boolean}={}){
  let left=Infinity,right=-Infinity,low=Infinity,high=-Infinity;
  for(const {position:[x,y]} of items){
    left=Math.min(left,x);right=Math.max(right,x);low=Math.min(low,y);high=Math.max(high,y);
  }
  // A column from automatic placement has no horizontal extent. Seen from
  // below, its depth can collapse to a sliver. Let the reading order run
  // across the terrace if there is room at both stops. Dense columns still
  // have the full depth available, and overhead retains the authored axes.
  const across=spreadColumn&&right===left&&high>low&&stops.every(stop=>
    2*rowAt(point(spread,0),stop,focal).scale>=(items.length-1)*gap*2);
  const placements=items.map(n=>{
    const [x,y]=n.position;
    const order=low===high?0:2*(high-y)/(high-low)-1;
    const u=across?order:right===left?0:2*(x-left)/(right-left)-1;
    const v=order*vertical*(across?.25:1);
    const edge=point(1,v);
    return {id:n.renderId,u:u*spread,v,rows:stops.map(stop=>rowAt(edge,stop,focal))};
  });
  const extent=clearRows(placements,gap);
  for(const p of placements)positions.set(p.id,point(p.u,p.v));
  return extent;
}
