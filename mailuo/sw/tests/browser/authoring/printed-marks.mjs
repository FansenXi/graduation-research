// Executed in the page against a real download and in node against
// independent pixel fixtures. Keep all dependencies inside the function.
export async function printedMarks({data,keys,raster}){
  if(!raster){
    const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();
    const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d');ctx.drawImage(image,0,0);
    raster=ctx.getImageData(0,0,canvas.width,canvas.height);
  }
  const {width,height,data:pixels}=raster;
  // A translucent badge can straddle a light line and a dark panel.
  // In pixel = alpha * ink + (1-alpha) * backdrop, the residual has
  // unknown brightness but the canvas and edges are close to neutral.
  // Check physical bounds and chroma before growing each component.
  const palette=[...new Map(keys.map(({color,opacity})=>[color+'/'+opacity,
    {color,ink:color.match(/\d+/g).map(Number).map(c=>c*opacity),alpha:opacity}])).values()];
  const samples=new Map();
  function value(i){
    const [r,g,b]=[pixels[4*i],pixels[4*i+1],pixels[4*i+2]];
    const rgb=r*65536+g*256+b;
    if(!samples.has(rgb)){
      let match,best=Infinity;
      for(const {color,ink:[x,y,z],alpha} of palette){
        const low=Math.min(r-x,g-y,b-z),high=Math.max(r-x,g-y,b-z);
        const spread=high-low;
        if(low< -2||high>255*(1-alpha)+2||spread>32*(1-alpha)+2||spread>=best)continue;
        best=spread;match=color;
      }
      samples.set(rgb,match);
    }
    return samples.get(rgb);
  }
  const seen=new Uint8Array(width*height),found=[];
  for(let i=0;i<seen.length;i++){
    if(seen[i])continue;
    const rgb=value(i);
    if(!rgb)continue;
    const stack=[i];seen[i]=1;
    let count=0,left=width,right=0,top=height,bottom=0;
    while(stack.length){
      const p=stack.pop(),x=p%width,y=Math.floor(p/width);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);count++;
      for(const n of [p-1,p+1,p-width,p+width])if(n>=0&&n<seen.length&&!seen[n]&&value(n)===rgb){
        seen[n]=1;stack.push(n);
      }
    }
    if(count<45)continue;
    let dark=0;
    for(let y=top+2;y<=bottom-2;y++)for(let x=left+2;x<=right-2;x++)
      if(pixels[(y*width+x)*4+1]<100)dark++;
    if(dark>=3)found.push(rgb);
  }
  return found;
}
