import {forwardRef,useSyncExternalStore,useRef,useState,type ComponentPropsWithoutRef} from 'react';

import type {EditActivity} from './edit-activity';

const idle=()=>false;
const noSubscription=()=>()=>{};
export function useEditPending(activity?:EditActivity){
  return useSyncExternalStore(activity?.subscribe??noSubscription,activity?.pending??idle,idle);
}

export const GuardedButton=forwardRef<HTMLButtonElement,ComponentPropsWithoutRef<'button'>&{blockedBy?:EditActivity}>(
  function GuardedButton({blockedBy,disabled,...props},ref){
    const blocked=useEditPending(blockedBy);
    return <button ref={ref} {...props} disabled={disabled||blocked}/>;
  }
);

type Props=Omit<ComponentPropsWithoutRef<'button'>,'onClick'|'aria-busy'> & {
  blockedBy?:EditActivity;
  onAction:()=>Promise<unknown>|void;
};

/** The command owns validation, publication and errors. This control only
 * reports that its own invocation is in flight. Keep focus and dimensions,
 * including when an action was triggered through a keyboard shortcut. */
export const EditButton=forwardRef<HTMLButtonElement,Props>(function EditButton({onAction,blockedBy,disabled,...props},ref){
  const blocked=useEditPending(blockedBy);
  const running=useRef(false);
  const [pending,setPending]=useState(false);
  async function run(){
    if(running.current||blockedBy?.pending())return;
    running.current=true;
    setPending(true);
    try{await onAction();}
    finally{running.current=false;setPending(false);}
  }
  return <button ref={ref} type="button" {...props} onClick={run} disabled={disabled||(blocked&&!running.current)}
    aria-busy={pending||undefined} data-edit-pending={pending||undefined}/>;
});
