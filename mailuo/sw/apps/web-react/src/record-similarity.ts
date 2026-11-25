/** Similar names are a comparison hint, never evidence of shared identity. */
export function similarRecordNames(left:string,right:string):boolean{
  const normalize=(value:string)=>Array.from(value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu,''));
  let a=normalize(left),b=normalize(right);
  if(!a.length||!b.length)return false;
  if(a.length>b.length)[a,b]=[b,a];
  if(a.length===b.length&&a.every((value,index)=>value===b[index]))return true;
  // A single shared character is too weak to distinguish a name from an unrelated one.
  if(a.length<2)return false;
  let index=0;
  for(const value of b)if(value===a[index])index++;
  return index===a.length;
}
