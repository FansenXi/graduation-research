import {useEffect,useRef,useState} from 'react';
import type {ViewDefinition} from '../../../packages/core-model/src/index.js';
import {inspectAuthoredDisplay} from '../../../packages/view-engine/src/index.js';
import {viewNameTaken,viewTitle,type ViewCollectionOperation} from '../../../packages/workspace-commands/src/view-collection.js';
import './view-manager.css';

type Action=ViewCollectionOperation['type'];
const labels:Record<Action,string>={
  'view.create':'新建视图','view.copy':'复制视图','view.rename':'重命名视图','view.delete':'删除视图',
};

function summary(view:ViewDefinition){
  const display=inspectAuthoredDisplay(view);
  if(display.status!=='authored')return '未编排图层';
  const {layers,nodeDisplays,relationDisplays,transitions}=display.config;
  return [layers.length+' 个图层',nodeDisplays.length+' 个节点显示',relationDisplays.length+' 处关系显示',
    ...(transitions?.length?[transitions.length+' 条层间对应']:[])].join(' · ');
}

export function ViewManager({views,current,emptyStart,onApply,onClose}:{
  views:ViewDefinition[];current:ViewDefinition;emptyStart:boolean;
  onApply:(operation:ViewCollectionOperation)=>Promise<void>;onClose:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null),field=useRef<HTMLInputElement>(null);
  const [action,setAction]=useState<Action>();
  const [label,setLabel]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close();},[]);
  useEffect(()=>{field.current?.select();},[action]);
  const title=viewTitle(current,views.findIndex(view=>view.id===current.id));
  const survivor=views.find(view=>view.id!==current.id);
  const remove=action==='view.delete';
  const duplicate=!remove&&!(action==='view.create'&&emptyStart)&&
    viewNameTaken(views,label,action==='view.rename'?current.id:undefined);
  const disabled=busy||(!remove&&(!label.trim()||duplicate||action==='view.rename'&&label.trim()===title));
  function choose(next:Action){
    setError('');setAction(next);
    if(next==='view.copy'){
      const base=title+' 副本';
      let name=base;
      for(let i=2;viewNameTaken(views,name);i++)name=base+' '+i;
      setLabel(name);
    }else setLabel(next==='view.rename'?title:'');
  }
  async function save(){
    if(!action||disabled)return;
    const viewId=current.id;
    const operation:ViewCollectionOperation=action==='view.delete'?{type:action,viewId}
      :action==='view.rename'?{type:action,viewId,label:label.trim()}
      :action==='view.copy'?{type:action,viewId:'view:'+crypto.randomUUID(),label:label.trim(),sourceViewId:viewId}
      :{type:action,viewId:'view:'+crypto.randomUUID(),label:label.trim()};
    setBusy(true);setError('');
    try{await onApply(operation);onClose();}
    catch(reason){setBusy(false);setError(reason instanceof Error?reason.message:String(reason));}
  }
  return <dialog ref={dialog} className="view-manager" role="dialog" aria-label="管理视图"
    onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
    <header><h2>{action?labels[action]:'管理视图'}</h2>
      <button type="button" aria-label="关闭视图管理" onClick={onClose} disabled={busy}>×</button>
    </header>
    {action!=='view.create'&&<div className="view-summary"><strong>{title}</strong><p>{summary(current)}</p></div>}
    {!action?<div className="view-actions">
      <button type="button" onClick={()=>choose('view.create')}>新建视图</button>
      <button type="button" onClick={()=>choose('view.copy')}>复制视图</button>
      <button type="button" onClick={()=>choose('view.rename')}>重命名视图</button>
      <button type="button" disabled={views.length===1} className="danger"
        title={views.length===1?'项目至少需要保留一个视图':undefined} onClick={()=>choose('view.delete')}>删除视图</button>
    </div>:<form onSubmit={event=>{event.preventDefault();void save();}}>
      {remove?<p>仅删除此视图的编排，保留共享记录和关系。{survivor&&'删除后打开「'+viewTitle(survivor,0)+'」。'}</p>:<>
        <label className="field">视图名称<input ref={field} type="text" value={label} disabled={busy}
          aria-invalid={duplicate} onChange={event=>{setLabel(event.target.value);setError('');}}/></label>
        {action==='view.copy'&&<p>图层和位置可独立编辑，记录与关系仍然共享。</p>}
      </>}
      {(error||duplicate)&&<p role="alert">{error||'已有同名视图，请换一个名称。'}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button className={remove?'danger':'primary'} disabled={disabled} type="submit">
          {remove?'确认删除':action==='view.rename'?'保存名称':action==='view.copy'?'复制并打开':'创建并打开'}
        </button>
      </footer>
    </form>}
  </dialog>;
}
