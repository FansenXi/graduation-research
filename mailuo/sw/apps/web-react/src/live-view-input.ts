import type {LiveInputCoordinator,LiveInputReceipt} from './live-input-coordinator';

export type InputGroupOwner=Pick<LiveInputCoordinator,'close'>;

/** A discrete style command has no blur event. Its receipt keeps the group alive until settled. */
export function withViewInputGroup<T>(owner:InputGroupOwner|undefined,focusId:string|undefined,submit:(groupId:string)=>T):T{
  if(focusId!==undefined)return submit(focusId);
  const id=crypto.randomUUID();
  try{return submit(id);}finally{owner?.close(id);}
}

/** Focus id remains stable when a newer operation breaks the undo history group. */
export async function prepareViewInput(inputs:LiveInputCoordinator,input:LiveInputReceipt,cancel:boolean,
  canCancelGroup:(historyId:string)=>Promise<boolean>){
  const group=inputs.group(input.groupId);
  if(!group)throw Error('输入焦点已失效，请重新编辑。');
  if(group.committed&&!await canCancelGroup(group.historyId)){
    inputs.rebase(input.groupId);
    // A return to the original value is now a fresh write, not an undo of another edit.
    cancel=false;
  }
  const current=inputs.group(input.groupId);
  if(!current)throw Error('输入焦点已失效，请重新编辑。');
  return {historyId:current.historyId,committed:current.committed,cancel};
}

export function recoverViewInput(inputs:LiveInputCoordinator,draft:{historyId:string;input:LiveInputReceipt},
  result:{outcome:'committed'|'not-committed';focusContinues:boolean}){
  const {input,historyId}=draft;
  const committed=result.outcome==='committed';
  if(inputs.group(input.groupId)?.historyId===historyId){
    if(committed&&result.focusContinues)inputs.markCommitted(input.groupId,true);
    else inputs.rebase(input.groupId);
  }
  if(committed)inputs.settle(input,'applied');
}
