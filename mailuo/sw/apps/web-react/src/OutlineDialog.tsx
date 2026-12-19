import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {FormEvent} from 'react';
import {useEditOwner} from './EditButton';
import type {EditActivity} from './edit-activity';
import {parseOutline,type OutlineItem} from './outline-parser';
import './outline-dialog.css';

export function OutlineDialog({control,activity,targetName,existingNames,stale,blocked,error,recovery,cancel,recover,submit,clearError,returnFocus,focusCanvas}:{
  control:object;activity:EditActivity;targetName?:string;stale:boolean;blocked:boolean;error:string;
  returnFocus:React.MutableRefObject<boolean>;focusCanvas:()=>void;
  existingNames:ReadonlySet<string>;
  recovery?:{busy:boolean;message:string};cancel:()=>void;recover:()=>void;
  submit:(items:OutlineItem[])=>void;clearError:()=>void;
}){
  const ref=useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState('');
  const [composing,setComposing]=useState(false);
  const parsed=useMemo(()=>parseOutline(draft),[draft]);
  const duplicates=useMemo(()=>{
    const seen=new Set<string>(),names=new Set<string>();
    let existing=false,repeated=false;
    for(const item of parsed.items){
      if(existingNames.has(item.name)){existing=true;names.add(item.name);}
      if(seen.has(item.name)){repeated=true;names.add(item.name);}
      seen.add(item.name);
    }
    return {names:[...names],existing,repeated};
  },[parsed,existingNames]);
  const owner=useEditOwner(activity),busy=!!owner,saving=owner?.control===control;
  const alert=stale?'原位置已变化，请保留内容并返回画布重新选择。':error||recovery?.message||parsed.error;
  useLayoutEffect(()=>{
    const el=ref.current!;
    returnFocus.current=false;
    el.showModal();el.querySelector<HTMLTextAreaElement>('textarea')?.focus();
    return ()=>{const owned=el.contains(document.activeElement);el.close();if(owned&&returnFocus.current)focusCanvas();};
  },[]);
  function confirm(event:FormEvent){
    event.preventDefault();
    if(busy||composing||stale)return;
    if(recovery||parsed.items.length&&!parsed.error){
      ref.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
      if(recovery)recover();else submit(parsed.items);
    }
  }
  return <dialog ref={ref} className="topic-dialog outline-dialog" role="dialog" aria-labelledby="outline-heading"
    onCancel={event=>{event.preventDefault();if(!busy)cancel();}}>
    <form onSubmit={confirm}>
      <h2 id="outline-heading">添加大纲</h2>
      {targetName&&<strong>添加到「{targetName}」下</strong>}
      <div className="outline-body">
        <div className="outline-input">
          <textarea aria-label="大纲内容" value={draft}
            placeholder={'- 主题一\n  - 子主题\n- 主题二'} readOnly={busy||stale||!!recovery}
            onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)}
            onChange={event=>{setDraft(event.target.value);if(error)clearError();}}/>
          {!!duplicates.names.length&&<p>{duplicates.names.slice(0,3).map(name=>`「${name}」`).join('、')}{duplicates.names.length>3?`等 ${duplicates.names.length} 个名称`:''}
            与{duplicates.existing&&duplicates.repeated?'已有记录或其他大纲条目':duplicates.existing?'已有记录':'其他大纲条目'}同名，将分别新建。</p>}
        </div>
        <section className="outline-result" aria-label="大纲预览">
          {!parsed.error&&<p>共 {parsed.items.length} 个主题</p>}
          {!parsed.error&&<ol>{parsed.items.map((item,index)=><li key={index}
            aria-label={`第 ${item.depth+1} 级：${item.name}`} style={{paddingInlineStart:`${item.depth*18}px`}}>
            <span aria-hidden="true">·</span>{item.name}
          </li>)}</ol>}
        </section>
      </div>
      {alert&&<p role="alert">{alert}</p>}
      <footer><button type="button" disabled={busy} onClick={cancel}>{recovery||stale?'关闭':'取消'}</button>
        {!stale&&<button className="primary" type="submit" disabled={busy||composing||(recovery?recovery.busy:blocked||!parsed.items.length||!!parsed.error)}
          aria-busy={saving||undefined} data-edit-pending={saving||undefined}>
          {recovery?(saving?'正在核对…':'重新读取项目'):saving?'正在保存…':'添加'}</button>}</footer>
    </form>
  </dialog>;
}
