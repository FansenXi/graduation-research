import './reading-toolbar.css';

// Pair the two views of the same stack, with the same three levels seen
// from different directions. Switching cameras keeps the current subject.
export function ReadingAngles({scope,onChange}:{
  scope:string;onChange:(mode:'pyramid'|'overhead')=>void;
}){
  return <div className="reading-angles" role="group" aria-label="观察视角">
    <button type="button" aria-pressed={scope==='pyramid'} onClick={()=>onChange('pyramid')}>
      <svg viewBox="0 0 24 20" aria-hidden="true">
        <path d="M10 3h4M6 9h12M2 16h20"/>
        <path opacity=".5" d="m10 3-8 13M14 3l8 13"/>
      </svg>逐层展开
    </button>
    <button type="button" aria-pressed={scope==='overhead'} onClick={()=>onChange('overhead')}>
      <svg viewBox="0 0 24 20" aria-hidden="true">
        <rect x="2" y="2" width="20" height="16" rx="3" opacity=".55"/>
        <rect x="6" y="5" width="12" height="10" rx="2"/>
        <circle cx="12" cy="10" r="1.7" fill="currentColor" stroke="none"/>
      </svg>俯视
    </button>
  </div>;
}

type StepDestination={renderId?:string;label:string;prefix:string};

export function ReadingStep({direction,destination,disabled,onHighlight,onTravel}:{
  direction:'enter'|'exit';
  destination?:StepDestination;
  disabled:boolean;
  onHighlight:(renderId?:string)=>void;
  onTravel:()=>void;
}){
  const inward=direction==='enter';
  const action=inward?'向下读':'向上读';
  const preview=()=>{if(!disabled)onHighlight(destination?.renderId);};
  const leave=()=>onHighlight(undefined);
  return <button type="button" disabled={disabled} className="reading-step"
    aria-label={action} aria-description={destination?.label} title={destination?.label}
    onPointerEnter={preview} onPointerLeave={leave} onFocus={preview} onBlur={leave} onClick={onTravel}>
    <span aria-hidden="true">{inward?'↓':'↑'}</span>{action}
    {destination&&<span className="reading-step-target">{destination.label.slice(destination.prefix.length)}</span>}
  </button>;
}
