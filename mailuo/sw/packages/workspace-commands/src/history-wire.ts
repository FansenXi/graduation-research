// Divide the history text allowance between canonical fragments and the
// two offset tables that can coexist while preparing a new publication.
export const offsetBudget=64*1024;
const offsetsPerPass=offsetBudget/(2*Uint32Array.BYTES_PER_ELEMENT);
type Index={rows:WeakRef<readonly unknown[]>;ends:Uint32Array};
type Layout={text:string;arrays:Map<string,Index>};
type Envelope={version:number;state:object};

/**
 * Index only the last locally encoded compact envelope. Its text is the same
 * string already held by the host, and the index does not own the rows. The
 * arrays are frozen, dense, private JSON. Only identical rows at the same
 * position in the exact predecessor can share bytes. Imports never seed it.
 */
export function createCompactWriter(){
  let last=new WeakMap<object,Layout>();
  return function write(envelope:Envelope,owner:object,base:{state:object;serialized:string}):string{
    if(envelope.version!==3||!Object.isFrozen(envelope.state))return JSON.stringify(envelope);
    const hint=last.get(base.state);
    const prior=hint?.text===base.serialized?hint:undefined;
    const arrays=new Map<string,Index>();
    let available=offsetsPerPass;
    const chunks:string[]=[];
    let length=0;
    const append=(text:string)=>{chunks.push(text);length+=text.length;};
    function rows(key:string,values:readonly unknown[]){
      if(values.length+1>available){append(JSON.stringify(values));return;}
      const previous=prior?.arrays.get(key);
      const old=previous?.rows.deref();
      const ends=new Uint32Array(values.length+1);
      available-=ends.length;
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
          append(base.serialized.slice(start,previous.ends[i]-1));
        }else{
          append(JSON.stringify(values[i]));
          ends[++i]=length+1;
        }
      }
      append(']');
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
        else if(!top&&(key==='past'||key==='future'||key==='receipts')&&Array.isArray(value)&&Object.isFrozen(value))
          rows(key,value);
        else append(JSON.stringify(value));
      }
      append('}');
    }
    fields(envelope,true);
    const text=chunks.join('');
    last=new WeakMap([[owner,{text,arrays}]]);
    return text;
  };
}
