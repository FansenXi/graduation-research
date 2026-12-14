import {createWireParts,type WireRanges} from './history-wire-parts.js';
// Divide the history text allowance between canonical fragments and the
// two offset tables that can coexist while preparing a new publication.
export const offsetBudget=256*1024;
const bytesPerPass=offsetBudget/2;
type Index={rows:WeakRef<readonly unknown[]>;ends:Uint32Array};
type WorkspaceIndex={value:WeakRef<object>;positions:Uint32Array};
type Layout={text:string;parts?:WeakRef<readonly string[]>;fallback?:WeakRef<WireRanges>;arrays:Map<string,Index>;workspace?:WorkspaceIndex};
// Include the table's map entry, weak reference and key, in addition to its
// backing buffer. Both the predecessor and successor are live for one pass.
const indexCost=(key:string,length:number)=>128+2*key.length+length*Uint32Array.BYTES_PER_ELEMENT;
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
        const cost=indexCost(key,value.length+1);
        if(cost<=bytesPerPass-reserved)reserved+=cost;
      }
    }
    const chunks:string[]=[];
    // Only the native host can hash a segmented publication directly.
    // Reopening a stored session must still compare the complete original.
    const output=stream&&expected===undefined&&base.serialized.length<=stream.limit&&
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
      const cost=indexCost(key,values.length+1);
      if(!workspace&&cost<=reserved)reserved-=cost;
      if(hasToJSON(values)||cost>available-(workspace?reserved:0)){append(JSON.stringify(values));return;}
      const previous=prior?.arrays.get(key);
      const old=previous?.rows.deref();
      const ends=new Uint32Array(values.length+1);
      available-=cost;
      arrays.set(key,{rows:new WeakRef(values),ends});
      append('[');
      ends[0]=length;
      for(let i=0;i<values.length;){
        if(i)append(',');
        // A shared run already includes its interior commas. Translate
        // its offsets and copy one span from the exact prior envelope.
        if(previous&&old&&i<old.length&&values[i]===old[i]&&Object.isFrozen(values[i])){
          const start=previous.ends[i],shift=length-start;
          do{
            i++;
            ends[i]=previous.ends[i]+shift;
          }while(i<values.length&&i<old.length&&values[i]===old[i]&&Object.isFrozen(values[i]));
          span(start,previous.ends[i]-1);
        }else{
          append(JSON.stringify(values[i]));
          ends[++i]=length+1;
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
    if(stream)stream.parts=parts;
    // A verified store can rebuild an index after reopening. Keep the
    // store-owned string only when this local encoding is byte-for-byte equal.
    if(expected===undefined||expected===text)
      last=new WeakMap([[owner,{text:expected??text,arrays,workspace:workspaceIndex,parts:parts&&new WeakRef(parts)}]]);
    return text;
  }
  function share(owner:object,next:object){
    const layout=last.get(owner);
    if(layout)last.set(next,layout);
  }
  return Object.assign(write,{keep,share});
}
