import type {ReadingScope} from './preview-reading.js';
import type {Workspace} from './workspace.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/authored-display.js';

interface WorkLocation {
  workspaceId:string;
  viewId:string;
  displayId:string;
  recordId:string;
  reading?:ReadingScope;
}
const key=(sessionId:string)=>'mailuo.work-location.v1:'+sessionId;

// A local navigation preference. No record contents, editor state or history
// revision is serialized. The same record may have multiple appearances.
export function rememberWorkLocation(sessionId:string,location:WorkLocation){
  const {workspaceId,viewId,displayId,recordId,reading}=location;
  try{localStorage.setItem(key(sessionId),JSON.stringify({workspaceId,viewId,displayId,recordId,reading}));}
  catch{/* A disabled or full preference store must not affect editing. */}
}

export function readWorkLocation(sessionId:string,workspace:Workspace){
  try{
    const raw=localStorage.getItem(key(sessionId));
    if(!raw)return;
    const value:unknown=JSON.parse(raw);
    if(!value||typeof value!=='object')return;
    const {workspaceId,viewId,displayId,recordId,reading}=value as WorkLocation;
    if(workspaceId!==workspace.id||!viewId||!displayId||!recordId||
      (reading!==undefined&&!['space','pyramid','overhead','focus','all'].includes(reading)))return;
    const view=workspace.viewEditors.find(editor=>editor.view.id===viewId)?.view;
    const result=view&&inspectAuthoredDisplay(view);
    if(result?.status!=='authored')return;
    const node=result.config.nodeDisplays.find(item=>item.id===displayId&&item.entityId===recordId);
    // A move preserves the appearance. Follow its current layer, never an
    // old layer index or a different appearance of the same record.
    if(node&&result.config.layers.some(layer=>layer.id===node.layerId))return {viewId,node,reading};
  }catch{/* Invalid local preferences fall back to the ordinary opening view. */}
}
