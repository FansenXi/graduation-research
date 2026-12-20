import type {GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import {AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY,readAuthoredDisplay,stageWorkspaceView} from '../../view-engine/src/index.js';
import {synchronizeSemanticDisplay} from '../../view-engine/src/semantic-display.js';
import {planStructuralViewChange,StructuralDependencyError} from './structural-view-plan.js';
import {sameValue} from './value-equality.js';
import type {WorkspaceChange} from './index.js';

/** Stage all views against the final graph. Structural dependency checks also
 * remove styles for deleted branches and reject dangling opaque references. */
export function synchronizeSemanticViews(input:Record<string,unknown>,workspace:Record<string,unknown>,
  before:GraphSnapshot,after:GraphSnapshot,relationIds:ReadonlySet<string>,changes:WorkspaceChange[],history=false){
  for(const citation of (workspace.citations??[]) as {target?:{kind:string;id:string;semanticId?:string}}[]){
    const target=citation.target;
    if(target?.kind==='relation'&&relationIds.has(target.id)&&target.semanticId&&
      !after.relations.get(target.id)?.mailuoSemantics?.items.some(item=>item.id===target.semanticId))
      throw Error('该语义仍有关联引文，请先调整引文再删除。');
  }
  const original=(input.views??[]) as ViewDefinition[],views=(workspace.views??[]) as ViewDefinition[];
  let staged:ViewDefinition[]|undefined;
  for(const [index,current] of views.entries()){
    const config=readAuthoredDisplay(current);
    if(!config||!config.relationDisplays.some(display=>relationIds.has(display.relationId)))continue;
    const relationDisplays=config.relationDisplays.map(display=>{
      if(!relationIds.has(display.relationId))return display;
      const old=before.relations.get(display.relationId),next=after.relations.get(display.relationId);
      if(!old||!next)throw Error('语义编辑需要已存在的关系。');
      try{return synchronizeSemanticDisplay(display,old,next);}
      catch(error){
        const layer=config.layers.find(item=>item.id===display.layerId);
        throw Error(`「${current.label||current.id} / ${layer?.name??display.layerId}」中的连线无法更新。${error instanceof Error?error.message:String(error)}`,{cause:error});
      }
    });
    if(sameValue(relationDisplays,config.relationDisplays))continue;
    const prior=original.find(item=>item.id===current.id)!;
    const view:ViewDefinition={...current,[AUTHORED_DISPLAY_KEY]:{...config,relationDisplays}};
    // A V3 transaction may borrow an immutable history baseline. Replace the
    // view before checking references and cleaning its affected styles.
    if(!staged){
      staged=views.slice();
      workspace.views=staged;
    }
    staged[index]=view;
    const plan=planStructuralViewChange(input,workspace,view.id);
    if(plan.blockers.length)throw new StructuralDependencyError(plan);
    const editor=stageWorkspaceView(prior);
    const keys=[AUTHORED_DISPLAY_KEY,AUTHORED_STYLES_KEY].filter(key=>!sameValue(prior[key],view[key]));
    editor.transact(keys.map(key=>({type:'view.setting',key,value:view[key]})),after,
      workspace.formatVersion==='0.5.3'?{authoredLayerDepth:'v3'}:{});
    changes.push({kind:'view',id:view.id,before:{present:true,value:history?prior:structuredClone(prior)},
      after:{present:true,value:history?view:structuredClone(view)}});
  }
}
