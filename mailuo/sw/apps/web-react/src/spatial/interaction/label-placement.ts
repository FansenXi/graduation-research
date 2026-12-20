import {lineIntersectsRect,type LabelLine} from '../../../../../packages/layout-engine/src/edge-label-placement.js';
import {LabelCollisionIndex,type LabelRect} from './label-collision.js';
import {attentionFor} from '../attention.js';
import {visualTokens} from '../visual-tokens.js';
import type {ReadingContext} from '../contracts.js';
import type {RuntimeNodeFrame} from '../runtime.js';

type Point={x:number;y:number};
export const TITLE_PADDING_X=5;
export const TITLE_PADDING_Y=2;

/** Normal selection uses the whole padded box. A placement crosshair can
 * reach the empty gutter around the text, never the text or a marker. */
export function titleContainsPoint(label:LabelRect,point:Point,placing=false){
  const x=placing?TITLE_PADDING_X:0,y=placing?TITLE_PADDING_Y:0;
  return point.x>=label.x+x&&point.x<=label.x+label.width-x&&
    point.y>=label.y+y&&point.y<=label.y+label.height-y;
}
type Side='above'|'below'|'left'|'right';
const sides:readonly Side[]=['above','below','left','right'];
const margin=8;
const markerClearance=4;
const rowSize=48;
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(n,max));

/** Only the selected display, its authored links and participating local
 * records keep foreground labels when the complete network is open. */
export function titleAttention(renderId:string,layerId:string,reading:ReadingContext|undefined,
  attention:RuntimeNodeFrame['attention']):RuntimeNodeFrame['attention']{
  if(!reading)return attention;
  if(reading.subjectRenderId)return attentionFor(renderId,reading);
  return reading.layerId===layerId?undefined:'context';
}

/** Bins span only canvas rows, even for endpoints projected far beyond the viewport. */
export class LabelLineIndex {
  private readonly rows:LabelLine[][];
  constructor(height:number){
    this.rows=Array.from({length:Math.ceil(height/rowSize)},()=>[]);
  }
  add(from:Point,to:Point){
    const line={from,to,relationId:'',renderId:''};
    const start=Math.max(0,Math.floor(Math.min(from.y,to.y)/rowSize));
    const end=Math.min(this.rows.length-1,Math.floor(Math.max(from.y,to.y)/rowSize));
    for(let i=start;i<=end;i++)this.rows[i].push(line);
  }
  crosses(rect:LabelRect):boolean{
    const start=Math.max(0,Math.floor(rect.y/rowSize));
    const end=Math.min(this.rows.length-1,Math.floor((rect.y+rect.height)/rowSize));
    for(let i=start;i<=end;i++){
      for(const line of this.rows[i]){
        if(Math.max(line.from.x,line.to.x)<rect.x||Math.min(line.from.x,line.to.x)>rect.x+rect.width)continue;
        if(lineIntersectsRect(line,rect))return true;
      }
    }
    return false;
  }
}

interface LabelPlacement {
  anchorX:number;anchorY:number;
  width:number;height:number;
  preferred?:Side;
  important:boolean;
  active:boolean;
  gap:number;
  /** A foreground caption can use free channels between rows on a dense map. */
  searchRows?:boolean;
  /** Dense authored stacks use leader lines around a cluster instead of covering markers. */
  stacked?:boolean;
  /** A visible title under the pointer keeps its original hit area. */
  pinned?:LabelRect;
  /** Allow a topic to slide along its marker before abbreviating it. */
  flexible?:boolean;
  /** The same clearance applies to proposed, reserved and pinned boxes. */
  inset?:number;
  /** Keep a displaced editing title connected without crossing another marker. */
  avoidLeaderBodies?:boolean;
  /** Consult the exact ring clearance when preferred margins leave a title out. */
  tight?:boolean;
  /** Bound relocation work after an existing title budget has been reserved. */
  boundedSearch?:boolean;
  /** A selected editing title can cover a background edge before abbreviating. */
  preferComplete?:boolean;
  /** Try a clear row for a primary title before splitting it into a column. */
  preferSingleRow?:boolean;
}

