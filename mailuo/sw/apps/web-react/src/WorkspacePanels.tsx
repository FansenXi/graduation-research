import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {WorkbenchMenu} from './WorkbenchMenu';
import {defaultLayout,readEditorLayout,writeEditorLayout,type EditorLayout} from './pinned-window-storage';
import {useFloatingFrame,type Frame} from './useFloatingFrame';
import type {WritingWindow} from './useWritingWindows';
import './workspace-panels.css';

export function PinIcon(){
  return <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M9 3l8 8m-7-7L6 9l-3 1 7 7 1-3 5-4M7 13l-5 5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>;
}

export function EditorShelf({windows,visible,selection,title,follow,reveal}:{
  windows:readonly WritingWindow[];visible?:WritingWindow;selection:string;title:(item:WritingWindow)=>string;
  follow:()=>void;reveal:(item:WritingWindow)=>void;
}){
  const shelf=useRef<HTMLDivElement>(null);
  // Opening a window from the menu can select an offscreen tab. Only scroll
  // this strip, without moving the canvas or stealing the writer's focus.
  useLayoutEffect(()=>{
    const strip=shelf.current,active=strip?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if(!strip||!active)return;
    const row=strip.getBoundingClientRect(),tab=active.getBoundingClientRect();
    if(tab.left<row.left)strip.scrollLeft+=tab.left-row.left;
    else if(tab.right>row.right)strip.scrollLeft+=tab.right-row.right;
  },[visible?.id,windows.length]);
  return <div className="editor-shelf" role="group" aria-label="锁定窗口">
    <button type="button" aria-pressed={!visible} onClick={follow} title={selection||undefined}>
      当前选择{selection&&<span> · {selection}</span>}</button>
    <div ref={shelf} className="editor-tabs">{windows.map(item=>{
      const name=title(item);
      return <button type="button" key={item.id} aria-pressed={item===visible}
        aria-label={'显示锁定窗口 · '+name} title={'固定窗口 · '+name} onClick={()=>reveal(item)}>
        <PinIcon/>{item.dirty&&<span className="pinned-modified" aria-label="未保存的修改"/>}<span>{name}</span></button>;
    })}</div>
  </div>;
}

export type PanelPlace='docked'|'hidden'|'floating';
// Only explicit moves and completed drags change preferences. A modal editor,
// reading mode or a temporarily hidden inspector never replaces the author's layout.
export function useEditorLayout(){
  const [state,set]=useState<{session?:string;layout:EditorLayout;changed?:boolean}>(()=>({layout:defaultLayout(window.innerWidth)}));
  useEffect(()=>{
    if(state.session&&state.changed)writeEditorLayout(state.session,state.layout);
  },[state]);
  function side(key:keyof EditorLayout){
    function change(delta:Partial<EditorLayout[typeof key]>){
      set(previous=>({...previous,changed:true,layout:{...previous.layout,[key]:{...previous.layout[key],...delta}}}));
    }
    return {...state.layout[key],move:(place:PanelPlace)=>change({place}),onFrame:(frame:Frame)=>change({frame})};
  }
  return {
    hierarchy:side('hierarchy'),inspector:side('inspector'),
    restore:(session?:string)=>set({session,layout:readEditorLayout(session,window.innerWidth)}),
    reset:()=>set(previous=>({session:previous.session,layout:defaultLayout(window.innerWidth),changed:true})),
  };
}

type Panel={
  name:string;side:'left'|'right';place:PanelPlace;
  move:(place:PanelPlace)=>void;canHide:boolean;frame?:Frame;onFrame:(frame:Frame)=>void;
};
export function useWorkspacePanel(panel:Panel,front:boolean,raise:()=>void){
  const ref=useRef<HTMLElement>(null),floating=panel.place==='floating';
  const {handle,grip}=useFloatingFrame(ref,floating,panel.side==='left'?0:1,()=>panel.move('docked'),panel.side,1,panel.frame,panel.onFrame);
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
