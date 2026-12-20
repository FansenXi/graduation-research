// Compare the rendered ink with the surrounding canvas, including all
// inherited opacity. CSS color alone misses fading inherited from a wrapper.
export async function contrast(page,element){
  return inkContrast(page,await element.screenshot());
}

export async function inkContrast(page,image){
  return page.evaluate(async data=>{
    const img=new Image();
    img.src='data:image/png;base64,'+data;await img.decode();
    const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
    const ctx=c.getContext('2d');ctx.drawImage(img,0,0);
    const rgba=ctx.getImageData(0,0,c.width,c.height).data;
    function linear(x){const v=x/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}
    const values=[];
    for(let i=0;i<rgba.length;i+=4){
      values.push(.2126*linear(rgba[i])+.7152*linear(rgba[i+1])+.0722*linear(rgba[i+2]));
    }
    values.sort((a,b)=>a-b);
    // Require multiple ink pixels rather than a single bright outlier.
    return (values[values.length-5]+.05)/(values[Math.floor(values.length/2)]+.05);
  },image.toString('base64'));
}
