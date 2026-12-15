import type {AuthoredCanvasNodeStyle} from '../../authored-node-styles.js';

// Focused markers and their out-of-focus images use the same shape and sRGB palette.
export const shapeCode=(shape:AuthoredCanvasNodeStyle['shape'])=>
  shape==='square'?1:shape==='diamond'?2:shape==='triangle'?3:0;
export const color=(hex:string):[number,number,number]=>{
  const n=Number.parseInt(hex.slice(1),16);return [(n>>16&255)/255,(n>>8&255)/255,(n&255)/255];
};

export const markerDistance=`
  float markerDistance(vec2 vPoint,float vShape){
    float d=length(vPoint)-.86;
    if(vShape>.5&&vShape<1.5)d=max(abs(vPoint.x),abs(vPoint.y))-.78;
    else if(vShape>1.5&&vShape<2.5)d=(abs(vPoint.x)+abs(vPoint.y)-.95)*.707;
    else if(vShape>2.5)d=max(-vPoint.y-.75,abs(vPoint.x)*.9+vPoint.y*.5-.43);
    return d;
  }
`;
