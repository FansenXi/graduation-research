export interface LabelRect {x:number;y:number;width:number;height:number;}

export const labelOverlaps=(a:LabelRect,b:LabelRect,padding:number):boolean=>
  a.x<b.x+b.width+padding&&a.x+a.width+padding>b.x&&a.y<b.y+b.height+padding&&a.y+a.height+padding>b.y;

/** Indexes accepted labels in screen-space cells. Exact overlap remains the final test. */
export class LabelCollisionIndex {
  private readonly cells=new Map<string,LabelRect[]>();
  constructor(private readonly padding:number,private readonly cellSize=128){}
  private bounds(rect:LabelRect){
    const p=this.padding,s=this.cellSize;
    return {left:Math.floor((rect.x-p)/s),right:Math.floor((rect.x+rect.width+p)/s),
      top:Math.floor((rect.y-p)/s),bottom:Math.floor((rect.y+rect.height+p)/s)};
  }
  collides(rect:LabelRect,ignore?:LabelRect):boolean{
    const b=this.bounds(rect);
    for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
      const cell=this.cells.get(`${x},${y}`);
      if(cell?.some(other=>other!==ignore&&labelOverlaps(rect,other,this.padding)))return true;
    }
    return false;
  }
  /** Return each obstacle in the queried screen-space cells once. */
  nearby(rect:LabelRect):LabelRect[]{
    const b=this.bounds(rect),found=new Set<LabelRect>();
    for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
      for(const other of this.cells.get(`${x},${y}`)??[])found.add(other);
    }
    return [...found];
  }
  add(rect:LabelRect):void{
    const b=this.bounds(rect);
    for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
      const key=`${x},${y}`,cell=this.cells.get(key);
      if(cell)cell.push(rect);else this.cells.set(key,[rect]);
    }
  }
  remove(rect:LabelRect):void{
    const b=this.bounds(rect);
    for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
      const key=`${x},${y}`,cell=this.cells.get(key);
      if(!cell)continue;
      const index=cell.indexOf(rect);
      if(index>=0)cell.splice(index,1);
      if(!cell.length)this.cells.delete(key);
    }
  }
}
