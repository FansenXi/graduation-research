import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {resolvePresentation} from '../../presentation-engine/src/index.js';
import type {ResearchContextDocument} from '../../context-engine/src/index.js';
import {prepareContextCommit} from './index.js';
import {previewContextVersionRestore,type RestoreContextVersionOperation} from './fusion-context.js';
import {inspectLiveContextPin,planLiveContextPin,type LiveContextPin} from './live-context-pin.js';
import {sameValue} from './value-equality.js';
import {planContextLayout,type ContextLayoutIntent} from './context-layout-plan.js';

/** The baseline is captured by the service, never accepted as client authority. */
export type ContextIntent =
  | {kind:'save'; proposed:unknown}
  | {kind:'restore'; contextId:string;version:number;timestamp:string}
  | {kind:'pin'; pin:LiveContextPin}
  | {kind:'layout'; layout:ContextLayoutIntent};
export type ContextPlan =
  | {kind:'save';operations:unknown[];changed:boolean}
  | {kind:'restore';operations:unknown[];canCommit:boolean;blockers:string[];mappingGroups:Awaited<ReturnType<typeof previewContextVersionRestore>>['mappingGroups'];previewSha256:string}
  | {kind:'pin';operations:unknown[];before:unknown}
  | {kind:'layout';operations:unknown[];changed:boolean};

/** Plan from the service's current workspace; do not reuse after a revision change. */
export async function planContextIntent(workspace:unknown,intent:ContextIntent,options:{pinBaseline?:unknown;focusWorkspace?:unknown}={}):Promise<ContextPlan>{
  const raw=structuredClone(workspace);
  const decoded=await decodeWorkspaceV3(JSON.stringify(raw));
  const snapshot=decoded.editor.snapshot;
  if(intent.kind==='save'){
    const basis=options.focusWorkspace===undefined?decoded:await decodeWorkspaceV3(JSON.stringify(options.focusWorkspace));
    if(basis.id!==decoded.id)throw Error('专题焦点不属于当前工作区');
    const current=(basis.contexts??[]) as ResearchContextDocument[],graph=basis.editor.snapshot;
    const refs={recordIds:new Set(graph.records.keys()),relationIds:new Set(graph.relations.keys()),sourceIds:new Set(graph.sources.keys())};
    const next=prepareContextCommit(intent.proposed,current,basis.contextVersions??[],refs);
    const changed=next.contexts.filter(item=>!sameValue(item,current.find(previous=>previous.context.id===item.context.id)));
    if(!changed.length&&next.contexts.length===current.length)return {kind:'save',operations:[],changed:false};
    if(changed.length!==1||next.contexts.length!==current.length+(current.some(item=>item.context.id===changed[0]?.context.id)?0:1))
      throw Error('专题更改无法作为单次操作保存，请保留草稿');
    const document=changed[0]!;
    const expectedVersion=current.find(item=>item.context.id===document.context.id)?.context.version??0;
    return {kind:'save',operations:[{type:'context.upsert',document:structuredClone(document),expectedVersion}],changed:true};
  }
  if(intent.kind==='restore'){
    const op:RestoreContextVersionOperation={type:'context.version.restore',contextId:intent.contextId,version:intent.version,timestamp:intent.timestamp};
    const preview=await previewContextVersionRestore(raw,op);
    return {kind:'restore',operations:preview.canCommit?[{...op,expectedPreviewSha256:preview.previewSha256}]:[],
      canCommit:preview.canCommit,blockers:preview.blockers,mappingGroups:preview.mappingGroups,previewSha256:preview.previewSha256};
  }
  if(intent.kind==='pin'){
    const view=decoded.views.find(item=>item.id===intent.pin.viewId);
    if(!view)throw Error('专题或视图已不存在，请保留固定位置输入。');
    const before=inspectLiveContextPin(decoded.raw,intent.pin);
    if(options.pinBaseline!==undefined&&!sameValue(before,options.pinBaseline))throw Error('专题固定位置已变化，请保留输入。');
    const tierField=resolvePresentation(decoded.editor.schema.toJSON(),view).fieldRoles.tier;
    const edit=await planLiveContextPin({views:decoded.views,contexts:decoded.contexts as ResearchContextDocument[]|undefined,graph:snapshot,tierField},intent.pin);
    return {kind:'pin',operations:[{type:'view.edit',viewId:view.id,operations:[edit]}],before};
  }
  if(intent.kind==='layout'){
    const view=decoded.views.find(item=>item.id===intent.layout.viewId);
    if(!view)throw Error('专题或视图已不存在，请重新选择。');
    const tierField=resolvePresentation(decoded.editor.schema.toJSON(),view).fieldRoles.tier;
    const result=await planContextLayout({views:decoded.views,contexts:decoded.contexts as ResearchContextDocument[]|undefined,graph:snapshot,tierField},intent.layout);
    return {kind:'layout',operations:result.changed?[{type:'view.edit',viewId:view.id,operations:[result.edit]}]:[],changed:result.changed};
  }
  throw Error('专题操作无效');
}
