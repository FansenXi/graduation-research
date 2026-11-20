import React from 'react';
import {createRoot} from 'react-dom/client';
import fixture from '../fixtures/authored-view-two-layers.json';
import {decodeWorkspaceV3,importPack,migrateWorkspaceV2ToV3} from '../../packages/package-io/src/index';
import {previewNodeDeletionV3,stageNodeDeletionV3} from '../../packages/workspace-commands/src/index';
import {LayerCopyPanel} from '../../apps/web-react/src/LayerCopyPanel';
import '../../apps/web-react/src/style.css';

const pack=structuredClone(fixture);
pack.views[0]!.authoredDisplay.layers.push({id:'layer:target',name:'已有目标',visible:true});
Object.assign(pack.views[0]!,{authoredStyles:{format:'mailuo-authored-styles',version:1,
  node:{layers:[{layerId:'layer:target',style:{fill:'#00aa00'}}],
    displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square'}}]},
  ...(new URLSearchParams(location.search).has('unknown')?{extension:{unknown:true}}:{})}});
const names:Record<string,string>={'person:a':'甲','person:b':'乙'};
async function start(){
  let view=pack.views[0]!,editor=importPack(pack as Parameters<typeof importPack>[0]).editor;
  let selected=['node:a:letters','node:b:letters'];
  if(new URLSearchParams(location.search).has('incomplete')){
    const v2={...structuredClone(pack),formatVersion:'0.5.2' as const,exchange:{format:'mailuo-exchange' as const,version:1 as const}};
    v2.schema.relationTypes[0]!.roles.recipient.min=1;
    const v3=await migrateWorkspaceV2ToV3(v2 as Parameters<typeof migrateWorkspaceV2ToV3>[0]);
    const operation={type:'record.delete-linked' as const,id:'person:b',expectedRevision:0};
    const pending=(await stageNodeDeletionV3(v3,await previewNodeDeletionV3(v3,operation))).workspace;
    const decoded=await decodeWorkspaceV3(JSON.stringify(pending));
    view=decoded.views[0] as typeof view;editor=decoded.editor;selected=['node:a:letters'];
  }
  createRoot(document.getElementById('root')!).render(<LayerCopyPanel view={view} snapshot={editor.snapshot}
    selectedDisplayIds={selected} citations={[]}
    recordName={id=>names[id]??id} recordMatchName={id=>names[id]??id} relationName={()=>'通信'}
    onApply={async plan=>{Object.assign(window,{copyPreviewTest:{styleEffects:plan.styleEffects}});}}
    onClose={()=>{}}/>);
}
void start();
