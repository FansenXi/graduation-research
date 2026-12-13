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
