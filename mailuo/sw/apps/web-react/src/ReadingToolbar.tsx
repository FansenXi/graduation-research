import './reading-toolbar.css';

export function ReadingViewIcon(){
  return <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M10 1.5V10M6.5 6.5 10 10l3.5-3.5"/>
    <path d="M5 9 1.5 11 10 15 18.5 11 15 9M1.5 14.5 10 18.5 18.5 14.5"/>
  </svg>;
}

type StepDestination={renderId:string;label:string;prefix:string};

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
