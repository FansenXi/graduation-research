import {useState} from 'react';

export type ShelfEntry = {id:string; label:string};
export type ShelfCollection = {label:string; entries:readonly ShelfEntry[]; select:(id:string)=>void};

export function ProjectShelf({collections,disabled}:{collections:readonly ShelfCollection[];disabled:boolean}) {
  const [open,setOpen]=useState<string>();
  const selected=collections.find(group=>group.label===open);
  return <section className="project-shelf" aria-label="项目资源">
    <nav aria-label="资源分类"><strong>项目资源</strong>
      {collections.map(group=><button type="button" key={group.label} aria-expanded={open===group.label}
        onClick={()=>setOpen(open===group.label?undefined:group.label)}>
        {group.label}<span>{group.entries.length}</span></button>)}
    </nav>
    {selected&&<div className="shelf-entries" role="region" aria-label={selected.label}>
      {selected.entries.length?selected.entries.map(entry=><button key={entry.id} disabled={disabled}
        onClick={()=>selected.select(entry.id)}>{entry.label}</button>):<p>暂无{selected.label}</p>}
    </div>}
  </section>;
}
