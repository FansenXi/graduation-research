import {useState} from 'react';
import {WorkbenchMenu} from './WorkbenchMenu';

type Collection={
  label:string;
  entries:readonly {id:string;label:string}[];
  select:(id:string)=>void;
};

/** The counts and the rows come from the same project collection. Opening a
 * record is a command, so it shares the mode transition and draft checks. */
function ProjectResources({groups,disabled}:{groups:readonly Collection[];disabled:boolean}){
  const [filter,setFilter]=useState('');
  const needle=filter.trim().toLocaleLowerCase();
  const searchable=groups.reduce((n,g)=>n+g.entries.length,0)>12;
  return <div className="project-resources" role="region" aria-label="项目资源">
    {searchable&&<input type="search" aria-label={'搜索'+groups.map(group=>group.label).join('和')}
      value={filter} placeholder={groups.length>1?'搜索来源或专题':'搜索关系或参与者'}
      onChange={event=>setFilter(event.target.value)}
      onKeyDown={event=>{
        if(event.key!=='Enter'||event.nativeEvent.isComposing||event.keyCode===229)return;
        event.preventDefault();event.stopPropagation();
        const rows=event.currentTarget.parentElement?.querySelectorAll('button:enabled');
        if(rows?.length===1)(rows[0] as HTMLButtonElement).click();
      }}/>}
    <div className="resource-groups">
      {groups.map(group=>{
        const {label,entries}=group;
        const matching=needle?entries.filter(entry=>entry.label.toLocaleLowerCase().includes(needle)):entries;
        return <section key={label} aria-label={label}>
          <div className="resource-total">{label}<span>{needle?matching.length+' / ':''}{entries.length}</span></div>
          {matching.map(entry=><button key={entry.id} type="button" disabled={disabled}
            onClick={()=>group.select(entry.id)}>{entry.label}</button>)}
        </section>;
      })}
    </div>
  </div>;
}

type ProjectMenuActions={
  mode:string;
  disabled:boolean;
  resourceDisabled:boolean;
  firstNode:boolean;
  createRecord:()=>void;
  searchRecords?:(()=>void)|undefined;
  typeTarget:'record'|'relation';
  editTypes:(target:'record'|'relation')=>void;
  createRelation:()=>void;
  reference:(kind:'record'|'relation')=>void;
  referenceDisabled:boolean;
  hasRecords:boolean;
  hasRelations:boolean;
  relations:()=>Collection;
  manageSources:()=>void;
  manageContexts:()=>void;
  resources:()=>Collection[];
};

/** Commands and saved items share a category. Keep workspace mutation and
 * draft guards in the owner. Defer all list construction until disclosure. */
export function ProjectMenus(actions:ProjectMenuActions){
  const {mode,disabled,resourceDisabled}=actions;
  return <>
    <WorkbenchMenu name="记录" disabled={disabled} active={mode==='record'||mode==='schema'&&actions.typeTarget==='record'}>{()=><>
      <button type="button" onClick={actions.createRecord}>{actions.firstNode?'新建节点':'新建记录'}</button>
      <button type="button" disabled={actions.referenceDisabled||!actions.hasRecords} onClick={()=>actions.reference('record')}>引用已有记录</button>
      {actions.searchRecords&&<button type="button" onClick={actions.searchRecords}>查找记录</button>}
      <button type="button" onClick={()=>actions.editTypes('record')}>记录类型</button>
    </>}</WorkbenchMenu>
    <WorkbenchMenu name="关系" disabled={disabled} active={mode==='relation'||mode==='schema'&&actions.typeTarget==='relation'}>{()=><>
      <button type="button" onClick={actions.createRelation}>新建关系</button>
      <button type="button" disabled={actions.referenceDisabled||!actions.hasRelations} onClick={()=>actions.reference('relation')}>引用已有关系</button>
      <button type="button" onClick={()=>actions.editTypes('relation')}>关系类型</button>
      <ProjectResources disabled={resourceDisabled} groups={[actions.relations()]}/>
    </>}</WorkbenchMenu>
    <WorkbenchMenu name="资料" disabled={disabled} active={mode==='source'||mode==='context'}>{()=><>
      <button type="button" onClick={actions.manageSources}>管理来源</button>
      <button type="button" onClick={actions.manageContexts}>研究语境</button>
      <ProjectResources disabled={resourceDisabled} groups={actions.resources()}/>
    </>}</WorkbenchMenu>
  </>;
}
