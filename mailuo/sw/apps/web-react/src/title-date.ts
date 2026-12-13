/** Match the complete recorded date, never a digit sequence inside a code,
 * one endpoint of a range, or just the year of a more precise date. */
export function titleContainsDate(title:string,date:string):boolean{
  const value=date.trim();
  if(!value)return false;
  for(let start=title.indexOf(value);start>=0;start=title.indexOf(value,start+value.length)){
    const before=title.slice(0,start),after=title.slice(start+value.length);
    if(before&&!/[\s\p{P}|]$/u.test(before))continue;
    if(after&&!/^[\s\p{P}|年月日]/u.test(after))continue;
    if(/[\dA-Za-z]\s*[-–—~～./_]\s*$/.test(before)||/^\s*[-–—~～./_]\s*[\dA-Za-z]/.test(after))continue;
    if(/[至到]\s*$/.test(before)||/^\s*(?:年代|[年月]\s*\d|[年月日]?\s*[至到]\s*\d)/.test(after))continue;
    return true;
  }
  return false;
}
