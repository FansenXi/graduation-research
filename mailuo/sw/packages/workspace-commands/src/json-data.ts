// Inspect each descriptor once. In strict mode, never evaluate an accessor
// to establish whether it would have produced valid data. The legacy API
// permits enumerable accessors and null-prototype dictionaries.
export function checkJsonData(value:unknown,path:string,seen:Set<object>,plain:boolean):void{
  if(value===null||typeof value==='string'||typeof value==='boolean')return;
  if(typeof value==='number'){
    if(!Number.isFinite(value)||Object.is(value,-0))throw Error(`${path} is not a preservable JSON number`);
    return;
  }
  if(typeof value!=='object')throw Error(`${path} is not a JSON value`);
  if(seen.has(value))throw Error(`${path} contains a cycle`);
  const array=Array.isArray(value);
  if(!array){
    const proto=Object.getPrototypeOf(value);
    if(proto!==Object.prototype&&(plain||proto!==null))throw Error(`${path} is not a ${plain?'plain ':''}JSON object`);
  }
  seen.add(value);
  let index=0;
  for(const key of Reflect.ownKeys(value)){
    if(typeof key!=='string')throw Error(`${path} contains symbol keys`);
    if(array&&key==='length')continue;
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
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
    checkJsonData(item,array?`${path}[${key}]`:`${path}.${key}`,seen,plain);
  }
  if(array&&index!==value.length)throw Error(`${path}[${index}] is missing`);
  seen.delete(value);
}
