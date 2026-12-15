import type {BranchCopy} from '../../../packages/workspace-commands/src/branch-copy.js';
import {prepareBranchTransfer,type BranchTransfer} from '../../../packages/workspace-commands/src/branch-transfer.js';

// Only the detached selection crosses a trip through Home. The live branch
// clipboard (including references) remains bound to a particular revision.
const key='mailuo:branch-duplicate:v1';
export type PortableBranch={
  sourceSession:string;
  title:string;
  data:BranchTransfer['data'];
};

export function readPortableBranch():PortableBranch|undefined{
  try{
    const raw=sessionStorage.getItem(key);
    if(!raw)return;
    const item=JSON.parse(raw);
    // The command validates the actual graph against the destination. No
    // selection, permissions or workspace identity come from this envelope.
    if(item&&typeof item.sourceSession==='string'&&item.sourceSession&&
      typeof item.title==='string'&&item.data?.format==='mailuo-branch-transfer'&&item.data.version===1&&
      Array.isArray(item.data.displayIds)&&item.data.displayIds.length&&
      item.data.displayIds.every((id:unknown)=>typeof id==='string'&&id))return item;
  }catch{/* Storage can be unavailable in a restricted browsing context. */}
}

export function forgetPortableBranch(){
  try{sessionStorage.removeItem(key);}catch{/* Local copying still works. */}
}

export function copyPortableBranch(workspace:Record<string,unknown>,viewId:string,sourceSession:string,
  copy:Pick<BranchCopy,'displayIds'|'decisions'>,title:string):PortableBranch{
  const {displayIds,decisions}=copy;
  const data=prepareBranchTransfer(workspace,viewId,displayIds,decisions);
  const branch={sourceSession,title,data};
  try{sessionStorage.setItem(key,JSON.stringify(branch));}
  catch{throw Error('浏览器暂时无法保留跨项目副本。');}
  return branch;
}
