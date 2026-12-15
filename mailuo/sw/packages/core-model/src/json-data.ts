// Sessions share frozen rows between revisions. Only an entire immutable
// subtree can retain its strict descriptor proof. Never retain its payload,
// cache an extensible container or trust a shallow freeze.
const immutableData=new WeakSet<object>();

// Inspect each descriptor once. In strict mode, never evaluate an accessor
// to establish whether it would have produced valid data. The legacy API
// permits enumerable accessors and null-prototype dictionaries.
export function checkJsonData(value:unknown,path:string,seen:Set<object>,plain:boolean):boolean{
  if(value===null||typeof value==='string'||typeof value==='boolean')return true;
  if(typeof value==='number'){
    if(!Number.isFinite(value)||Object.is(value,-0))throw Error(`${path} is not a preservable JSON number`);
    return true;
  }
  if(typeof value!=='object')throw Error(`${path} is not a JSON value`);
  if(plain&&immutableData.has(value))return true;
  if(seen.has(value))throw Error(`${path} contains a cycle`);
  const array=Array.isArray(value);
  if(!array){
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&(plain||proto!==null))throw Error(`${path} is not a ${plain?'plain ':''}JSON object`);
  }
  // An array subclass can supply inherited serialization or iterator
  // behavior even if every own index is a fixed data property.
  let immutable=plain&&!Object.isExtensible(value)&&(!array||Object.getPrototypeOf(value)===Array.prototype);
  seen.add(value);
  let index=0;
  for(const key of Reflect.ownKeys(value)){
    if(typeof key!=='string')throw Error(`${path} contains symbol keys`);
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    // Length is non-enumerable, but an extensible length on a sealed
    // array can introduce holes after validation.
    if(immutable&&(descriptor?.configurable||descriptor?.writable))immutable=false;
    if(array&&key==='length')continue;
    if(plain&&(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value')))throw Error(`${path}.${key} is not a JSON data property`);
    if(!descriptor?.enumerable)throw Error(`${path} contains non-enumerable properties`);
    if(array){
      if(key!==String(index)){
        if(index<value.length)throw Error(`${path}[${index}] is missing`);
        throw Error(`${path} has unsupported array properties`);
      }
      index++;
    }
    const item=Object.hasOwn(descriptor,'value')?descriptor.value:Reflect.get(value,key);
    if(!checkJsonData(item,array?`${path}[${key}]`:`${path}.${key}`,seen,plain))immutable=false;
  }
  if(array&&index!==value.length)throw Error(`${path}[${index}] is missing`);
  seen.delete(value);
  if(immutable)immutableData.add(value);
  return immutable;
}

/** Require fixed, enumerable, own data on every branch, before using its JSON identity. */
export function assertFrozenJsonData(value:unknown):void{
  if('toJSON' in Array.prototype||'toJSON' in Object.prototype||!checkJsonData(value,'workspace',new Set(),true))
    throw Error('workspace must be immutable plain JSON data');
}

/** An existing descriptor proof, never a new traversal or a shallow freeze. */
export function hasFrozenJsonProof(value:unknown):boolean{
  return value!==null&&typeof value==='object'&&immutableData.has(value);
}
