type Point={x:number;y:number};

export function relationWeight(detailWeight:number,fromLevel:number,toLevel:number,selected:boolean){
  if(selected||Math.min(fromLevel,toLevel)>=2)return 1;
  const background=1-Math.max(0,Math.min(1,detailWeight));
  if(Math.max(fromLevel,toLevel)<2)return background*background*background;
  return .42+.58*background;
}

export function segmentDistanceSquared(point:Point,from:Point,to:Point){
  const dx=to.x-from.x,dy=to.y-from.y;
  const length=dx*dx+dy*dy;
  const fraction=length===0?0:Math.max(0,Math.min(1,((point.x-from.x)*dx+(point.y-from.y)*dy)/length));
  return (from.x+fraction*dx-point.x)**2+(from.y+fraction*dy-point.y)**2;
}
