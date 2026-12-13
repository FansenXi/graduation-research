// Values have already crossed the exact JSON boundary. A delta is one of
// ['same'], ['set', value], ['object', edits, removed, order?], or
// ['array', edits, start?, insertedValuesOrDeleteCount?]. Each edit is a
// [keyOrIndex, childDelta] pair. Array edits precede the single splice.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (a,b) => a.length === b.length && a.every((key,i) => key === b[i]);

function diffObject(base,value) {
  const before=Object.keys(base), after=Object.keys(value);
  let edits;
  for(const key of after){
    const child=Object.hasOwn(base,key) ? difference(base[key],value[key]) : ['set',value[key]];
    if(child) (edits??=[]).push([key,child]);
  }
  if(sameKeys(before,after)) return edits && ['object',edits,[]];
  const removed=before.filter(key=>!Object.hasOwn(value,key));
  const natural=before.filter(key=>Object.hasOwn(value,key));
  for(const key of after) if(!Object.hasOwn(base,key)) natural.push(key);
  const delta=['object',edits??[],removed];
  // Object keys are part of the exact serialized history. A field edit or
  // append in normal enumeration order does not need a list of all names.
  if(!sameKeys(natural,after)) delta.push(after);
  return delta;
}

function diffArray(base,value) {
  const sizeChange=value.length-base.length;
  let end=Math.min(base.length,value.length);
  if(sizeChange){
    // Match the tail after shifting by the size change, so an insertion in
    // the middle of a collection shares all its unaffected following rows.
    const left=Math.max(0,-sizeChange), right=Math.max(0,sizeChange);
    while(end && !difference(base[end-1+left],value[end-1+right])) end--;
  }
  let edits;
  for(let i=0;i<end;i++){
    const child=difference(base[i],value[i]);
    if(child) (edits??=[]).push([i,child]);
  }
  if(!sizeChange) return edits && ['array',edits];
  return ['array',edits??[],end,sizeChange<0 ? -sizeChange : value.slice(end,end+sizeChange)];
}

function difference(base,value) {
  if(base===value) return;
  if(Array.isArray(base) && Array.isArray(value)) return diffArray(base,value);
  if(object(base) && object(value)) return diffObject(base,value);
  return ['set',value];
}

export function diffJson(base,value) {
  return difference(base,value)??['same'];
}

function check(valid) {
  if(!valid) throw Error('invalid history JSON delta');
}

// Validate the delta only, never walk the (potentially much larger) base.
// Reject holes, accessors and non-JSON values before reading instructions.
function validateData(value,ancestors) {
  if(value===null || typeof value==='string' || typeof value==='boolean') return;
  if(typeof value==='number') return check(Number.isFinite(value) && !Object.is(value,-0));
  check(typeof value==='object' && !ancestors.has(value));
  const array=Array.isArray(value);
  const prototype=Object.getPrototypeOf(value);
  check(array ? prototype===Array.prototype : prototype===Object.prototype || prototype===null);
  ancestors.add(value);
  const keys=Reflect.ownKeys(value);
  if(array) check(keys.length===value.length+1);
  for(let i=0;i<keys.length;i++){
    const key=keys[i];
    if(array && key==='length') continue;
    check(typeof key==='string' && (!array || key===String(i)));
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    check(descriptor.enumerable && Object.hasOwn(descriptor,'value'));
    validateData(descriptor.value,ancestors);
  }
  ancestors.delete(value);
}

function put(target,key,value) {
  // Assignment would invoke the inherited __proto__ setter on a new key.
  Object.defineProperty(target,key,{value,enumerable:true,writable:true,configurable:true});
}

function applyObject(base,delta) {
  const [,edits,removed,order]=delta;
  check(object(base) && (delta.length===3 || delta.length===4));
  check(Array.isArray(edits) && Array.isArray(removed) && (edits.length || removed.length || Array.isArray(order)));
  const seen=new Set(), result={...base};
  for(const key of removed){
    check(typeof key==='string' && Object.hasOwn(base,key) && !seen.has(key));
    seen.add(key);
    delete result[key];
  }
  for(const pair of edits){
    check(Array.isArray(pair) && pair.length===2);
    const [key,child]=pair;
    check(typeof key==='string' && !seen.has(key));
    seen.add(key);
    const exists=Object.hasOwn(base,key);
    check(exists || Array.isArray(child) && child[0]==='set');
    put(result,key,apply(exists ? base[key] : undefined,child));
  }
  if(order===undefined) return result;
  check(Array.isArray(order) && order.length===Object.keys(result).length);
  const ordered={};
  for(const key of order){
    check(typeof key==='string' && Object.hasOwn(result,key) && !Object.hasOwn(ordered,key));
    put(ordered,key,result[key]);
  }
  // JavaScript enumerates integer keys in numeric order regardless of insertion.
  check(sameKeys(Object.keys(ordered),order));
  return ordered;
}

function applyArray(base,delta) {
  const [,edits,start=base?.length,change]=delta;
  check(Array.isArray(base) && Array.isArray(edits) && (delta.length===2 || delta.length===4));
  check(Number.isSafeInteger(start) && start>=0 && start<=base.length && edits.length<=start);
  const inserting=Array.isArray(change);
  if(delta.length===2) check(edits.length);
  else if(inserting) check(change.length && change.length+base.length<=0xffffffff);
  else check(Number.isSafeInteger(change) && change>0 && change<=base.length-start);
  // Lengths are bounded by actual input data, never by an untrusted index.
  const result=base.slice(0,start);
  let previous=-1;
  for(const pair of edits){
    check(Array.isArray(pair) && pair.length===2);
    const [index,child]=pair;
    check(Number.isSafeInteger(index) && index>previous && index<start);
    previous=index;
    result[index]=apply(base[index],child);
  }
  if(inserting) for(const item of change) result.push(item);
  for(let i=start+(inserting ? 0 : change??0);i<base.length;i++) result.push(base[i]);
  return result;
}

function apply(base,delta) {
  check(Array.isArray(delta));
  switch(delta[0]){
    case 'set': check(delta.length===2); return delta[1];
    case 'object': return applyObject(base,delta);
    case 'array': return applyArray(base,delta);
    default: throw Error('invalid history JSON delta');
  }
}

export function applyJsonDelta(base,delta) {
  validateData(delta,new Set());
  if(Array.isArray(delta) && delta.length===1 && delta[0]==='same') return base;
  return apply(base,delta);
}
