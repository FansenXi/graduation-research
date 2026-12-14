export function sameValue(left:unknown,right:unknown,omitUndefined=false):boolean{
  if(left===right)return true;
  if(Array.isArray(left)||Array.isArray(right)){
    if(!Array.isArray(left)||!Array.isArray(right)||left.length!==right.length)return false;
    const length=left.length;
    // Most slots in two consecutive private stacks are the same object.
    // Read each element once and only recurse for a changed reference.
    for(let i=0;i<length;i++)if(i in left){
      const a=left[i],b=right[i];
      if(a!==b&&!sameValue(a,b,omitUndefined))return false;
    }
    return true;
  }
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
  // Checked JSON contains no undefined. Do not allocate another pair of
  // key arrays for every row when comparing two service snapshots.
  let aKeys=Object.keys(a),bKeys=Object.keys(b);
  if(omitUndefined){
    aKeys=aKeys.filter(key=>a[key]!==undefined);
    bKeys=bKeys.filter(key=>b[key]!==undefined);
  }
  if(aKeys.length!==bKeys.length)return false;
  for(const key of aKeys)if(!Object.hasOwn(b,key)||!sameValue(a[key],b[key],omitUndefined))return false;
  return true;
}

// Compare complete JSON data including the order of object keys. In grouped
// edits and direct requests the serialized bytes are part of the identity.
export function sameOrderedJson(left:unknown,right:unknown):boolean{
  if(left===right)return true;
  if(Array.isArray(left)||Array.isArray(right)){
    if(!Array.isArray(left)||!Array.isArray(right)||left.length!==right.length)return false;
    for(let i=0;i<left.length;i++)if(!sameOrderedJson(left[i],right[i]))return false;
    return true;
  }
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
  const keys=Object.keys(a),other=Object.keys(b);
  if(keys.length!==other.length)return false;
  for(let i=0;i<keys.length;i++){
    const key=keys[i];
    if(key!==other[i]||!sameOrderedJson(a[key],b[key]))return false;
  }
  return true;
}
