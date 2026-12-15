/** Distances are in populated layers. Positive means below the lens. */
export const PREVIEW_TRAVEL = .38;
const blend=(x:number)=>{
  const t=Math.min(1,Math.max(0,x));
  return t*t*(3-2*t);
};

/** The tested exponential interpolates .70 and 3 with a doubling per
 * additional layer. Outside that interval preserve the near silhouette
 * and bound the distant footprint, even on very deep stacks. */
export function overheadSpread(distance:number):number{
  if(distance<=1)return .70*Math.max(0,distance);
  if(distance>=3)return Math.min(distance,4);
  return .70+2.30*(2**(distance-1)-1)/3;
}

/** One optical state for the glass, ghosts, solid markers and text. Neither
 * selection nor a navigation commit is an input. Before commit the reader
 * can stop at PREVIEW_TRAVEL; the remainder cross-fades the two layers. */
export function overheadFocus(delta:number){
  const distance=Math.max(0,delta);
  const sharp=delta<0?1-blend((-delta-PREVIEW_TRAVEL)/(1-PREVIEW_TRAVEL)):
    1-blend(distance/(1-PREVIEW_TRAVEL));
  // The fourth background is still present at a stop. Fade it out over
  // the following interval so it cannot blink on a change of selection.
  const glass=delta<0?Math.max(0,1+delta*1.35):Math.max(0,1-distance*.14)*(1-blend(distance-4));
  const haze=delta>0?glass*(1-sharp):0;
  return {delta,spread:overheadSpread(distance),sharp,haze,glass};
}

export type OverheadFocus=ReturnType<typeof overheadFocus>;

/** Keep a background silhouette from looking like part of a foreground
 * symbol. The screen grid limits comparisons to nearby projected centres.
 * Clearances are in CSS pixels, independent of world scale and DPR. */
export class OverheadClearance {
  private readonly cells=new Map<string,{x:number;y:number;layer:number;sharp:number}[]>();
  constructor(private readonly radius:number){}
  clear(){this.cells.clear();}
  add(x:number,y:number,layer:number,sharp:number){
    if(sharp<=0)return;
    const marker={x,y,layer,sharp};
    const col=Math.floor(x/(3*this.radius)),row=Math.floor(y/(3*this.radius));
    for(let i=col-1;i<=col+1;i++)for(let j=row-1;j<=row+1;j++){
      const key=i+','+j;
      const cell=this.cells.get(key);
      if(cell)cell.push(marker);
      else this.cells.set(key,[marker]);
    }
  }
  transmission(x:number,y:number,layer:number){
    const cell=this.cells.get(Math.floor(x/(3*this.radius))+','+Math.floor(y/(3*this.radius)));
    let value=1;
    if(cell)for(const p of cell){
      if(p.layer>=layer)continue;
      const clearance=blend((Math.hypot(x-p.x,y-p.y)-this.radius)/(2*this.radius));
      value=Math.min(value,1-p.sharp*(1-clearance));
    }
    return value;
  }
}
