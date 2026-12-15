import {forwardRef,useSyncExternalStore,useRef,useState,type ComponentPropsWithoutRef} from 'react';

import type {EditActivity} from './edit-activity';

const idle=()=>false;
const noOwner=()=>undefined;
const noSubscription=()=>()=>{};
export function useEditOwner(activity?:EditActivity){
  return useSyncExternalStore(activity?.subscribe??noSubscription,activity?.current??noOwner,noOwner);
}
export function useEditPending(activity?:EditActivity){
  return useSyncExternalStore(activity?.subscribe??noSubscription,activity?.pending??idle,idle);
}

// A shortcut and a click can start the same command. The owner follows
// the specific control, never another target that replaced it while saving.
export const GuardedButton=forwardRef<HTMLButtonElement,ComponentPropsWithoutRef<'button'>&{blockedBy?:EditActivity;control?:object}>(
  function GuardedButton({blockedBy,control,disabled,...props},ref){
    const owner=useEditOwner(blockedBy);
    const pending=!!control&&owner?.control===control;
    return <button ref={ref} {...props} disabled={disabled||!!owner&&!pending}
      onClick={pending?event=>event.preventDefault():props.onClick}
      {...(pending?{'aria-busy':true,'data-edit-pending':true,'aria-disabled':true}:undefined)}/>;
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
