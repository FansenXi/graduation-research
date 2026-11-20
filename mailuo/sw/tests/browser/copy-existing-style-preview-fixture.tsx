import React from 'react';
import {createRoot} from 'react-dom/client';
import fixture from '../fixtures/authored-view-two-layers.json';
import {importPack} from '../../packages/package-io/src/index';
import {LayerCopyPanel} from '../../apps/web-react/src/LayerCopyPanel';
import '../../apps/web-react/src/style.css';

const pack=structuredClone(fixture);
pack.views[0]!.authoredDisplay.layers.push({id:'layer:target',name:'已有目标',visible:true});
Object.assign(pack.views[0]!,{authoredStyles:{format:'mailuo-authored-styles',version:1,
  node:{layers:[{layerId:'layer:target',style:{fill:'#00aa00'}}],
    displays:[{nodeDisplayId:'node:a:letters',style:{shape:'square'}}]},
  ...(new URLSearchParams(location.search).has('unknown')?{extension:{unknown:true}}:{})}});
const {editor}=importPack(pack as Parameters<typeof importPack>[0]);
const names:Record<string,string>={'person:a':'甲','person:b':'乙'};
createRoot(document.getElementById('root')!).render(<LayerCopyPanel view={pack.views[0]!} snapshot={editor.snapshot}
  selectedDisplayIds={['node:a:letters','node:b:letters']} citations={[]}
  recordName={id=>names[id]??id} recordMatchName={id=>names[id]??id} relationName={()=>'通信'}
  onApply={async plan=>{Object.assign(window,{copyPreviewTest:{styleEffects:plan.styleEffects}});}}
  onClose={()=>{}}/>);
