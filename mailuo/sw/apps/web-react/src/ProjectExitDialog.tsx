import {useId,useLayoutEffect,useRef} from 'react';
import type {ProjectFileState} from './project-service';
import {visibilityWriteback,copyChangeLabel,type ProjectCopyState} from './project-copy-state';
import './project-exit.css';

const destinations={home:'返回首页',new:'新建工作区',import:'选择导入文件'};
export type ProjectDestination=keyof typeof destinations;
type Props={
  destination:ProjectDestination;
  project?:ProjectFileState;
  copy?:ProjectCopyState;
  unresolved:boolean;
  draft:boolean;
  onConfirm:(destination:ProjectDestination)=>void;
  onCancel:()=>void;
};

export function ProjectExitDialog({destination,project,copy,unresolved,draft,onCancel,onConfirm}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const details=useId();
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const source=project?.issue==='changed'?'原文件已变更':project?.issue==='missing'?'找不到原文件':
    project?.issue==='unknown'?'写回结果待核对':!draft&&!unresolved&&project?.fileName?(project.visibilityOnly?visibilityWriteback:'未写回'):undefined;
  const action=destinations[destination];
  return <dialog className="project-exit" ref={dialog} aria-label="未保存的修改" aria-describedby={details}
    onCancel={e=>{e.preventDefault();onCancel();}}>
    <div id={details}>
      <strong>{project?.name??'当前工作区'}</strong>
      {unresolved?<p role="alert">上次操作结果待核对</p>:<>
        {project&&<dl>
          <dt>本机会话</dt><dd>{draft?'保留已生效的内容':'保留，可从首页重开'}</dd>
          {source&&<><dt>原文件</dt><dd title={project.fileName}>{source}</dd></>}
          {copy&&<><dt>项目副本</dt><dd title={copy.name}>{copy.status==='current'?'已请求下载当前版本':
            copy.status==='changed'?copyChangeLabel(copy):'修改待确认'}</dd></>}
        </dl>}
        {draft&&<p role="alert">尚未应用的草稿将丢失</p>}
        {destination==='import'&&<p>导入将创建独立项目，原文件保持不变。</p>}
      </>}
    </div>
    <footer>
      <button type="button" onClick={onCancel}>取消</button>
      <button type="button" data-discard={draft||undefined} disabled={unresolved} onClick={()=>onConfirm(destination)}>
        {draft?'放弃草稿并'+action:action}
      </button>
    </footer>
  </dialog>;
}
