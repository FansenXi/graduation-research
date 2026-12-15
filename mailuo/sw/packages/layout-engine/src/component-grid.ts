import type {Position} from './index.js';

// Use the same box and component options for local placement and ELK.
// Component spacing is distinct from node spacing within a connected graph.
export const boxWidth=72,boxHeight=44,componentSpacing=20,componentAspect=Math.fround(1.6);

/** Without edges or constraints, each box is an equal-sized component.
 * ELK fills rows in solver order up to sqrt(total area) * aspect. Centre
 * the bounding box of the occupied rows, keeping the last row left-aligned.
 * Below a topic forest the first row starts at the supplied offset. */
export function placeIndependentComponents(nodes:readonly string[],positions:Map<string,Position>,firstRowY?:number){
  if(!nodes.length)return;
  const dx=boxWidth+componentSpacing,dy=boxHeight+componentSpacing;
  const width=Math.sqrt(nodes.length*boxWidth*boxHeight)*componentAspect;
  const columns=Math.max(1,Math.floor((width+componentSpacing)/dx));
  const rows=Math.ceil(nodes.length/columns);
  const left=-(columns-1)*dx/2,top=firstRowY??-(rows-1)*dy/2;
  for(const [i,id] of nodes.entries()){
    positions.set(id,{x:left+(i%columns)*dx,y:top+Math.floor(i/columns)*dy});
  }
}
