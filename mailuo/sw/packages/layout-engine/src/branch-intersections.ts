export interface BranchPoint {x:number;y:number;}
export interface ProjectedBranchSegment {from:BranchPoint;to:BranchPoint;fromId?:string;toId?:string;}
export type BranchIntersection='none'|'cross'|'overlap';

/** Classify actual projected segments; only a genuinely shared endpoint is exempt. */
export function classifyBranchIntersection(a:ProjectedBranchSegment,b:ProjectedBranchSegment):BranchIntersection{
  const ax=a.to.x-a.from.x,ay=a.to.y-a.from.y,bx=b.to.x-b.from.x,by=b.to.y-b.from.y;
  const square=ax*ax+ay*ay,otherSquare=bx*bx+by*by;if(square<1e-12||otherSquare<1e-12)return 'none';
  const qx=b.from.x-a.from.x,qy=b.from.y-a.from.y,cross=(x:number,y:number,u:number,v:number)=>x*v-y*u;
  const denom=cross(ax,ay,bx,by),tolerance=1e-8;
  const endpoint=(segment:ProjectedBranchSegment,t:number)=>Math.abs(t)<tolerance?segment.fromId:Math.abs(t-1)<tolerance?segment.toId:undefined;
  const shared=(t:number,u:number)=>{const first=endpoint(a,t),second=endpoint(b,u);return first!==undefined&&first===second;};
  if(Math.abs(denom)<tolerance){
    if(Math.abs(cross(qx,qy,ax,ay))>tolerance)return 'none';
    const t0=(qx*ax+qy*ay)/square,t1=t0+(bx*ax+by*ay)/square;
    const lo=Math.max(0,Math.min(t0,t1)),hi=Math.min(1,Math.max(t0,t1));
    if(hi<lo-tolerance)return 'none';
    if((hi-lo)*Math.sqrt(square)>1e-5)return 'overlap';
    const px=a.from.x+lo*ax,py=a.from.y+lo*ay,u=((px-b.from.x)*bx+(py-b.from.y)*by)/otherSquare;
    return shared(lo,u)?'none':'cross';
  }
  const t=cross(qx,qy,bx,by)/denom,u=cross(qx,qy,ax,ay)/denom;
  if(t< -tolerance||t>1+tolerance||u< -tolerance||u>1+tolerance)return 'none';
  return shared(t,u)?'none':'cross';
}
