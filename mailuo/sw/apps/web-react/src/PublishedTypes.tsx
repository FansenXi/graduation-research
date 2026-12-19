import {useEffect,useMemo,useRef,useState} from 'react';
import type {DomainSchema,GraphSnapshot} from '../../../packages/core-model/src/index.js';
import {schemaTypeUsage} from '../../../packages/workspace-commands/src/schema-type-removal.js';
import type {ProjectSchemaMigrationPreview} from './project-service';
import type {ReferenceOption} from './ReferenceSelect';
import './published-types.css';

type Target='record'|'relation';
type Choice={target:Target;id:string;version:number;label:string};
type Props={
  first:Target;
  schema:DomainSchema;
  snapshot:GraphSnapshot;
  recordNames:readonly ReferenceOption[];
  relationNames:readonly ReferenceOption[];
  hasDraft:boolean;
  disabled:boolean;
  review:(choice:Choice)=>Promise<ProjectSchemaMigrationPreview>;
  commit:(plan:ProjectSchemaMigrationPreview)=>Promise<void>;
};
const caption=(target:Target)=>target==='record'?'记录类型':'关系类型';

function RemovalDialog({choice,review,commit,hasDraft,disabled,close}:Pick<Props,'review'|'commit'|'hasDraft'|'disabled'>&{choice:Choice;close:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  const [plan,setPlan]=useState<ProjectSchemaMigrationPreview>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    const dialog=ref.current!;
    let active=true;
    dialog.showModal();
    void review(choice).then(next=>{
      if(!active)return;
      if(!next.removal)setError('请重新检查类型用途。');
      else setPlan(next);
    },problem=>{if(active)setError(problem instanceof Error?problem.message:String(problem));});
    return ()=>{active=false;dialog.close();};
  },[choice]);
  const result=plan?.removal;
  const title='删除'+caption(choice.target)+'「'+choice.label+'」';
  async function submit(){
    if(!plan||!result?.canCommit||busy||disabled||hasDraft||error)return;
    setBusy(true);
    try{await commit(plan);close();}
    catch(problem){setError(problem instanceof Error?problem.message:String(problem));setBusy(false);}
  }
  return <dialog ref={ref} aria-label={title} className="semantic-dialog type-removal"
    onCancel={event=>{event.preventDefault();if(!busy)close();}}>
    <h2>{title}</h2>
    {error?<p role="alert">{error}</p>:!result?<p role="status">正在检查用途…</p>:result.canCommit?
      <><p>仅删除类型定义，可撤销。</p>{result.clearsCanvasDefault&&<p>同时取消此类型的默认连线设置。</p>}
        {hasDraft&&<p role="alert">请先保存或放弃正在编辑的类型。</p>}</>:
      <ul role="alert">{result.blockers.map(message=><li key={message}>{message}</li>)}</ul>}
    <footer><button type="button" disabled={busy} onClick={close}>{result?.canCommit&&!error?'取消':'关闭'}</button>
      {result?.canCommit&&!error&&<button type="button" className="type-remove" onClick={submit} disabled={busy||hasDraft||disabled}>
        {result.clearsCanvasDefault?'删除并取消默认':'确认删除类型'}
      </button>}</footer>
  </dialog>;
}

export function PublishedTypes(props:Props){
  const [choice,setChoice]=useState<Choice>();
  const {recordTypes,relationTypes}=props.schema;
  const count=recordTypes.length+relationTypes.length;
  const uses=useMemo(()=>schemaTypeUsage(props.snapshot.records.values(),props.snapshot.relations.values()),[props.snapshot]);
  if(!count)return null;
  function group(target:Target){
    const defs=target==='record'?recordTypes:relationTypes;
    const names=new Map((target==='record'?props.recordNames:props.relationNames).map(option=>[option.id,option.label]));
    return !!defs.length&&<section key={target} aria-label={caption(target)}>
      <h3>{caption(target)}</h3>
      <ul>{defs.map(({id,version})=>{
        const label=names.get(id)??id;
        return <li key={id}><span>{label}<small>{uses[target].get(id)??0} 条{target==='record'?'记录':'关系'}</small></span>
          <button type="button" aria-label={'删除'+caption(target)+'「'+label+'」'} disabled={props.disabled}
            onClick={()=>setChoice({target,id,label,version})}>删除…</button></li>;
      })}</ul>
    </section>;
  }
  return <details className="published-types">
    <summary>管理已发布类型（{count}）</summary>
    {group(props.first)}{group(props.first==='record'?'relation':'record')}
    {choice&&<RemovalDialog {...props} choice={choice} close={()=>setChoice(undefined)}/>}
  </details>;
}
