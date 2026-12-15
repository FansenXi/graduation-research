import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';

/** A fit in the camera's own basis. For a marker at (x,z), the two
 * horizontal constraints are x ± (cameraZ - z) * tanX. Fitting their
 * envelope centres the projected stack even with different layer depths. */
export function stackFrame(points:readonly Vec3[],fov:number,height:number,region:{width:number;height:number}){
  const depths=[...new Set(points.map(point=>point[2]))].sort((a,b)=>b-a);
  if(depths.length<2)return;
  const pxPerUnit=Math.max(height,1)/(2*Math.tan(fov*Math.PI/360));
  const horizontal=Math.max(.01,.82*region.width/(2*pxPerUnit));
  const vertical=Math.max(.01,.74*region.height/(2*pxPerUnit));
  const byDepth=new Map(depths.map((depth,i)=>[depth,i]));
  const fit=(tilt:number)=>{
    const s=Math.sin(tilt),c=Math.cos(tilt);
    let left=Infinity,right=-Infinity,bottom=Infinity,top=-Infinity,near=-Infinity,far=Infinity;
    const transformed=points.map(([x,y,z])=>{
      const up=y*c+z*s,depth=z*c-y*s;
      left=Math.min(left,x-depth*horizontal);right=Math.max(right,x+depth*horizontal);
      bottom=Math.min(bottom,up-depth*vertical);top=Math.max(top,up+depth*vertical);
      near=Math.max(near,depth);far=Math.min(far,depth);
      return {up,depth,index:byDepth.get(z)!};
    });
    const x=(left+right)/2,y=(top+bottom)/2,z=(near+far)/2;
    const eye=Math.max(near+1,z+6,(right-left)/(2*horizontal),(top-bottom)/(2*vertical));
    const bands=depths.map(()=>({min:Infinity,max:-Infinity}));
    for(const point of transformed){
      const pixel=(point.up-y)*pxPerUnit/(eye-point.depth);
      const band=bands[point.index];
      band.min=Math.min(band.min,pixel);band.max=Math.max(band.max,pixel);
    }
    let gap=Infinity;
    for(let i=1;i<bands.length;i++)gap=Math.min(gap,bands[i-1].min-bands[i].max);
    return {gap,target:[x,y*c-z*s,y*s+z*c] as Vec3,pitch:-tilt,distance:eye-z};
  };
  // Use the shallowest view with space for two marker outlines between
  // layers. If a stack is too dense, keep its best achievable separation.
  const clearance=24;
  let best=fit(.4);
  for(let i=1;i<=9&&best.gap<clearance;i++){
    const next=fit(.4+.05*i);
    if(next.gap>best.gap)best=next;
  }
  return best;
}

/** Determine whether a fitted stack leaves a usable working area on the
 * active layer. Evaluate projected centres, not the other layers' extents.
 * A single close pair does not force a camera change in an unrelated area. */
export function editingFrame(points:readonly Vec3[],project:(point:Vec3)=>{x:number;y:number},
  focal:number,region:{width:number;height:number},pitch:number,subject?:Vec3){
  if(points.length<2)return;
  const gap=32;
  const cells=new Map<string,{x:number;y:number}>();
  let crowded=0,left=Infinity,right=-Infinity,top=-Infinity,bottom=Infinity;
  for(const point of points){
    const {x,y}=project(point),col=Math.floor(x/gap),row=Math.floor(y/gap);
    let near=false;
    for(let i=col-1;i<=col+1&&!near;i++)for(let j=row-1;j<=row+1;j++){
      const other=cells.get(i+','+j);
      if(other&&Math.hypot(other.x-x,other.y-y)<gap){near=true;break;}
    }
    if(near)crowded++;
    cells.set(col+','+row,{x,y});
    left=Math.min(left,point[0]);right=Math.max(right,point[0]);
    top=Math.max(top,point[1]);bottom=Math.min(bottom,point[1]);
  }
  if(crowded*3<points.length)return;
  // Preserve the angle chosen to separate the authored depth bands. A
  // shallower tilt would project distant nodes over the active layer.
  const centre:Vec3=[(left+right)/2,(top+bottom)/2,points[0][2]];
  const spanX=right-left,spanY=(top-bottom)*Math.cos(pitch);
  const byLayer=Math.max(spanX*focal/(.8*region.width),spanY*focal/(.72*region.height))+
    Math.abs(Math.sin(pitch))*(top-bottom)/2;
  // Beyond the layer's capacity, show a working portion. An explicit fit
  // still uses the original whole stack. Authored points never move.
  const byDensity=Math.max(spanX/(points.length-1),spanY/(points.length-1),
    Math.sqrt(spanX*spanY/points.length))*focal/gap;
  return {pitch,target:subject??centre,distance:Math.max(5,Math.min(byLayer,byDensity))};
}

/** Adding an isolated display can make the layout engine reposition all
 * existing displays. Only recover when that edit leaves the canvas empty,
 * or when the first spread no longer fits the initial single-node camera.
 * Hiding/removing the last in-view items calls for a minimal pan to a
 * survivor, even when the camera has previously been moved by hand. */
export function contentChangeFrame(previous:number,points:readonly Vec3[],manual:boolean,
  project:(p:Vec3)=>{x:number;y:number;ndcZ:number},view:{x:number;y:number;width:number;height:number}){
  if(!points.length||points.length===previous)return;
  const removed=points.length<previous;
  let visible=0,nearest:Vec3|undefined,best=Infinity;
  for(const point of points){
    const {x,y,ndcZ}=project(point);
    const dx=x-view.x-view.width/2,dy=y-view.y-view.height/2;
    if(ndcZ<=-1||ndcZ>=1)continue;
    if(removed&&Math.abs(dx)<view.width/2&&Math.abs(dy)<view.height/2)return;
    if(Math.abs(dx)<view.width/2&&Math.abs(dy)<view.height/2)visible++;
    const d=dx*dx+dy*dy;
    if(d<best){best=d;nearest=point;}
  }
  if(!visible){
    // Keep authored zoom and orientation. Fitting a zero-area singleton
    // would move the lens to its minimum distance.
    if(removed||manual||points.length===1)return {reveal:nearest??points[0]};
    return {fit:true};
  }
  if(!manual&&previous<=1&&visible<points.length)return {fit:true};
}
