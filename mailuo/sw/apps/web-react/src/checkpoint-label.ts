export type CheckpointIdentity={id:string;name:string;revision:number;createdAt:string|null};

const instant=(value:string|null)=>value&&Number.isFinite(Date.parse(value))?Date.parse(value):null;

/** Format actual service metadata; a suffix is needed only when time and revision cannot distinguish peers. */
export function checkpointLabel(item:CheckpointIdentity,items:readonly CheckpointIdentity[]){
  const peers=items.filter(other=>other!==item&&other.id!==item.id&&other.name===item.name&&other.revision===item.revision);
  const time=instant(item.createdAt),sameTime=peers.filter(other=>instant(other.createdAt)===time);
  const precise=time!==null&&peers.some(other=>{const t=instant(other.createdAt);return t!==null&&Math.floor(t/1000)===Math.floor(time/1000);});
  let date='时间未知';
  if(time!==null){
    const value=new Date(time);
    date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(value);
    if(precise)date+=`.${String(value.getMilliseconds()).padStart(3,'0')}`;
  }
  let suffix='';
  if(sameTime.length){let size=Math.min(8,item.id.length);while(size<item.id.length&&sameTime.some(other=>other.id.slice(-size)===item.id.slice(-size)))size++;suffix=` · 尾号 ${item.id.slice(-size)}`;}
  return `${item.name} · 修订 ${item.revision} · ${date}${suffix}`;
}
