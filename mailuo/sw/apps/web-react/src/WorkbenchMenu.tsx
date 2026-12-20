import {useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode,type RefObject} from 'react';
import {createPortal} from 'react-dom';
import {useDismissiblePopup} from './use-dismissible-popup';
import './workbench-menus.css';

type Props={
  name:string;
  label?:string;
  active?:boolean;
  disabled?:boolean;
  children:()=>ReactNode;
};

// The file panel also contains collapsed details, picker inputs and a close
// button. Leave those controls in their natural tab order, out of arrow travel.
function itemsIn(panel:HTMLElement){
  return Array.from(panel.querySelectorAll<HTMLElement>(
    'button:enabled:not(.popup-close),input:enabled:not([type=file]),select:enabled,summary'
  )).filter(el=>el.getClientRects().length>0);
}
function focusEdge(panel:HTMLElement,last:boolean){
  const items=itemsIn(panel);
  (items[last?items.length-1:0]??panel).focus({preventScroll:true});
}

function adjacent(anchor:HTMLButtonElement,key:string){
  const buttons=Array.from(anchor.parentElement?.querySelectorAll<HTMLButtonElement>(':scope > button:enabled')??[]);
  if(buttons.length<2)return;
  const delta=key==='ArrowRight'?1:-1;
  return buttons[(buttons.indexOf(anchor)+buttons.length+delta)%buttons.length];
}

/** Both the file panel and the transient menus support arrow navigation.
 * Avoid taking focus when the file panel opens automatically after a save. */
export function useMenuKeys(open:boolean,setOpen:(value:boolean)=>void,
  anchor:RefObject<HTMLButtonElement|null>,panel:RefObject<HTMLElement|null>,portalled=false){
  const edge=useRef<'first'|'last'|undefined>(undefined);
  useLayoutEffect(()=>{
    if(open&&panel.current&&(portalled||edge.current))focusEdge(panel.current,edge.current==='last');
    edge.current=undefined;
  },[open,panel,portalled]);

  function toggle(keyboard:boolean){
    if(!open&&keyboard)edge.current='first';
    setOpen(!open);
  }
  function onKey(e:KeyboardEvent<HTMLElement>){
    if(e.nativeEvent.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey||!anchor.current)return;
    const target=e.target;
    if(!(target instanceof HTMLElement))return;
    const trigger=target===anchor.current;
    if(!trigger&&e.key==='Tab'&&portalled){
      // The portal is at the end of the document. Resume the natural tab
      // order from the button in the toolbar, in either direction.
      anchor.current.focus({preventScroll:true});
      setOpen(false);
      return;
    }
    if(target instanceof HTMLSelectElement||target instanceof HTMLTextAreaElement||
      target instanceof HTMLInputElement&&!['ArrowDown','ArrowUp'].includes(e.key))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      const next=adjacent(anchor.current,e.key);
      if(!next)return;
      e.preventDefault();e.stopPropagation();
      next.focus();
      if(open)next.click();
      return;
    }
    if(trigger){
      if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return;
      e.preventDefault();e.stopPropagation();
      if(open&&panel.current)focusEdge(panel.current,e.key==='ArrowUp');
      else{edge.current=e.key==='ArrowUp'?'last':'first';setOpen(true);}
      return;
    }
    if(!open||!panel.current||!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
    const items=itemsIn(panel.current);
    if(!items.length)return;
    const current=items.indexOf(target);
    const next=e.key==='ArrowDown'?current+1:e.key==='ArrowUp'?current-1:e.key==='Home'?0:items.length-1;
    e.preventDefault();e.stopPropagation();
    const item=items[(next+items.length)%items.length]!;
    item.focus({preventScroll:true});item.scrollIntoView({block:'nearest'});
  }
  return {toggle,onKey};
}

/** A disclosure of native controls. Render outside the scrollable toolbar.
 * Project lists are built only when the user opens their menu. */
export function WorkbenchMenu({name,label,disabled,active,children}:Props){
  const [open,setOpen]=useState(false);
  const id=useId(),anchor=useRef<HTMLButtonElement>(null);
  const visible=open&&!disabled;
  const panel=useDismissiblePopup<HTMLDivElement>(visible,()=>setOpen(false),anchor,'menu');
  useLayoutEffect(()=>{
    if(disabled)setOpen(false);
    const popup=panel.current,trigger=anchor.current;
    if(!popup||!trigger||!visible)return;
    const position=()=>{
      const rect=trigger.getBoundingClientRect();
      popup.style.left=Math.max(6,Math.min(rect.left,innerWidth-popup.offsetWidth-6))+'px';
      popup.style.top=Math.round(rect.bottom+5)+'px';
    };
    position();
    window.addEventListener('resize',position);
    const strip=trigger.parentElement;
    strip?.addEventListener('scroll',position);
    return ()=>{
      window.removeEventListener('resize',position);
      strip?.removeEventListener('scroll',position);
    };
  },[disabled,visible,panel]);
  const keys=useMenuKeys(visible,setOpen,anchor,panel,true);
  return <>
    <button type="button" className="workbench-menu-toggle" ref={anchor} aria-expanded={visible}
      data-active={active||undefined} aria-controls={visible?id:undefined} disabled={disabled}
      onClick={event=>keys.toggle(event.detail===0)} onKeyDown={keys.onKey}>{name}</button>
    {visible&&createPortal(<div className="workbench-menu" id={id} ref={panel} role="group" tabIndex={-1}
      aria-label={label??name+'菜单'} onKeyDown={keys.onKey} onClick={e=>{
        if(e.target instanceof Element&&e.target.closest('button:enabled')&&!e.defaultPrevented)setOpen(false);
      }}>{children()}</div>,document.body)}
  </>;
}
