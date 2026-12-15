import {useEffect,useState} from 'react';
import {useDismissiblePopup} from './use-dismissible-popup';

export type ShelfEntry = {id:string; label:string};
export type ShelfCollection = {label:string; count:number; entries:()=>readonly ShelfEntry[]; select:(id:string)=>void};

export function ProjectShelf({collections,disabled}:{collections:readonly ShelfCollection[];disabled:boolean}) {
  const [open,setOpen]=useState<string>();
  const selected=collections.find(group=>group.label===open);
  const entries=selected?.entries();
  const close=()=>setOpen(undefined);
  const popup=useDismissiblePopup<HTMLElement>(!!selected,close);
  useEffect(()=>{if(disabled)setOpen(undefined);},[disabled]);
  return <section className="project-shelf" aria-label="项目资源" ref={popup}>
    <nav aria-label="资源分类"><strong>项目资源</strong>
      {collections.map(group=><button type="button" key={group.label} aria-expanded={open===group.label}
        onClick={()=>setOpen(open===group.label?undefined:group.label)}>
        {group.label}<span>{group.count}</span></button>)}
      {selected&&<button type="button" className="popup-close" aria-label={`关闭${selected.label}`} onClick={close}>×</button>}
    </nav>
    {selected&&entries&&<div key={selected.label} className="shelf-entries" role="region" aria-label={selected.label}>
      {entries.length?entries.map(entry=><button key={entry.id} disabled={disabled}
        onClick={()=>selected.select(entry.id)}>{entry.label}</button>):<p>暂无{selected.label}</p>}
    </div>}
  </section>;
}
