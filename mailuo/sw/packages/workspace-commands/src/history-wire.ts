import {createWireParts,type WireRanges} from './history-wire-parts.js';
// Divide the history text allowance between canonical fragments and the
// two offset tables that can coexist while preparing a new publication.
export const offsetBudget=256*1024;
const bytesPerPass=offsetBudget/2;
type Index={rows:WeakRef<readonly unknown[]>;ends:Uint32Array;stride:number};
type WorkspaceIndex={value:WeakRef<object>;positions:Uint32Array};
type Layout={text:string;parts?:WeakRef<readonly string[]>;fallback?:WeakRef<WireRanges>;arrays:Map<string,Index>;workspace?:WorkspaceIndex};
// Include the table's map entry, weak reference and key, in addition to its
// backing buffer. Both the predecessor and successor are live for one pass.
const indexCost=(key:string,length:number)=>128+2*key.length+length*Uint32Array.BYTES_PER_ELEMENT;
// Leave room for all three history arrays and the current workspace. An
// offset can describe more than one row: an edit then re-encodes at most
// that group instead of discarding the index for a whole stack.
const slotsPerArray=Math.floor(bytesPerPass/(4*Uint32Array.BYTES_PER_ELEMENT));
function rowLayout(key:string,n:number,previous?:Index){
  // Coarser boundaries always coincide with existing boundaries. Preserve
  // them on undo so alternating lengths never force a full rebuild.
  let stride=previous?.stride??1;
  while(n>slotsPerArray*stride)stride*=2;
  const size=Math.ceil(n/stride)+1;
  return {stride,size,cost:indexCost(key,size)};
}
const hasToJSON=(value:object)=>typeof (value as {toJSON?:unknown}).toJSON==='function';
type Envelope={version:number;state:object};

/**
 * Index only the last locally encoded compact envelope. Its text is the same
 * string already held by the host, and the index does not own the rows. The
 * arrays are frozen, dense, private JSON. Only identical rows at the same
 * position in the exact predecessor can share bytes. Imports never seed it.
 */
