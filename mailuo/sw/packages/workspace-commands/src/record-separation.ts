import {sameValue} from './value-equality.js';

const object=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&!!v.trim();
const only=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));

/** Validate the entire known extension before any pair can be changed or removed. */
export function readRecordSeparation(value:unknown,recordIds:ReadonlySet<string>):string[][]|undefined{
  if(value===undefined)return undefined;
  if(!object(value)||!only(value,['format','version','pairs'])||value.format!=='mailuo-record-separation'||value.version!==1||!Array.isArray(value.pairs)||
    value.pairs.some((p:unknown)=>!Array.isArray(p)||p.length!==2||!p.every(id)||p[0]>=p[1]||!p.every(x=>recordIds.has(x)))||
    new Set(value.pairs.map((p:string[])=>JSON.stringify(p))).size!==value.pairs.length)throw Error('项目中的保持分开记录无法识别或对象已不存在。');
  return structuredClone(value.pairs);
}

/** Pure plan; unrelated pairs and their order are retained. */
export function planRecordSeparationRemoval(value:unknown,recordIds:ReadonlySet<string>,removedIds:ReadonlySet<string>){
  const before=readRecordSeparation(value,recordIds);
  if(!before)return {removed:[] as string[][],changed:false};
  const removed=before.filter(pair=>pair.some(id=>removedIds.has(id))),after=before.filter(pair=>!pair.some(id=>removedIds.has(id)));
  return {removed,changed:!sameValue(before,after),value:{format:'mailuo-record-separation',version:1,pairs:after}};
}
