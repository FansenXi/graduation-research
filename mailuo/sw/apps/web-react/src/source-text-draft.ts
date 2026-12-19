// Textareas expose CR and CRLF as LF. Map their offsets back to the original
// string so editing one portion does not rewrite line endings elsewhere.
const displayed=(value:string)=>value.replace(/\r\n?/g,'\n');
function rawOffset(value:string,offset:number){
  let raw=0,shown=0;
  while(raw<value.length&&shown<offset){if(value[raw]==='\r'&&value[raw+1]==='\n')raw++;raw++;shown++;}
  return raw;
}
export function reconcileSourceText(original:string,next:string){
  const before=displayed(original);let start=0,end=0;
  while(start<before.length&&start<next.length&&before[start]===next[start])start++;
  while(end<before.length-start&&end<next.length-start&&before[before.length-end-1]===next[next.length-end-1])end++;
  return original.slice(0,rawOffset(original,start))+next.slice(start,next.length-end)+original.slice(rawOffset(original,before.length-end));
}
export function insertSourceText(original:string,start:number,end:number,insert:string){
  return original.slice(0,rawOffset(original,start))+insert+original.slice(rawOffset(original,end));
}
export function sourceTextDisplayLength(value:string){return displayed(value).length;}