export interface LabelSpace {
  width:number;
  height:number;
  occupied:LabelCollisionIndex;
  bodies:LabelCollisionIndex;
  lines:LabelLineIndex;
  foreground?:LabelLineIndex;
}

/** Keep the selected record's action attached to the title. In a dense
 * plane a marker can block one end of the row but leave the other clear. */
export function placeReadAction(title:LabelRect,space:Pick<LabelSpace,'width'|'height'|'occupied'|'bodies'>):LabelRect|undefined{
  const width=66,height=26,gap=4;
  const fit=(x:number,y:number)=>{
    if(x<gap||x+width>space.width-gap||y<gap||y+height>space.height-gap)return;
    const rect={x,y,width,height};
    if(!space.occupied.collides(rect)&&!space.bodies.collides(rect))return rect;
  };
  const left=title.x,right=left+title.width,top=title.y,bottom=top+title.height;
  const above=top-gap-height,below=bottom+gap;
  for(const x of [left,right-width,(left+right-width)/2]){
    const rect=fit(x,below)??fit(x,above);
    if(rect)return rect;
  }
  for(const y of [top,bottom-height,(top+bottom-height)/2]){
    const rect=fit(right+gap,y)??fit(left-width-gap,y);
    if(rect)return rect;
  }
  // A crowded row can still accept a partially offset button. Require a
  // shared span so it cannot appear to belong to an unrelated record.
  for(let d=8;d<=width-24;d+=8){
    for(const x of [left-d,right-width+d]){
      const rect=fit(x,below)??fit(x,above);
      if(rect)return rect;
    }
  }
}

/** Point along the projected walk, not its end-to-end chord. A short or
 * crowded step can omit its chevron without hiding the underlying line. */
export function stepDirection(path:readonly Point[],space:LabelSpace){
  const distances=[0];
  for(let i=1;i<path.length;i++){
    distances.push(distances[i-1]+Math.hypot(path[i].x-path[i-1].x,path[i].y-path[i-1].y));
  }
  const length=distances.at(-1)!;
  if(length<42)return;
  for(const fraction of [.56,.45,.66,.34,.76,.24]){
    const offset=length*fraction;
    const i=distances.findIndex(value=>value>=offset);
    if(i<1)continue;
    const a=path[i-1],b=path[i],dx=b.x-a.x,dy=b.y-a.y;
    const t=(offset-distances[i-1])/(distances[i]-distances[i-1]);
    const x=a.x+t*dx,y=a.y+t*dy,box={x:x-7,y:y-7,width:14,height:14};
    if(x<8||y<8||x>space.width-8||y>space.height-8||space.occupied.collides(box)||space.bodies.collides(box))continue;
    return {x,y,angle:Math.atan2(dy,dx),box};
  }
}

/**
 * All offsets start at the marker, not at a previously viewport-clamped title.
 * Never shift a caption a whole title width to escape a collision. Primary and
 * route titles can use nearby free rows with a leader back to the marker.
 */
export function placeNodeTitle(label:LabelPlacement,space:LabelSpace,compact?:Pick<LabelRect,'width'|'height'>):LabelRect|undefined{
  // Dates are optional. If space only admits the name, preserve it and
  // keep that smaller hit area when the pointer moves over it.
  if(!compact)return findTitleBox(label,space);
  const nameOnly={...label,...compact};
  if(label.pinned?.height===compact.height)return findTitleBox(nameOnly,space);
  return findTitleBox(label,space)??findTitleBox(nameOnly,space);
}

/** Keep an outward-facing title in the space between its marker and
 * the canvas edge. A very small fragment is less useful than trying a
 * different side; leave those cases to the ordinary placement search. */
export function topicSideWidth(x:number,parentX:number,canvasWidth:number,gap:number,fontSize:number,limit:number){
  const outward=parentX>x?x:canvasWidth-x;
  const width=Math.floor(outward-gap-margin);
  return Math.abs(parentX-x)>gap&&width>=fontSize*6?Math.min(width,limit):limit;
}

