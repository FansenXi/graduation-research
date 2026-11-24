import {useRef,useState} from 'react';
import type {CutPastePreview,CutPasteTarget} from '../../../packages/workspace-commands/src/cut-clipboard.js';

type Node={id:string;name:string;layerName:string;x:number;y:number};
type Layer={id:string;name:string};
type Props={nodes:readonly Node[];layers:readonly Layer[];initialLayerId:string;
  onPreview:(targets:readonly CutPasteTarget[])=>Promise<CutPastePreview>;
  onConfirm:(preview:CutPastePreview)=>Promise<void>;onInvalidate?:()=>void;/** Close the paste plan without discarding the cut mark. */ onCancel:()=>void;};

/** Presentation only: the host owns the session, marked selection and publication. Remount when the mark changes. */
export function CutPastePanel({nodes,layers,initialLayerId,onPreview,onConfirm,onInvalidate,onCancel}:Props){
  const [layer,setLayer]=useState(initialLayerId),[dx,setDx]=useState('0'),[dy,setDy]=useState('0');
  const [keep,setKeep]=useState<Record<string,boolean>>({});
  const [preview,setPreview]=useState<CutPastePreview>(),[needsPreview,setNeedsPreview]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');const lock=useRef(false);
  const [blocked,setBlocked]=useState(false);
  const invalidate=()=>{onInvalidate?.();setPreview(undefined);setNeedsPreview(false);setError('');};
  const finite=(value:string)=>value.trim()!==''&&Number.isFinite(Number(value));
  const valid=nodes.length>0&&layers.some(item=>item.id===layer)&&finite(dx)&&finite(dy)&&nodes.every(node=>Number.isFinite(node.x)&&Number.isFinite(node.y));
  async function runPreview(){
    if(lock.current||!valid)return;lock.current=true;setBusy(true);setError('');
    try{
      const targets=nodes.map(node=>({id:node.id,targetLayerId:layer,x:node.x+Number(dx),y:node.y+Number(dy),
        ...(keep[node.id]?{duplicate:'keep-both' as const}:{})}));
      if(targets.some(target=>!Number.isFinite(target.x)||!Number.isFinite(target.y)))throw Error('目标位置必须是有限数值。');
      setPreview(await onPreview(targets));setNeedsPreview(false);
    }catch(failure){setPreview(undefined);setError(failure instanceof Error?failure.message:String(failure));}
    finally{lock.current=false;setBusy(false);}
  }
  async function confirm(){
    if(lock.current||!preview?.canCommit||needsPreview)return;lock.current=true;setBusy(true);setError('');
    try{await onConfirm(preview);}catch(failure){const message=failure instanceof Error?failure.message:String(failure);setError(message);
      if(/结果暂时无法确认|已提交，但界面尚未同步/.test(message))setBlocked(true);}
    finally{lock.current=false;setBusy(false);}
  }
  return <aside className="inspector" aria-label="剪切并粘贴节点">
    <div className="inspector-title"><span>移动剪切的节点</span><button type="button" aria-label="关闭粘贴面板" disabled={busy} onClick={onCancel}>×</button></div>
    <div className="form"><p>已选择 {nodes.length} 个节点显示。</p>
      <ul>{nodes.map(node=><li key={node.id}>{node.name} · {node.layerName}</li>)}</ul>
      <fieldset disabled={busy||blocked}>
        <label className="field">目标图层<select value={layer} onChange={event=>{setLayer(event.target.value);setKeep({});invalidate();}}>
          {layers.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label className="field">水平位移<input type="number" value={dx} onChange={event=>{setDx(event.target.value);invalidate();}}/></label>
        <label className="field">垂直位移<input type="number" value={dy} onChange={event=>{setDy(event.target.value);invalidate();}}/></label>
      </fieldset>
      <button type="button" disabled={busy||blocked||!valid} onClick={()=>void runPreview()}>预览粘贴</button>
      {preview&&<section aria-label="粘贴预览">
        <p>移动 {preview.nodes.length} 个节点显示，影响 {preview.relations.length} 条关系显示和 {preview.transitions.length} 个层间对应。</p>
        {preview.relations.map(item=><p key={item.displayId}>{String(item.relation.fields.alias??item.relation.typeId)}：{item.beforeLayerIds.map(id=>layers.find(layer=>layer.id===id)?.name??id).join('、')} → {item.afterLayerIds.map(id=>layers.find(layer=>layer.id===id)?.name??id).join('、')}</p>)}
        {preview.conflicts.map((conflict,index)=>conflict.kind==='duplicate-node-display'
          ?<label className="field" key={`${conflict.nodeDisplayId}:${index}`}>{nodes.find(node=>node.id===conflict.nodeDisplayId)?.name??conflict.nodeDisplayId} 在目标层已有显示
            <select disabled={busy||blocked} value={keep[conflict.nodeDisplayId]?'keep-both':''} onChange={event=>{
              onInvalidate?.();setKeep(previous=>({...previous,[conflict.nodeDisplayId]:event.target.value==='keep-both'}));setNeedsPreview(true);
            }}><option value="">请选择</option><option value="keep-both">保留两次显示</option></select></label>
          :<p role="alert" key={index}>{conflict.kind==='transition-same-layer'?'层间对应的两端会进入同一层，无法移动。':'目标图层不允许该跨层关系。'}</p>)}
        {(!preview.canCommit||needsPreview)&&<p>调整选择后再次预览。</p>}
        <button type="button" className="primary" disabled={busy||blocked||!preview.canCommit||needsPreview} onClick={()=>void confirm()}>确认粘贴</button>
      </section>}
      {error&&<p role="alert">{error}</p>}
      <button type="button" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </aside>;
}
