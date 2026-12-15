import './reading-history-entry.css';

type HistoryEntryProps={
  index:number;
  label:string;
  view:string;
  layer:string;
  onReturn:()=>void;
};

export function ReadingHistoryEntry({index,label,view,layer,onReturn}:HistoryEntryProps){
  const location=[view,layer].filter(Boolean).join(' · ');
  return <button type="button" className="reading-history-entry" onClick={onReturn}>
    <small>{index}</small>
    <span>{label}{location&&<small>{location}</small>}</span>
  </button>;
}