export function editingTopicTitleWidth(options:{authored:boolean;reading:boolean;topic:boolean;active:boolean;
  layerId:string;currentLayerId:string|undefined;fullWidth:number;singleWidth:number;maxWidth:number;fontSize:number},
  rows:2|3=2):number|undefined{
  const {authored,reading,topic,active,layerId,currentLayerId,fullWidth,singleWidth,maxWidth,fontSize}=options;
  if(!authored||reading||!topic||active||layerId!==currentLayerId||fullWidth<=singleWidth)return;
  const width=Math.max(singleWidth,Math.ceil(fullWidth/rows)+10+2*fontSize);
  return width<=maxWidth?width:undefined;
}

type TitleSize=Pick<LabelRect,'width'|'height'>;
export interface TopicTitleSize extends TitleSize {rows:number;truncated:boolean;}

/** Keep note and padding space out of the text measure. Even a title shorter
 * than the usual single-line limit may fit in a narrow gap on two lines. */
export function topicTitleSizes(fullWidth:number,extra:number,fontSize:number,maxWidth:number,detailHeight:number,
  preferredWidth?:number,text?:string):TopicTitleSize[]{
  const sizes:TopicTitleSize[]=[];
  const ink=fullWidth-extra;
  const cells=text&&text.length>=4&&ink<=12.5*fontSize&&ink>=text.length*fontSize&&
    /^[\p{Unified_Ideograph}][\p{Unified_Ideograph}，、：。]+$/u.test(text)?text:undefined;
  const punctuated=cells&&/[，、：。]/.test(cells)?cells:undefined;
  const add=(width:number,rows:number,truncated=false)=>{
    if(width>maxWidth||width<=extra||sizes.some(s=>s.width===width&&s.rows===rows))return;
    if(rows>1&&punctuated){
      // Line breaking carries a glyph to the next row with its closing
      // punctuation. Check both the usual padded widths and the tight
      // candidates, otherwise even a four-glyph label can lose its last row.
      const columns=Math.floor((width-extra)*punctuated.length/ink);
      let offset=0;
      for(let row=0;row<rows&&offset<punctuated.length;row++){
        let end=Math.min(offset+columns,punctuated.length);
        while(end>offset&&end<punctuated.length&&/[，、：。]/.test(punctuated[end]!))end--;
        if(end===offset)return;
        offset=end;
      }
      if(offset<punctuated.length)return;
    }
    sizes.push({width,height:Math.ceil(fontSize*1.3*rows)+4+detailHeight,rows,truncated});
  };
  if(fullWidth<=220)add(fullWidth,1);
  for(const rows of [2,3,4]){
    if(ink<rows*1.4*fontSize)break;
    if(rows===4&&(ink>8.5*fontSize||text&&/[，、：。]/.test(text)))break;
    // Allow a CJK punctuation pair or a short unbreakable word at a wrap.
    const width=Math.ceil(ink/rows+fontSize*(ink<6*fontSize||rows===4 ? .65 : 1.5))+extra;
    if(rows===2&&preferredWidth&&preferredWidth>width)add(preferredWidth,rows);
    if(width<fullWidth)add(width,rows);
  }
  // A one-cell increase can keep a punctuation pair together.
  if(cells){
    for(const rows of [2,3,4]){
      const columns=Math.ceil(cells.length/rows);
      if(columns<2||Math.ceil(cells.length/columns)!==rows)continue;
      add(Math.ceil(ink*columns/cells.length)+extra,rows);
      if(punctuated&&columns+1<cells.length&&/[，、：。]/.test(cells[columns]!))
        add(Math.ceil(ink*(columns+1)/cells.length)+extra,rows);
    }
  }
  if(fullWidth>220)add(fullWidth,1);
  for(const width of [Math.min(190,maxWidth),144,112,88,68,52]){
    if(width<fullWidth&&width>=extra+fontSize*2)add(width,1,true);
  }
  return sizes;
}

/** Keep the current hit area on pointer entry. Try every complete layout
 * before spending the last free space on an abbreviated, single-line label. */
