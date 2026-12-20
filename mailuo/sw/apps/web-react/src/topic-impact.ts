import type {AuthoredDisplayConfig,ViewDefinition} from '../../../packages/core-model/src/index.js';
import {readAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';
import type {NodeDeletionPreview} from '../../../packages/workspace-commands/src/index.js';

/** Only direct children crossing the selection boundary lose a parent.
 * Shared records and nested, untouched branches retain their own links. */
export function outsideChildren(config:AuthoredDisplayConfig,selection:ReadonlySet<string>){
  return config.nodeDisplays.filter(n=>n.mailuoParentDisplayId&&selection.has(n.mailuoParentDisplayId)&&!selection.has(n.id));
}

export function detachedTopics(views:readonly ViewDefinition[],previews:readonly Pick<NodeDeletionPreview,'views'>[]){
  const removed=new Map<string,Set<string>>();
  for(const preview of previews)for(const view of preview.views){
    if(!view.nodeDisplayIds.length)continue;
    const set=removed.get(view.viewId)??new Set<string>();
    for(const id of view.nodeDisplayIds)set.add(id);
    removed.set(view.viewId,set);
  }
  return views.flatMap(view=>{
    const ids=removed.get(view.id);
    if(!ids)return [];
    const config=readAuthoredDisplay(view);
    return config?outsideChildren(config,ids):[];
  });
}
