import {useEffect,useMemo} from 'react';
import {BufferAttribute,BufferGeometry,DoubleSide,LineBasicMaterial,MeshBasicMaterial} from 'three';
import type {ReadingPlane} from '../pyramid.js';
import type {Vec3} from '../../../../../packages/spatial-engine/src/index.js';
import {visualTokens} from '../visual-tokens.js';

const mix=(a:Vec3,b:Vec3,k:number):Vec3=>[
  a[0]+(b[0]-a[0])*k,a[1]+(b[1]-a[1])*k,a[2]+(b[2]-a[2])*k,
];

function geometry(){
  const positions:number[]=[],colors:number[]=[];
  return {
    vertex(point:Vec3,opacity:number){
      positions.push(...point);
      colors.push(1,1,1,opacity);
    },
    buffers:()=>new BufferGeometry()
      .setAttribute('position',new BufferAttribute(new Float32Array(positions),3))
      .setAttribute('color',new BufferAttribute(new Float32Array(colors),4)),
  };
}

function planeBuffers(planes:readonly ReadingPlane[],current?:string){
  const floor=geometry(),lines=geometry();
  const stop=Math.max(0,planes.findIndex(p=>p.id===current));
  for(const [index,plane] of planes.entries()){
    const [a,b,c,d]=plane.corners;
    const point=(u:number,v:number)=>mix(mix(a,b,u),mix(d,c,u),v);
    const active=index===stop;
    // Let far surfaces dissolve into the scene. The front edge and fine
    // perspective lines give the current plane most of the visual weight.
    const strength=active?1:index<stop?.38:.57;
    const xs=[0,.16,.84,1],ys=[0,.48,1];
    const corner=(i:number,j:number)=>{
      const fade=i===0||i===xs.length-1?0:[.035,.43,.32][j];
      floor.vertex(point(xs[i],ys[j]),strength*fade);
    };
    for(let i=1;i<xs.length;i++)for(let j=1;j<ys.length;j++){
      corner(i-1,j-1);corner(i,j-1);corner(i,j);
      corner(i-1,j-1);corner(i,j);corner(i-1,j);
    }
    const cols=8+2*Math.round(5*index/Math.max(1,planes.length-1));
    const rows=Math.max(2,Math.round(cols/3));
    for(let j=1;j<cols;j++){
      lines.vertex(point(j/cols,0),0);
      lines.vertex(point(j/cols,1),strength*.10);
    }
    for(let j=1;j<=rows;j++){
      const opacity=strength*(j===rows?.42:.08);
      for(let i=1;i<xs.length;i++){
        lines.vertex(point(xs[i-1],j/rows),i===1?0:opacity);
        lines.vertex(point(xs[i],j/rows),i===xs.length-1?0:opacity);
      }
    }
    const previous=planes[index-1];
    if(previous)for(const side of [2,3]){
      const from=previous.corners[side],to=plane.corners[side];
      for(let k=0;k<20;k++){
        lines.vertex(mix(from,to,k/20),.16);
        lines.vertex(mix(from,to,(k+.36)/20),.16);
      }
    }
  }
  return {surfaces:floor.buffers(),lines:lines.buffers()};
}

/** Non-interactive scenery. Separate from graph branches and picking. */
export function ReadingPlanes({planes,current}:{planes?:readonly ReadingPlane[];current?:string}){
  // A scene owns the two materials, a reading projection owns its buffers.
  // Dropping geometry on exit must not force synchronous shader compilation
  // the next time the reader enters the same mode.
  const materials=useMemo(()=>{
    const tone=visualTokens.color.terrace;
    return {
      floor:new MeshBasicMaterial({color:tone.floor,vertexColors:true,transparent:true,side:DoubleSide,depthWrite:false,toneMapped:false}),
      lines:new LineBasicMaterial({color:tone.line,vertexColors:true,transparent:true,depthWrite:false,toneMapped:false}),
    };
  },[]);
  useEffect(()=>()=>{materials.floor.dispose();materials.lines.dispose();},[materials]);
  const buffers=useMemo(()=>planes&&planeBuffers(planes,current),[planes,current]);
  // Keep attributes attached until Three has released their GL buffers.
  // Declarative attribute children are detached before R3F disposes the parent.
  useEffect(()=>()=>{buffers?.surfaces.dispose();buffers?.lines.dispose();},[buffers]);
  if(!buffers)return null;
  return <>
    <mesh material={materials.floor} geometry={buffers.surfaces} renderOrder={-4} frustumCulled={false}/>
    <lineSegments material={materials.lines} geometry={buffers.lines} renderOrder={-3} frustumCulled={false}/>
  </>;
}