export function placeEditingTopicTitle(label:LabelPlacement,space:LabelSpace,compact:TitleSize,
  sizes:readonly TopicTitleSize[]=[
    {width:label.width,height:label.height,rows:2,truncated:false},
    {...compact,rows:1,truncated:true},
  ]){
  // A retained or abbreviated box still needs a clear path to its owner.
  label={...label,avoidLeaderBodies:true};
  const pin=label.pinned;
  const pinned=pin&&sizes.find(s=>s.width===pin.width&&s.height===pin.height);
  const ordered=pinned?[pinned,...sizes.filter(s=>s!==pinned)]:sizes;
  // Try complete nearby boxes and free rows without crossing a line before
  // accepting a crossed fallback. Keep a pinned pointer target stable.
  if(pin){
    const size=pinned;
    if(size){
      const rect=findTitleBox({...label,width:size.width,height:size.height,active:false,searchRows:false,flexible:true},space);
      if(rect&&rect.x===pin.x&&rect.y===pin.y)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:size.truncated};
    }
  }
  const complete=ordered.filter(size=>!size.truncated),short=ordered.filter(size=>size.truncated);
  const place=(group:readonly TopicTitleSize[],rows:boolean,avoidLines:boolean)=>{
    for(const size of group){
      const request={...label,width:size.width,height:size.height,active:false,
        ...(rows?{important:false}:{searchRows:false,flexible:!label.boundedSearch})};
      const rect=findTitleBox(request,space,avoidLines);
      if(rect)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:size.truncated};
    }
  };
  if(label.preferSingleRow){
    const single=complete.find(size=>size.rows===1);
    if(single){
      const rect=findTitleBox({...label,...single,active:false,important:false,searchRows:true},space,true);
      if(rect)return {rect,wrapped:false,rows:1,truncated:false};
    }
  }
  const nearComplete=place(complete,false,true);
  if(nearComplete)return nearComplete;
  // If a line is the only obstacle to a nearby complete title, look for a
  // complete free row before abbreviating it. Other crowding keeps the
  // established preference for a short title close to its marker.
  const crossed=place(complete,false,false);
  if(label.searchRows&&crossed&&(space.lines.crosses(crossed.rect)||space.foreground?.crosses(crossed.rect))){
    const clear=place(complete,true,true);if(clear)return clear;
  }
  // A selected title has its own background. A line behind it can be
  // interrupted, but occupied labels and other markers must stay clear.
  if(label.preferComplete&&crossed&&!space.foreground?.crosses(crossed.rect))return crossed;
  const nearShort=place(short,false,true);
  if(nearShort)return nearShort;
  if(label.searchRows){
    const clear=place(complete,true,true)??place(short,true,true);if(clear)return clear;
  }
  const fallback=place(ordered,false,false)??(label.searchRows?place(ordered,true,false):undefined);
  if(fallback)return fallback;
  // Only an active marker may displace a background body at extreme zoom.
  if(label.active){
    const rect=findTitleBox({...label,...compact},space);
    if(rect)return {rect,wrapped:false,rows:1,truncated:true};
  }
}

const maxSlideGap=6;

// Every close candidate touches a square around its marker. Its nearer edge
// is inside the square and its far edge must extend past it, allowing half
// a pixel of rounding. Samples no farther apart than the shortest side
// hit that interval, including its corners. If every sample is blocked,
// no size can fit. Dense grids avoid hundreds of futile probes per marker.
function hasFreeEdge(label:LabelPlacement,space:LabelSpace,sizes:readonly TopicTitleSize[]){
  let shortest=Infinity;
  for(const size of sizes)if(!size.truncated)shortest=Math.min(shortest,size.width,size.height);
  if(!Number.isFinite(shortest))return false;
  if(shortest<maxSlideGap+markerClearance)return true;
  const radius=label.gap+maxSlideGap;
  const count=Math.ceil(2*radius/shortest);
  const point={x:0,y:0,width:0,height:0};
  const free=(dx:number,dy:number)=>{
    point.x=label.anchorX+dx;point.y=label.anchorY+dy;
    return !space.bodies.collides(point)&&!space.occupied.collides(point);
  };
  for(let i=0;i<count;i++){
    const t=radius*(2*i/count-1);
    if(free(t,-radius)||free(radius,t)||free(-t,radius)||free(-radius,-t))return true;
  }
  return false;
}

