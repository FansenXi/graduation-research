let clock:Intl.DateTimeFormat|undefined,day:Intl.DateTimeFormat|undefined;
export const when=(value?:string|null,precise=false)=>{
  if(!value||!Number.isFinite(Date.parse(value)))return '时间未知';
  const date=new Date(value),formatted=(clock??=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})).format(date);
  return precise?`${formatted}.${String(date.getMilliseconds()).padStart(3,'0')}`:formatted;
};
export const instant=(value?:string|null)=>{
  const time=value?Date.parse(value):NaN;
  return Number.isFinite(time)?time:null;
};
/** Relative time keeps the project row calm; exact time remains in the title/technical details. */
export const relativeWhen=(value?:string|null)=>{
  const time=instant(value);
  if(time===null)return '时间未知';
  const delta=Date.now()-time;
  if(delta<60_000)return '刚刚';
  if(delta<3_600_000)return `${Math.floor(delta/60_000)} 分钟前`;
  if(delta<86_400_000)return `${Math.floor(delta/3_600_000)} 小时前`;
  if(delta<7*86_400_000)return `${Math.floor(delta/86_400_000)} 天前`;
  return (day??=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'})).format(new Date(time));
};
export const sameSecond=(a?:string|null,b?:string|null)=>{const x=instant(a),y=instant(b);return x!==null&&y!==null&&Math.floor(x/1000)===Math.floor(y/1000);};
// Only used when real times are identical or unknown; the short suffix stays
// tied to the service identity rather than to a changing sort position.
export function identitySuffix(id:string,others:readonly string[]){
  let size=Math.min(8,id.length);
  while(size<id.length&&others.some(other=>other.slice(-size)===id.slice(-size)))size++;
  return id.slice(-size);
}
