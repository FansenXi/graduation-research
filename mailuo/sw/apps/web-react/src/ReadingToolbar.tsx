import './reading-toolbar.css';

// Pair the two views of the same stack, with the same three levels seen
// from different directions. Switching cameras keeps the current subject.
export function ReadingAngles({scope,onChange}:{
  scope:string;onChange:(mode:'pyramid'|'overhead')=>void;
}){
  return <div className="reading-angles" role="group" aria-label="观察视角">
    <button type="button" title="从侧面看各层，沿对应关系向下读" aria-pressed={scope==='pyramid'} onClick={()=>onChange('pyramid')}>
      <svg viewBox="0 0 24 20" aria-hidden="true">
        <path d="M10 3h4M6 9h12M2 16h20"/>
        <path opacity=".5" d="m10 3-8 13M14 3l8 13"/>
      </svg>逐层展开
    </button>
    <button type="button" title="从上往下看，当前层最清晰" aria-pressed={scope==='overhead'} onClick={()=>onChange('overhead')}>
      <svg viewBox="0 0 24 20" aria-hidden="true">
        <rect x="2" y="2" width="20" height="16" rx="3" opacity=".55"/>
        <rect x="6" y="5" width="12" height="10" rx="2"/>
        <circle cx="12" cy="10" r="1.7" fill="currentColor" stroke="none"/>
      </svg>俯视
    </button>
  </div>;
}

export function ReadingRange({scope,total,onChange}:{
  scope:string;total:number;onChange:(mode:'focus'|'all')=>void;
}){
  const limited=scope==='layer'||scope==='focus';
  return <div className="reading-range">
    <button type="button" aria-pressed={scope==='focus'} title="只看当前对象与直接关联" onClick={()=>onChange('focus')}>
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <path d="M2 6V2h4m6 0h4v4m0 6v4h-4M6 16H2v-4"/>
        <circle cx="9" cy="9" r="2.5" fill="currentColor"/>
      </svg>聚焦
    </button>
    <button type="button" aria-pressed={scope==='all'} aria-label="全图"
      aria-description={limited?`整张图共有 ${total} 个节点`:undefined} title={limited?'显示所有图层':'分层总览'} onClick={()=>onChange('all')}>
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <path d="M2 6V2h4m6 0h4v4m0 6v4h-4M6 16H2v-4"/>
        <circle cx="6" cy="6" r="1"/><circle cx="12" cy="6" r="1"/>
        <circle cx="6" cy="12" r="1"/><circle cx="12" cy="12" r="1"/>
      </svg>全图{limited&&<span className="reading-total" aria-hidden="true">{total}</span>}
    </button>
  </div>;
}

type StepDestination={renderId?:string;label:string;prefix:string;context?:string};

function Target({destination}:{destination:StepDestination}){
  const {label,prefix,context}=destination;
  return <span className="reading-step-target">
    {context&&<><span>{context}</span>›</>}
    <span>{label.slice(prefix.length)}</span>
  </span>;
}

export function ReadingReturn({destination,onTravel,onCanvas}:{destination?:StepDestination;onTravel:()=>void;onCanvas?:boolean}){
  return <button type="button" className={onCanvas?'reading-step':'record-return'} aria-label="返回上一视点"
    aria-description={destination?.label} title={destination?.label} onClick={onTravel}>
    <span className="return-arrow" aria-hidden="true">←</span>返回
    {destination&&<Target destination={destination}/>}
  </button>;
}

export function ReadingStep({direction,destination,sharedTarget,disabled,onHighlight,onTravel}:{
  direction:'enter'|'exit';
  destination?:StepDestination;
  sharedTarget?:boolean;
  disabled:boolean;
  onHighlight:(renderId?:string)=>void;
  onTravel:()=>void;
}){
  const inward=direction==='enter';
  const action=inward?'向下读':'沿来路返回';
  const preview=()=>{if(!disabled)onHighlight(destination?.renderId);};
  const leave=()=>onHighlight(undefined);
  return <button type="button" disabled={disabled} className="reading-step"
    aria-label={action} aria-description={destination?.label} title={destination?.label}
    onPointerEnter={preview} onPointerLeave={leave} onFocus={preview} onBlur={leave} onClick={onTravel}>
    <span aria-hidden="true">{inward?'↓':'↩'}</span>{inward?action:sharedTarget?'返回原视点':'返回'}
    {destination&&!sharedTarget&&<Target destination={destination}/>}
  </button>;
}
