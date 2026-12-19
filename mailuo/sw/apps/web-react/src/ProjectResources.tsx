import {useState} from 'react';

type Collection={
  label:string;
  entries:readonly {id:string;label:string}[];
  select:(id:string)=>void;
};

/** The counts and the rows come from the same project collection. Opening a
 * record is a command, so it shares the mode transition and draft checks. */
export function ProjectResources({groups,disabled}:{groups:readonly Collection[];disabled:boolean}){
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
