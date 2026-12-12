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