// Only unclaimed space may replace a missing or abbreviated title. The
// other labels, inactive markers, controls and lines stay reserved.
export function fitEditingTopicGap(label:LabelPlacement,space:LabelSpace,sizes:readonly TopicTitleSize[]){
  if(!hasFreeEdge(label,space,sizes))return;
  for(const size of sizes){
    if(size.truncated)continue;
    const rect=findTitleBox({...label,width:size.width,height:size.height,tight:true,avoidLeaderBodies:true,
      important:false,active:false,pinned:undefined},space,true);
    if(rect)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:false};
  }
}

/** Reserve the original compact-first budget before improving crossed titles. */
export function reserveEditingTopicTitle(label:LabelPlacement,space:LabelSpace,sizes:readonly TopicTitleSize[]){
  label={...label,avoidLeaderBodies:true};
  const pin=label.pinned,pinned=pin&&sizes.find(s=>s.width===pin.width&&s.height===pin.height);
  const ordered=pinned?[pinned,...sizes.filter(s=>s!==pinned)]:sizes;
  for(const size of ordered){
    const rect=findTitleBox({...label,width:size.width,height:size.height,active:false,searchRows:false,flexible:true},space);
    if(rect)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:size.truncated};
  }
  if(label.searchRows)for(const size of ordered){
    const rect=findTitleBox({...label,width:size.width,height:size.height,active:false,important:false},space);
    if(rect)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:size.truncated};
  }
  if(label.active&&sizes.length){
    const size=sizes[0],rect=findTitleBox({...label,width:size.width,height:size.height},space);
    if(rect)return {rect,wrapped:size.rows>1,rows:size.rows,truncated:size.truncated};
  }
}

/** In free space, let a wrapped title use a wider box with fewer rows.
 * Keep the candidate next to its marker and leave one text row of clearance
 * for neighbouring markers and titles. An existing hit box stays fixed. */
export function relaxEditingTopicTitle(label:LabelPlacement,space:LabelSpace,sizes:readonly TopicTitleSize[],
  current:NonNullable<ReturnType<typeof placeEditingTopicTitle>>,vertical:'above'|'below'='above'){
  if(label.pinned||current.truncated||current.rows<2)return current;
  const clearance=Math.ceil(current.rect.height/current.rows);
  for(const size of sizes){
    if(size.truncated||size.rows>=current.rows||size.width<=current.rect.width)continue;
    const rect=findTitleBox({...label,width:size.width,height:size.height,preferred:vertical,important:false,active:false,searchRows:false,flexible:false},space);
    if(!rect)continue;
    const dx=Math.max(rect.x-label.anchorX,0,label.anchorX-(rect.x+rect.width));
    const dy=Math.max(rect.y-label.anchorY,0,label.anchorY-(rect.y+rect.height));
    if(Math.hypot(dx,dy)>label.gap+2||space.lines.crosses(rect)||space.foreground?.crosses(rect))continue;
    let halo:LabelRect;
    if(rect.y+rect.height<=label.anchorY){
      halo={x:rect.x-clearance,y:rect.y-clearance,width:rect.width+2*clearance,height:rect.height+clearance};
    }else if(rect.y>=label.anchorY){
      halo={x:rect.x-clearance,y:rect.y,width:rect.width+2*clearance,height:rect.height+clearance};
    }else if(rect.x+rect.width<=label.anchorX){
      halo={x:rect.x-clearance,y:rect.y-clearance,width:rect.width+clearance,height:rect.height+2*clearance};
    }else{
      halo={x:rect.x,y:rect.y-clearance,width:rect.width+clearance,height:rect.height+2*clearance};
    }
    if(space.occupied.collides(halo)||space.bodies.collides(halo))continue;
    return {rect,wrapped:size.rows>1,rows:size.rows,truncated:false};
  }
  return current;
}

/** Leave room for the hover ring before the pointer arrives. */
export function markerLabelGap(radius:number){
  return Math.max(visualTokens.size.previousRingPx+2,Math.ceil(radius)+markerClearance);
}