export function createCompactWriter(retain?:(parts:readonly string[],budget:number)=>WireRanges|undefined){
  let last=new WeakMap<object,Layout>();
  function keep(owner:object,budget:number){
    const layout=last.get(owner),parts=layout?.parts?.deref();
    if(!layout||!parts||!retain)return;
    const ranges=retain(parts,budget);
    if(ranges)layout.fallback=new WeakRef(ranges);
    return ranges;
  }
  function write(envelope:Envelope,owner:object,base:{state:object;serialized:string},expected?:string,stream?:{limit:number;parts?:readonly string[]}):string{
    if(stream)stream.parts=undefined;
    if(envelope.version!==3||!Object.isFrozen(envelope.state))return JSON.stringify(envelope);
    const hint=last.get(base.state);
    const prior=hint?.text===base.serialized?hint:undefined;
    const arrays=new Map<string,Index>();
    let available=bytesPerPass;
    let workspaceIndex:WorkspaceIndex|undefined;
    // Keep the original stack and receipt tables' priority when allocating
    // the additional workspace indexes, including when a history is too
    // large to index every array.
    let reserved=0;
    for(const [key,value] of Object.entries(envelope.state)){
      if((key==='past'||key==='future'||key==='receipts')&&Array.isArray(value)&&Object.isFrozen(value)){
        const {cost}=rowLayout(key,value.length,prior?.arrays.get(key));
        if(cost<=bytesPerPass-reserved)reserved+=cost;
      }
    }
    const chunks:string[]=[];
    // A cold verification can build the same block boundaries while
    // re-encoding. Installation still requires full equality below.
    const output=stream&&base.serialized.length<=stream.limit&&
      !Object.hasOwn(Object.prototype,'toJSON')&&!Object.hasOwn(Array.prototype,'toJSON')
      ?createWireParts(base.serialized,prior?.parts?.deref()??prior?.fallback?.deref()):undefined;
    let length=0;
    const append=(text:string)=>{
      if(output)output.append(text);else chunks.push(text);
      length+=text.length;
    };
    function span(start:number,end:number){
      if(output){output.span(start,end);length+=end-start;}
      else append(base.serialized.slice(start,end));
    }
    function rows(key:string,values:readonly unknown[],workspace=false){
      const previous=prior?.arrays.get(key);
      const {cost,stride,size}=rowLayout(key,values.length,previous);
      if(!workspace&&cost<=reserved)reserved-=cost;
      if(hasToJSON(values)||cost>available-(workspace?reserved:0)){append(JSON.stringify(values));return;}
      const old=previous?.rows.deref();
      const ends=new Uint32Array(size);
      available-=cost;
      arrays.set(key,{rows:new WeakRef(values),ends,stride});
      append('[');
      ends[0]=length;
      let slot=0;
      const sameGroup=(i:number)=>{
        if(!previous||!old)return false;
        const end=Math.min(i+stride,values.length);
        // A shorter tail may end inside a group of the old array. There
        // is no offset at that point, even when every remaining row matches.
        if(end>old.length||end!==old.length&&end%previous.stride)return false;
        for(;i<end;i++)if(values[i]!==old[i]||!Object.isFrozen(values[i]))return false;
        return true;
      };
      for(let i=0;i<values.length;){
        if(i)append(',');
        // A shared run already includes its interior commas. Translate
        // its offsets and copy one span from the exact prior envelope.
        if(previous&&sameGroup(i)){
          const start=previous.ends[i/previous.stride],shift=length-start;
          do{
            i=Math.min(i+stride,values.length);
            ends[++slot]=previous.ends[Math.ceil(i/previous.stride)]+shift;
          }while(i<values.length&&sameGroup(i));
          span(start,ends[slot]-shift-1);
        }else{
          const end=Math.min(i+stride,values.length);
          append(JSON.stringify(values[i++]));
          while(i<end){append(',');append(JSON.stringify(values[i++]));}
          ends[++slot]=length+1;
        }
      }
      append(']');
    }
    function workspaceFields(value:object){
      // Inherited toJSON hooks can change the encoding of any nested value
      // without changing its identity. Do not retain or reuse workspace spans
      // while either JSON container prototype defines one.
      if(Object.hasOwn(Object.prototype,'toJSON')||Object.hasOwn(Array.prototype,'toJSON')||hasToJSON(value)){
        append(JSON.stringify(value));return;
      }
      const entries=Object.entries(value).filter(([,item])=>item!==undefined);
      const cost=indexCost('workspace',entries.length*2);
      if(cost>available-reserved){append(JSON.stringify(value));return;}
      available-=cost;
      const positions=new Uint32Array(entries.length*2);
      workspaceIndex={value:new WeakRef(value),positions};
      const old=prior?.workspace?.value.deref();
      const oldValues=old&&Object.values(old).filter(item=>item!==undefined);
      const oldPositions=prior?.workspace?.positions;
      append('{');
      for(let i=0;i<entries.length;i++){
        const [key,item]=entries[i];
        if(i)append(',');
        append(JSON.stringify(key)+':');
        positions[2*i]=length;
        if(Array.isArray(item)&&Object.isFrozen(item))rows('workspace:'+i,item,true);
        else if(oldValues&&oldPositions&&2*i+1<oldPositions.length&&oldValues[i]===item&&Object.isFrozen(item))
          span(oldPositions[2*i]!,oldPositions[2*i+1]!);
        else append(JSON.stringify(item));
        positions[2*i+1]=length;
      }
      append('}');
    }
    function fields(object:object,top:boolean){
      append('{');
      let first=true;
      for(const [key,value] of Object.entries(object)){
        if(value===undefined)continue;
        if(!first)append(',');
        first=false;
        append(JSON.stringify(key)+':');
        if(top&&key==='state')fields(value,false);
        else if(!top&&key==='workspace'&&value&&typeof value==='object'&&!Array.isArray(value)&&Object.isFrozen(value))
          workspaceFields(value);
        else if(!top&&(key==='past'||key==='future'||key==='receipts')&&Array.isArray(value)&&Object.isFrozen(value))
          rows(key,value);
        else append(JSON.stringify(value));
      }
      append('}');
    }
    fields(envelope,true);
    const {text,parts}=output&&stream?output.finish(stream.limit):{text:chunks.join(''),parts:undefined};
    // A verified store can rebuild an index after reopening. Keep the
    // store-owned string only when this local encoding is byte-for-byte equal.
    if(expected===undefined||expected===text){
      if(stream)stream.parts=parts;
      last=new WeakMap([[owner,{text:expected??text,arrays,workspace:workspaceIndex,parts:parts&&new WeakRef(parts)}]]);
    }
    return text;
  }
  function share(owner:object,next:object){
    const layout=last.get(owner);
    if(layout)last.set(next,layout);
  }
  return Object.assign(write,{keep,share});
}
