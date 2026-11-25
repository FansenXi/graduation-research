import type {AuthoredDisplayConfig} from '../../core-model/src/index.js';

/** Display-level facts only. Each action decides its own relation, identity and deletion policy. */
export function analyzeSelectedDisplays(config:AuthoredDisplayConfig,displayIds:readonly string[]){
  if(!Array.isArray(displayIds)||!displayIds.length||new Set(displayIds).size!==displayIds.length||
    displayIds.some(id=>typeof id!=='string'||!id.trim()))throw Error('select distinct node displays');
  const selected=new Set(displayIds),nodes=displayIds.map(id=>{
    const node=config.nodeDisplays.find(item=>item.id===id);if(!node)throw Error('selected node display is missing');return node;
  });
  const relations=config.relationDisplays.flatMap(display=>{
    const selectedBranches=display.branches.filter(branch=>selected.has(branch.nodeDisplayId));
    if(!selectedBranches.length)return [];
    const otherBranches=display.branches.filter(branch=>!selected.has(branch.nodeDisplayId));
    return [{display,selectedBranches,otherBranches,scope:otherBranches.length?'boundary' as const:'internal' as const}];
  });
  const transitions=(config.transitions??[]).flatMap(transition=>{
    const upperSelected=selected.has(transition.upperNodeDisplayId),lowerSelected=selected.has(transition.lowerNodeDisplayId);
    return upperSelected||lowerSelected?[{transition,upperSelected,lowerSelected,scope:upperSelected&&lowerSelected?'internal' as const:'boundary' as const}]:[];
  });
  return {nodes,relations,transitions};
}
