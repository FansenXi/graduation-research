import {forwardRef,useRef,useState,type ComponentPropsWithoutRef} from 'react';

type Props=Omit<ComponentPropsWithoutRef<'button'>,'onClick'|'aria-busy'> & {
  onAction:()=>Promise<unknown>|void;
};

/** The command owns validation, publication and errors. This control only
 * reports that its own invocation is in flight. Keep focus and dimensions,
 * including when an action was triggered through a keyboard shortcut. */
export const EditButton=forwardRef<HTMLButtonElement,Props>(function EditButton({onAction,...props},ref){
  const running=useRef(false);
  const [pending,setPending]=useState(false);
  async function run(){
    if(running.current)return;
    running.current=true;
    setPending(true);
    try{await onAction();}
    finally{running.current=false;setPending(false);}
  }
  return <button ref={ref} type="button" {...props} onClick={run}
    aria-busy={pending||undefined} data-edit-pending={pending||undefined}/>;
});
