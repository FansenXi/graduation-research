import {identitySuffix,instant,sameSecond,when} from './project-time';

export type CheckpointIdentity={id:string;name:string;revision:number;createdAt:string|null};

/** Format actual service metadata; a suffix is needed only when time and revision cannot distinguish peers. */
export function checkpointLabel(item:CheckpointIdentity,items:readonly CheckpointIdentity[]){
  const peers=items.filter(other=>other!==item&&other.id!==item.id&&other.name===item.name&&other.revision===item.revision);
  const time=instant(item.createdAt),sameTime=peers.filter(other=>instant(other.createdAt)===time);
  const precise=peers.some(other=>sameSecond(other.createdAt,item.createdAt));
  const date=when(item.createdAt,precise);
  const suffix=sameTime.length?` · 尾号 ${identitySuffix(item.id,sameTime.map(other=>other.id))}`:'';
  return `${item.name} · 修订 ${item.revision} · ${date}${suffix}`;
}