// Move the visible caption with the held point. Selection can enlarge
// the title and marker on pointer down. Grow away from the marker on
// the separated axis and keep the title centred on the other axis.
// The ordinary placement pass still rejects clipped or occluded boxes.
export function draggedTitleRect(from:LabelRect&{anchorX:number;anchorY:number},
  to:{anchorX:number;anchorY:number;width:number;height:number;radius:number}):LabelRect{
  const gap=markerLabelGap(to.radius);
  const axis=(offset:number,oldSize:number,size:number)=>{
    if(offset>=0)return Math.max(gap,offset);
    if(offset+oldSize<=0)return Math.min(-gap,offset+oldSize)-size;
    return offset+(oldSize-size)/2;
  };
  return {
    x:Math.round(to.anchorX+axis(from.x-from.anchorX,from.width,to.width)),
    y:Math.round(to.anchorY+axis(from.y-from.anchorY,from.height,to.height)),
    width:to.width,height:to.height,
  };
}

/** When a crowded hub leaves no room on the branch, keep its role immediately
 * beside the same participant. A distant row could identify a different node. */
export function placeParticipantRole(label:Pick<LabelPlacement,'anchorX'|'anchorY'|'width'|'height'>,
  participant:{anchorX:number;anchorY:number;markerRadius:number},space:LabelSpace){
  const {anchorX,anchorY,markerRadius}=participant;
  if(anchorX<margin||anchorY<margin||anchorX>space.width-margin||anchorY>space.height-margin)return;
  const dx=anchorX-label.anchorX,dy=anchorY-label.anchorY;
  const preferred=Math.abs(dx)>Math.abs(dy)?dx>0?'right':'left':dy>0?'below':'above';
  return findTitleBox({anchorX,anchorY,width:label.width,height:label.height,preferred,
    important:false,active:false,gap:markerLabelGap(markerRadius)},space);
}

