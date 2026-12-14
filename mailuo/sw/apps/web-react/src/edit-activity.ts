/** Synchronous exclusion for an editor command. Only controls whose availability
 * depends on this command subscribe. A late release cannot clear the next owner. */
export function createEditActivity(){
  let owner:symbol|undefined;
  const listeners=new Set<()=>void>();
  function notify(){for(const listener of listeners)listener();}
  return {
    pending:()=>owner!==undefined,
    subscribe(listener:()=>void){
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    acquire(){
      if(owner)return undefined;
      const token=owner=Symbol();
      notify();
      return ()=>{
        if(owner!==token)return;
        owner=undefined;
        notify();
      };
    },
  };
}
export type EditActivity=ReturnType<typeof createEditActivity>;
