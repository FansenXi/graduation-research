import './cut-preview.css';
import {useState} from 'react';
import {EditButton,useEditPending} from './EditButton';
import {createEditActivity} from './edit-activity';
import {relationMoveConflict} from './move-conflict';
import type {CutPastePreview,CutPasteTarget} from '../../../packages/workspace-commands/src/cut-clipboard.js';

type Node={id:string;name:string;layerName:string;x:number;y:number};
type Layer={id:string;name:string};
type Props={moveUnder?:{name:string;open:()=>void};nodes:readonly Node[];layers:readonly Layer[];initialLayerId:string;
  roleName:(relationId:string,role:string,semanticId?:string)=>string;relationName:(id:string)=>string;recordName:(id:string)=>string;
  onPreview:(targets:readonly CutPasteTarget[],removeTransitions:readonly string[])=>Promise<CutPastePreview>;
  onConfirm:(preview:CutPastePreview)=>Promise<void>;onInvalidate?:()=>void;/** Close the paste plan without discarding the cut mark. */ onCancel:()=>void;};

/** Presentation only: the host owns the session, marked selection and publication. Remount when the mark changes. */
export function CutPastePanel({moveUnder,nodes,layers,initialLayerId,roleName,relationName,recordName,onPreview,onConfirm,onInvalidate,onCancel}:Props){
  const [layer,setLayer]=useState(initialLayerId),[dx,setDx]=useState('0'),[dy,setDy]=useState('0');
  const [keep,setKeep]=useState<ReadonlySet<string>>(()=>new Set());
  const [removeTransitions,setRemoveTransitions]=useState<ReadonlySet<string>>(()=>new Set());
  const [preview,setPreview]=useState<CutPastePreview>(),[needsPreview,setNeedsPreview]=useState(false);
  const [activity]=useState(createEditActivity),[error,setError]=useState('');
  const busy=useEditPending(activity);
  const [blocked,setBlocked]=useState(false);
  const blockedRelations=new Set(preview?.conflicts.flatMap(issue=>'displayId' in issue?[issue.displayId]:[]));
  const invalidate=()=>{onInvalidate?.();setPreview(undefined);setNeedsPreview(false);setError('');};
  const finite=(value:string)=>value.trim()!==''&&Number.isFinite(Number(value));
  const valid=nodes.length>0&&layers.some(item=>item.id===layer)&&finite(dx)&&finite(dy)&&nodes.every(node=>Number.isFinite(node.x)&&Number.isFinite(node.y));
  async function runPreview(){
    if(!valid||blocked)return;
    const release=activity.acquire();if(!release)return;
    setError('');
    try{
      const targets=nodes.map(node=>({id:node.id,targetLayerId:layer,x:node.x+Number(dx),y:node.y+Number(dy),
        ...(keep.has(node.id)?{duplicate:'keep-both' as const}:{}),
        ...(!preview?.crossView&&preview?.nodes.find(item=>item.operation.id===node.id)?.transitions.some(item=>removeTransitions.has(item.transitionId))
          ?{removeTransitions:preview.nodes.find(item=>item.operation.id===node.id)!.transitions.filter(item=>removeTransitions.has(item.transitionId)).map(item=>item.transitionId)}:{})}));
      if(targets.some(target=>!Number.isFinite(target.x)||!Number.isFinite(target.y)))throw Error('目标位置必须是有限数值。');
      setPreview(await onPreview(targets,[...removeTransitions]));setNeedsPreview(false);
    }catch(failure){setPreview(undefined);setError(failure instanceof Error?failure.message:String(failure));}
    finally{release();}
  }
  async function confirm(){
    if(!preview?.canCommit||needsPreview||blocked)return;
    const release=activity.acquire();if(!release)return;
    setError('');
    try{await onConfirm(preview);}catch(failure){const message=failure instanceof Error?failure.message:String(failure);setError(message);
      if(/结果暂时无法确认|已提交，但界面尚未同步/.test(message))setBlocked(true);}
    finally{release();}
  }
  const routes=preview?.crossView?.transitions??[];
  const chooseRoutes=(ids:string[],checked:boolean)=>{
    onInvalidate?.();
    setRemoveTransitions(previous=>{
      const next=new Set(previous);
      for(const id of ids){if(checked)next.add(id);else next.delete(id);}
      return next;
    });
    setNeedsPreview(true);
  };
  return <aside className="inspector" aria-label="剪切并粘贴节点">
    <div className="inspector-title"><span>移动剪切的节点</span><button type="button" aria-label="关闭粘贴面板" disabled={busy} onClick={onCancel}>×</button></div>
    <div className="form"><p>已选择 {nodes.length} 个节点显示。</p>
      <ul>{nodes.map(node=><li key={node.id}>{node.name} · {node.layerName}</li>)}</ul>
      <fieldset disabled={busy||blocked}>
        {moveUnder&&<button type="button" className="primary" onClick={()=>{onCancel();moveUnder.open();}}>移到「{moveUnder.name}」下</button>}
        <label className="field">目标图层<select value={layer} onChange={event=>{setLayer(event.target.value);setKeep(new Set());setRemoveTransitions(new Set());invalidate();}}>
          {layers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="field">水平位移<input type="number" value={dx} onChange={event=>{setDx(event.target.value);invalidate();}}/></label>
        <label className="field">垂直位移<input type="number" value={dy} onChange={event=>{setDy(event.target.value);invalidate();}}/></label>
      </fieldset>
      <EditButton blockedBy={activity} disabled={blocked||!valid} onAction={runPreview}>预览粘贴</EditButton>
      {preview&&<section aria-label="粘贴预览">
        <p>移动 {nodes.length} 个节点显示，影响 {preview.crossView?.relations.length??preview.relations.length} 条关系显示和 {preview.crossView?.transitions.length??preview.transitions.length} 个层间对应。</p>
        {preview.crossView?.relations.map(item=>{
          const describe=(branch:typeof item.moved[number])=>
            roleName(item.relationId,branch.role,branch.semanticId)+' · '+recordName(branch.participantId);
          return <section className="cut-preview-relation" key={item.displayId}>
            <strong>{relationName(item.relationId)}</strong>
            <span>{item.partial?'部分分支迁入':'整处关系迁入'}{item.incomplete?' · 原显示不完整':''}</span>
            <p>迁入　{item.moved.map(describe).join('、')}</p>
            {item.remaining.length>0&&<p>保留　{item.remaining.map(describe).join('、')}</p>}
          </section>;
        })}
        {preview.crossView?.duplicates.map(item=><label className="field" key={item.nodeDisplayId}>{nodes.find(node=>node.id===item.nodeDisplayId)?.name??item.nodeDisplayId} 在目标视图已有显示
          <select disabled={busy||blocked} value={keep.has(item.nodeDisplayId)?'keep-both':''} onChange={event=>{const selected=event.target.value==='keep-both';onInvalidate?.();setKeep(previous=>{const next=new Set(previous);if(selected)next.add(item.nodeDisplayId);else next.delete(item.nodeDisplayId);return next;});setNeedsPreview(true);}}>
            <option value="">请选择</option><option value="keep-both">保留两次显示</option></select></label>)}
        {!!routes.length&&<fieldset className="cut-routes" disabled={busy||blocked}>
          <legend>需移除的层间对应　{removeTransitions.size} / {routes.length}</legend>
          {routes.length>1&&<button type="button" onClick={()=>
            chooseRoutes(routes.map(item=>item.id),removeTransitions.size!==routes.length)}>
            {removeTransitions.size===routes.length?'清空选择':'全选对应'}</button>}
          {routes.map(item=><label key={item.id}>
            <input type="checkbox" checked={removeTransitions.has(item.id)} onChange={e=>chooseRoutes([item.id],e.target.checked)}/>
            <span>{item.upperName} → {item.lowerName}
              <small>{item.upperLayer} → {item.lowerLayer} · {item.reason==='same-layer'?'将位于同层':'将分属不同视图'}</small>
            </span>
          </label>)}
        </fieldset>}
        {preview.relations.filter(item=>!blockedRelations.has(item.displayId)).map(item=><p key={item.displayId}>{relationName(item.relation.id)}：{item.beforeLayerIds.map(id=>layers.find(layer=>layer.id===id)?.name??id).join('、')} → {item.afterLayerIds.map(id=>layers.find(layer=>layer.id===id)?.name??id).join('、')}</p>)}
        {preview.conflicts.map((conflict,index)=>conflict.kind==='duplicate-node-display'
          ?<label className="field" key={`${conflict.nodeDisplayId}:${index}`}>{nodes.find(node=>node.id===conflict.nodeDisplayId)?.name??conflict.nodeDisplayId} 在目标层已有显示
            <select disabled={busy||blocked} value={keep.has(conflict.nodeDisplayId)?'keep-both':''} onChange={event=>{
              const selected=event.target.value==='keep-both';onInvalidate?.();setKeep(previous=>{const next=new Set(previous);if(selected)next.add(conflict.nodeDisplayId);else next.delete(conflict.nodeDisplayId);return next;});setNeedsPreview(true);
            }}><option value="">请选择</option><option value="keep-both">保留两次显示</option></select></label>
          :conflict.kind==='transition-same-layer'?<label className="field" key={index}>层间对应 {conflict.transitionId}{conflict.endpoints?.length?`：${conflict.endpoints.map(item=>`${item.layer} · ${item.name}（${item.id}）`).join(' ↔ ')}`:''} 的两端将进入同一层。
            <input type="checkbox" disabled={busy||blocked} checked={removeTransitions.has(conflict.transitionId)} onChange={event=>{const checked=event.target.checked;onInvalidate?.();setRemoveTransitions(previous=>{const next=new Set(previous);if(checked)next.add(conflict.transitionId);else next.delete(conflict.transitionId);return next;});setNeedsPreview(true);}}/>移除此对应并继续</label>
          :<p role="alert" key={conflict.id}>{relationMoveConflict(conflict,relationName(conflict.relationId),layers)}</p>)}
        {(!preview.canCommit||needsPreview)&&!blockedRelations.size&&<p>调整选择后再次预览。</p>}
        <EditButton blockedBy={activity} className="primary" disabled={blocked||!preview.canCommit||needsPreview} onAction={confirm}>确认粘贴</EditButton>
      </section>}
      {error&&<p role="alert">{error}</p>}
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </aside>;
}
