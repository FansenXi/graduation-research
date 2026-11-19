export function sameValue(left:unknown,right:unknown,omitUndefined=false):boolean{
  if(left===right)return true;
  if(Array.isArray(left)||Array.isArray(right))
    return Array.isArray(left)&&Array.isArray(right)&&left.length===right.length&&left.every((v,i)=>sameValue(v,right[i],omitUndefined));
  if(!left||!right||typeof left!=='object'||typeof right!=='object')return false;
  const a=left as Record<string,unknown>,b=right as Record<string,unknown>;
  const aKeys=Object.keys(a).filter(key=>!omitUndefined||a[key]!==undefined);
  const bKeys=Object.keys(b).filter(key=>!omitUndefined||b[key]!==undefined);
  return aKeys.length===bKeys.length&&aKeys.every(key=>Object.hasOwn(b,key)&&sameValue(a[key],b[key],omitUndefined));
}
