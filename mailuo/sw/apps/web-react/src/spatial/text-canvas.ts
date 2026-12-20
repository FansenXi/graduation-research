// Detached canvases do not inherit the page language. Without it the browser
// may choose different fallback glyphs for the same canvas and DOM font.
export function textCanvas(){
  const canvas=document.createElement('canvas');
  canvas.lang=document.documentElement?.lang??'';
  return canvas;
}

let context:CanvasRenderingContext2D|null|undefined;
export function textMeasurement(){
  if(context===undefined){
    try{context=textCanvas().getContext('2d');}
    catch{return undefined;}
  }
  return context;
}