function findTitleBox(label:LabelPlacement,space:LabelSpace,avoidLines=false):LabelRect|undefined{
  const {anchorX:x,anchorY:y,width:w,height:h,preferred='above',gap}=label;
  const edge=label.inset??margin;
  const limitX=space.width-edge-w,limitY=space.height-edge-h;
  if(limitX<edge||limitY<edge)return;
  let overLine:LabelRect|undefined,overBody:LabelRect|undefined,overRoute:LabelRect|undefined;
  const leaderBlocked=(box:LabelRect)=>{
    if(!label.avoidLeaderBodies)return false;
    const targetX=clamp(x,box.x,box.x+box.width),targetY=clamp(y,box.y,box.y+box.height);
    const dx=targetX-x,dy=targetY-y,length=Math.hypot(dx,dy);
    if(label.tight&&length>gap+maxSlideGap)return true;
    for(let d=gap+2;d<length;d+=4){
      const px=x+dx*d/length,py=y+dy*d/length;
      const probe={x:px-1,y:py-1,width:2,height:2};
      if(space.bodies.collides(probe)||label.tight&&space.occupied.collides(probe))return true;
    }
    return false;
  };
  const tryBox=(left:number,top:number)=>{
    if(left<edge||left>limitX||top<edge||top>limitY)return;
    // The DOM, occlusion tests and pointer regions all use the same pixel grid.
    const box={x:Math.round(left),y:Math.round(top),width:w,height:h};
    if(leaderBlocked(box))return;
    if(space.occupied.collides(box))return;
    if(space.bodies.collides(box)){
      // At extreme zoom-out an entire grid can be tighter than a single glyph.
      // Hover or selection must still expose its name, even over a dim marker.
      if(label.active&&!label.stacked)overBody??=box;
      return;
    }
    // A name can sit over a background edge before it covers a bright
    // reading path. No route is indexed in both sets.
    if(space.foreground?.crosses(box)){overRoute??=box;return;}
    if(space.lines.crosses(box)){overLine??=box;return;}
    return box;
  };
  // When an outward-facing caption cannot fit beside a marker on a narrow
  // canvas, keep its width on that side as it wraps above or below the marker.
  const inset=Math.min(w/2,32);
  const align=preferred==='left'?w-inset:preferred==='right'?inset:w/2;
  const centeredX=clamp(x-align,edge,limitX),centeredY=clamp(y-h/2,edge,limitY);
  const cardinal=(side:Side,d:number)=>{
    switch(side){
      case 'above':return tryBox(centeredX,y-h-d);
      case 'below':return tryBox(centeredX,y+d);
      case 'left':return tryBox(x-w-d,centeredY);
      case 'right':return tryBox(x+d,centeredY);
    }
  };
  if(label.tight){
    // Slide only until the marker reaches an end of the box. Try the
    // minimum visible gap and two short steps outwards in the same lane.
    const slide=(d:number,off:number)=>{
      if(Math.abs(off)<=w/2){
        const box=tryBox(centeredX+off,y-h-d)??tryBox(centeredX+off,y+d);
        if(box)return box;
      }
      if(Math.abs(off)<=h/2)return tryBox(x-w-d,centeredY+off)??tryBox(x+d,centeredY+off);
    };
    for(let d=gap-markerClearance+1;d<gap+maxSlideGap;d+=4){
      for(let off=0;off<=Math.max(w,h)/2;off+=6){
        const box=slide(d,-off)||(off&&slide(d,off));
        if(box)return box;
      }
    }
    return;
  }
  const pinned=label.pinned;
  if(pinned&&pinned.width===w&&pinned.height===h&&pinned.x>=edge&&pinned.y>=edge&&
    pinned.x<=limitX&&pinned.y<=limitY&&!space.occupied.collides(pinned)&&!space.bodies.collides(pinned)&&!leaderBlocked(pinned))return pinned;
  const first=cardinal(preferred,gap);
  if(first)return first;
  for(const side of sides)if(side!==preferred){
    const box=cardinal(side,gap);
    if(box)return box;
  }
  if(label.stacked&&label.important&&(!overLine||avoidLines)){
    // In perspective, a cluster can be several markers wide. Search the
    // perimeter in short steps so nearby siblings keep separate hit areas.
    const reach=label.active?Math.max(space.width,space.height):label.searchRows?6*h:3*h;
    for(let d=gap;d<=reach;d+=4){
      for(const offset of [0,-d/2,d/2,-d,d]){
        const box=tryBox(x-w-d,centeredY+offset)??tryBox(x+d,centeredY+offset)
          ??tryBox(centeredX+offset,y-h-d)??tryBox(centeredX+offset,y+d);
        if(box)return box;
      }
      if(overLine&&!avoidLines)return overLine;
      // A short detour is worthwhile, but do not strand a title far from
      // its marker solely to keep a line uninterrupted.
      if(overRoute&&d>=gap+h&&!avoidLines)return overRoute;
    }
    return avoidLines?undefined:overRoute;
  }
  if(label.important){
    for(const top of [y-h-gap,y+gap]){
      for(const left of [x-6,x-w+6]){
        const box=tryBox(left,top);
        if(box)return box;
      }
    }
    if(label.flexible&&(!overLine||avoidLines)){
      // Another row or a near-edge control may block the centre of a side
      // while a small slide still leaves the marker against the title.
      for(const sign of [-1,1]){
        for(let offset=4;offset<h/2+4;offset+=4){
          const top=centeredY+sign*offset;
          const box=tryBox(x-w-gap,top)??tryBox(x+gap,top);
          if(box)return box;
        }
        for(let offset=8;offset<w/2;offset+=8){
          const left=centeredX+sign*offset;
          const box=tryBox(left,y-h-gap)??tryBox(left,y+gap);
          if(box)return box;
        }
      }
    }
    if(label.boundedSearch&&avoidLines&&overLine){
      // A marker near the canvas edge can have room for a complete caption
      // and its ring, but not all of the preferred air between them. Spend
      // only that air. The actual ring, other labels and lines stay reserved.
      const minimum=gap-markerClearance;
      const flush=(x+gap>limitX&&x+minimum<=limitX&&tryBox(limitX,centeredY))||
        (x-gap-w<edge&&x-minimum-w>=edge&&tryBox(edge,centeredY))||
        (y+gap>limitY&&y+minimum<=limitY&&tryBox(centeredX,limitY))||
        (y-gap-h<edge&&y-minimum-h>=edge&&tryBox(centeredX,edge));
      if(flush)return flush;
      // Sliding a short name along the row is cheaper and closer to the
      // marker than moving it to another row or wrapping it.
      for(let offset=8;offset<w/2;offset+=8)for(const dx of [-offset,offset]){
        const box=tryBox(centeredX+dx,y-h-gap)??tryBox(centeredX+dx,y+gap);
        if(box)return box;
      }
      // A steep fan can slice through the middle of a title even though
      // the same row is clear a little farther along. Keep the leader short.
      for(let d=gap+4;d<=gap+Math.min(48,w/2);d+=4){
        const box=cardinal('left',d)??cardinal('right',d);
        if(box)return box;
      }
    }
    // Keep a near caption on a quiet, opaque background ahead of a remote caption.
    if(!overLine||avoidLines)for(const side of sides){
      const box=cardinal(side,gap+h+4);
      if(box)return box;
    }
  }
  // A row of nodes staggered by a few pixels can leave a channel just tall
  // enough for a title. Probe the gaps, staying close to the marker and
  // keeping the short leader meaningful. Never shift background captions.
  if(label.searchRows&&(!overLine||avoidLines)){
    const directions=preferred==='above'?[-1,1]:[1,-1];
    const step=Math.max(8,Math.round(w/12));
    const reach=label.important?3*h:Math.min(60,3*h);
    for(let dy=0;dy<=reach;dy+=label.important?1:3){
      for(const sign of directions){
        const top=sign>0?y+gap+dy:y-gap-h-dy;
        if(top<edge||top>limitY)continue;
        for(let dx=0;dx<w/2;dx+=step){
          for(const left of dx?[centeredX-dx,centeredX+dx]:[centeredX]){
            const box=tryBox(left,top);
            if(box)return box;
          }
        }
        if(overLine&&!avoidLines)return overLine;
      }
    }
  }
  return avoidLines?undefined:overLine??overRoute??overBody;
}

