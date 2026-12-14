import type {ProjectLayerActionPreview} from './project-service.js';

/** A local decision and the authority's revision-checked preview can finish
 * in either order. Never transfer consent to a different target or effect. */
export async function reviewAutomaticLayer(
  viewId:string,layer:{id:string;name:string},preview:Promise<ProjectLayerActionPreview>,
  ask:(signal:AbortSignal)=>Promise<boolean>,
){
  const dialog=new AbortController();
  const checked=preview.then(plan=>{
    const {action}=plan.intent,[target]=plan.requiresConfirmation;
    if(plan.intent.viewId!==viewId||action.type!=='set-layout'||action.mode!=='auto'||action.id!==layer.id||
        plan.requiresConfirmation.length!==1||target?.id!==layer.id||target.name!==layer.name)
      throw Error('图层或影响内容已变化，请重新预览。');
    return plan;
  });
  try{
    const decision=(async()=>{
      if(!await ask(dialog.signal))throw Error('已取消启用自动排布。');
    })();
    const [plan]=await Promise.all([checked,decision]);
    return plan;
  }finally{
    // A rejected preview must close only its own confirmation, even when
    // the author has already canceled it and opened a later dialog.
    dialog.abort();
  }
}
