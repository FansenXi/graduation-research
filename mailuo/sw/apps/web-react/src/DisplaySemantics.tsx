import {useEffect,useRef,useState} from 'react';
import type {AuthoredRelationDisplay,RelationEntity,RelationTypeDefinition} from '../../../packages/core-model/src/index.js';
import {existingSemantics} from '../../../packages/core-model/src/relation-semantics.js';
import {roleLabel} from '../../../packages/presentation-engine/src/role-label.js';
import {displayRoles} from './relation-semantic-form';
import {createEditActivity} from './edit-activity';
import {EditButton,useEditPending} from './EditButton';

type Props={
  display:AuthoredRelationDisplay;
  layerName:string;
  relation:RelationEntity;
  types:readonly RelationTypeDefinition[];
  name:(id:string)=>string;
  save:(ids:readonly string[]|null)=>Promise<void>;
};

export function DisplaySemantics(props:Props){
  const pinned=props.display.mailuoVisibleSemanticIds;
  // Keep the exact workspace and display used when the author opened the
  // dialog. The save callback rechecks that workspace before committing.
  const [editing,setEditing]=useState<Props>();
  return <>
    <button className="appearance-scope" type="button" aria-haspopup="dialog" aria-label="选择本处显示的判断"
      onClick={()=>setEditing(props)}>
      <span>本处显示</span>
      <strong>{pinned?'仅所选 '+pinned.length+' / '+(props.relation.mailuoSemantics?.items.length??1):'全部判断'}</strong>
      <span aria-hidden="true">›</span>
    </button>
    {editing&&<Selection {...editing} close={()=>setEditing(undefined)}/>}
  </>;
}

function Selection({display,layerName,relation,types,name,save,close}:Props&{close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const node=dialog.current!;node.showModal();return ()=>node.close();},[]);
  const [items]=useState(()=>existingSemantics(relation));
  const pinned=display.mailuoVisibleSemanticIds;
  const [auto,setAuto]=useState(!pinned);
  const [checked,setChecked]=useState(()=>new Set(pinned??items.map(item=>item.id)));
  const [activity]=useState(createEditActivity);
  const [error,setError]=useState('');
  const busy=useEditPending(activity);
  const unchanged=auto?!pinned:!!pinned&&checked.size===pinned.length&&pinned.every(id=>checked.has(id));
  function toggle(id:string){
    const next=auto?new Set(items.map(item=>item.id)):new Set(checked);
    if(next.has(id))next.delete(id);else next.add(id);
    setAuto(false);setChecked(next);setError('');
  }
  async function submit(){
    const release=activity.acquire();if(!release)return;
    try{await save(auto?null:items.filter(item=>checked.has(item.id)).map(item=>item.id));close();}
    catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{release();}
  }
  return <dialog ref={dialog} className="semantic-dialog semantic-editor appearance-dialog"
    aria-label="选择本处显示的判断" onKeyDown={event=>event.stopPropagation()}
    onCancel={event=>{event.preventDefault();if(!activity.pending())close();}}>
    <header><h2>「{layerName}」的连线</h2>
      <button type="button" aria-label="关闭" onClick={close} disabled={busy}>×</button></header>
    <div className="semantic-body">
      <fieldset disabled={busy} aria-label="本处显示">
        <div className="appearance-modes">
          <label><input type="radio" name="appearance-visibility" checked={auto} onChange={()=>setAuto(true)}/>全部判断，含以后新增</label>
          <label><input type="radio" name="appearance-visibility" checked={!auto} onChange={()=>setAuto(false)}/>仅所选判断</label>
        </div>
        {items.map(item=>{
          const type=types.find(t=>t.id===item.relationTypeId);
          const title=type?.label||item.relationTypeId,alias=item.fields.alias;
          const description=item.fields.description;
          const roles=displayRoles(item.roles).filter(([,ids])=>ids.length).map(([role,ids])=>
            roleLabel(role,type?.roles[role]?.label)+' '+ids.map(name).join('、')).join('　');
          return <label className="appearance-row" key={item.id}>
            <input type="checkbox" checked={auto||checked.has(item.id)} onChange={()=>toggle(item.id)}/>
            <span><strong>{title}{typeof alias==='string'&&alias&&title!==alias?' · '+alias:''}</strong>
              <small>{roles}</small>{typeof description==='string'&&description&&<small>{description}</small>}
            </span>
          </label>;
        })}
      </fieldset>
    </div>
    {!auto&&!checked.size?<p role="alert">请至少选择一项判断。</p>:error&&<p role="alert">{error}</p>}
    <footer><button type="button" onClick={close} disabled={busy}>取消</button>
      <EditButton className="primary" blockedBy={activity} disabled={unchanged||!auto&&!checked.size} onAction={submit}>应用</EditButton></footer>
  </dialog>;
}
