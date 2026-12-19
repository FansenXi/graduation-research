import {useRef} from 'react';
import {WorkbenchMenu} from './WorkbenchMenu';
import {useFloatingFrame} from './useFloatingFrame';
import type {WritingWindow} from './useWritingWindows';
import './workspace-panels.css';

export type PanelPlace='docked'|'hidden'|'floating';
type Panel={
  name:string;side:'left'|'right';place:PanelPlace;
  move:(place:PanelPlace)=>void;canHide:boolean;
};
export function useWorkspacePanel(panel:Panel,front:boolean,raise:()=>void){
  const ref=useRef<HTMLElement>(null),floating=panel.place==='floating';
  const {handle,grip}=useFloatingFrame(ref,floating,panel.side==='left'?0:1,()=>panel.move('docked'),panel.side);
  const dock=panel.side==='left'?'停靠左侧':'停靠右侧';
  return {
    panel:{...panel,move:(place:PanelPlace)=>{panel.move(place);if(place==='floating')raise();}},
    props:{ref,'data-placement':panel.place,'data-side':panel.side,style:floating?{zIndex:front?38:21}:undefined,
      onPointerDownCapture:floating?raise:undefined,onFocusCapture:floating?raise:undefined},
    handle:floating&&<div {...handle}>
      <strong>{panel.name}</strong>
      <button type="button" onClick={()=>panel.move('docked')}>{dock}</button>
      {panel.canHide&&<button type="button" aria-label={'关闭'+panel.name+'面板'} onClick={()=>panel.move('hidden')}>×</button>}
    </div>,grip
  };
}

export function WindowMenu({panels,windows,title,reveal,reset,pin}:{
  pin?:{label:string;open:()=>void}|undefined;
  panels:Panel[];windows:WritingWindow[];title:(item:WritingWindow)=>string;
  reveal:(item:WritingWindow)=>void;reset:()=>void;
}){
  return <WorkbenchMenu name="窗口" label="窗口布局">{()=>
    <div className="window-menu">
      {pin&&<button type="button" className="window-item" onClick={pin.open}>
        <span>固定窗口 · {pin.label}</span></button>}
      {panels.map(panel=><div key={panel.side} role="group" aria-label={panel.name+'面板布局'}>
        <strong>{panel.name}</strong>
        {(['docked','floating','hidden'] as const).map(place=>
          <button type="button" key={place} aria-pressed={panel.place===place} disabled={place==='hidden'&&!panel.canHide}
            onClick={()=>{panel.move(place);}}>
            {place==='docked'?panel.side==='left'?'停靠左侧':'停靠右侧':place==='floating'?'浮动':'关闭'}
          </button>)}
      </div>)}
      {windows.map(item=><button type="button" className="window-item" key={item.id}
        onClick={()=>{reveal(item);}}>
        <span>{item.dirty?'● ':''}{title(item)}</span>
        <small>{item.placement==='folded'?'已收起':item.placement==='docked'?'右侧':'浮窗'}</small>
      </button>)}
      <button type="button" onClick={reset}>恢复默认布局</button>
    </div>}
  </WorkbenchMenu>;
}
