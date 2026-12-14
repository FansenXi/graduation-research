import {BufferAttribute,BufferGeometry,DynamicDrawUsage} from 'three';

/** Upload the live prefix only. A hidden or skipped frame can leave a
 * pending range, so replace it with the next complete prefix. */
export function uploadVertices(attribute:BufferAttribute,count:number){
  attribute.clearUpdateRanges();
  if(!count)return;
  attribute.addUpdateRange(0,count*attribute.itemSize);
  attribute.needsUpdate=true;
}

/** One owner per line field. Keep attribute identities stable between
 * resizes so Three can update existing GPU buffers and free them on resize. */
export class LineBuffers {
  readonly geometry=new BufferGeometry();
  private capacity=0;
  private readonly attributes:BufferAttribute[]=[];
  positions=new Float32Array(0);
  colors=new Float32Array(0);
  distances=new Float32Array(0);

  constructor(private readonly channels:3|4,private readonly dashed=false){
    this.geometry.setDrawRange(0,0);
  }

  reserve(vertices:number){
    if(vertices<=this.capacity&&(this.capacity<=512||vertices*4>=this.capacity))return;
    // Dispose while the old attributes are still attached. Replacing
    // attributes first would leave the WebGL renderer owning the old ones.
    if(this.capacity)this.geometry.dispose();
    this.attributes.length=0;
    this.capacity=Math.max(64,2**Math.ceil(Math.log2(Math.max(vertices,1))));
    const make=(name:string,width:number)=>{
      const array=new Float32Array(this.capacity*width);
      const attribute=new BufferAttribute(array,width).setUsage(DynamicDrawUsage);
      this.geometry.setAttribute(name,attribute);
      this.attributes.push(attribute);
      return array;
    };
    this.positions=make('position',3);
    this.colors=make('color',this.channels);
    if(this.dashed)this.distances=make('lineDistance',1);
    this.geometry.boundingSphere=null;
    this.geometry.setDrawRange(0,0);
  }

  publish(vertices:number){
    this.geometry.setDrawRange(0,vertices);
    if(!vertices)return;
    for(const attribute of this.attributes)uploadVertices(attribute,vertices);
  }
}
