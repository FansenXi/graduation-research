import {useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {useDismissiblePopup} from './use-dismissible-popup';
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
  const [open,setOpen]=useState(false);
  const anchor=useRef<HTMLButtonElement>(null);
  const menu=useDismissiblePopup<HTMLDivElement>(open,()=>setOpen(false),anchor);
  return <>
    <button type="button" ref={anchor} className="window-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>窗口</button>
    {open&&createPortal(<div ref={menu} className="window-menu" role="group" aria-label="窗口布局">
      {pin&&<button type="button" className="window-item" onClick={()=>{setOpen(false);pin.open();}}>
        <span>固定窗口 · {pin.label}</span></button>}
      {panels.map(panel=><div key={panel.side} role="group" aria-label={panel.name+'面板布局'}>
        <strong>{panel.name}</strong>
        {(['docked','floating','hidden'] as const).map(place=>
          <button type="button" key={place} aria-pressed={panel.place===place} disabled={place==='hidden'&&!panel.canHide}
            onClick={()=>{panel.move(place);setOpen(false);}}>
            {place==='docked'?panel.side==='left'?'停靠左侧':'停靠右侧':place==='floating'?'浮动':'关闭'}
          </button>)}
      </div>)}
      {windows.map(item=><button type="button" className="window-item" key={item.id}
        onClick={()=>{reveal(item);setOpen(false);}}>
        <span>{item.dirty?'● ':''}{title(item)}</span>
        <small>{item.placement==='folded'?'已收起':item.placement==='docked'?'右侧':'浮窗'}</small>
      </button>)}
      <button type="button" onClick={()=>{reset();setOpen(false);}}>恢复默认布局</button>
    </div>,document.body)}
  </>;
}