/** The external toolbar is a sibling of the spatial workspace, outside its WebGL host. */
export function controlRects(container:HTMLElement,afterTitles:boolean):LabelRect[]{
  const host=container.closest('.canvas-frame')??container.parentElement;
  if(!host)return [];
  const origin=container.getBoundingClientRect(),result:LabelRect[]=[];
  for(const control of host.querySelectorAll<HTMLElement>('[data-spatial-ui],.canvas-toolbar > *,.canvas-reveal-banner,.status-bar-3d,[data-reading-plane]')){
    // All children of the edge overlay (captions, roles and both numbered
    // ends) are placed after titles. Their previous frame is never an obstacle.
    if(control.closest('[data-authored-edge-labels]'))continue;
    // The title pass positions plane names and note buttons. Only later
    // overlays see them, so the last frame never displaces the next one.
    // Hidden plane names still have a non-zero bounding rectangle.
    if(control.classList.contains('reading-plane-title')&&(!afterTitles||control.style.visibility!=='visible'))continue;
    if(!afterTitles&&(control.classList.contains('spatial-content-badge')||
      control.classList.contains('spatial-read-action')))continue;
    const rect=control.getBoundingClientRect();
    if(rect.width&&rect.height)result.push({x:rect.left-origin.left,y:rect.top-origin.top,width:rect.width,height:rect.height});
  }
  return result;
}

/** Clip a horizontal plane guide at the first actual obstruction without
 * moving any captions. The caption and marker indices include controls. */
export function planeRuleWidth(x:number,y:number,end:number,space:Pick<LabelSpace,'bodies'|'occupied'>){
  let lo=0,hi=Math.max(0,Math.floor(end-x));
  while(lo<hi){
    const width=Math.ceil((lo+hi)/2);
    const strip={x,y:y-2,width,height:4};
    if(space.occupied.collides(strip)||space.bodies.collides(strip))hi=width-1;
    else lo=width;
  }
  return Math.max(0,lo-4);
}
