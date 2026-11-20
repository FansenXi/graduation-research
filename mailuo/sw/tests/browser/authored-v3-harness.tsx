import React from 'react';
import {createRoot} from 'react-dom/client';
import {useVersionedAuthoredCanvas} from '../../apps/web-react/src/useAuthoredCanvas';
import type {Workspace} from '../../apps/web-react/src/workspace';

function Harness({workspace,revision}:{workspace:Workspace;revision:number}){
  const result=useVersionedAuthoredCanvas('test-scope',workspace,revision,'');
  const depths=result.scene?.projection.layers.map(layer=>[layer.id,layer.depth,layer.weightTarget]);
  return <output id="versioned-projection" data-depths={JSON.stringify(depths??null)} data-error={result.error??''}/>;
}
const element=document.createElement('div');document.body.appendChild(element);const root=createRoot(element);
export function renderProjection(workspace:Workspace,revision:number){root.render(<Harness workspace={workspace} revision={revision}/>);}
