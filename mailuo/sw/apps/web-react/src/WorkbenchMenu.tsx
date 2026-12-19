import {useId,useLayoutEffect,useRef,useState,type KeyboardEvent,type ReactNode} from 'react';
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

const controls='button:not(:disabled),input:not(:disabled),select:not(:disabled),summary';
function focusItem(panel:HTMLElement,last=false){
  const items=panel.querySelectorAll<HTMLElement>(controls);
  items[last?items.length-1:0]?.focus();
}

/** A disclosure of native controls. The popup sits outside scrollable toolbars
 * and floating panels. Expensive project lists are built only when opened. */
export function WorkbenchMenu({name,label,disabled,active,children}:Props){
  const [open,setOpen]=useState(false);
  const id=useId(),anchor=useRef<HTMLButtonElement>(null);
  const visible=open&&!disabled;
  const panel=useDismissiblePopup<HTMLDivElement>(visible,()=>setOpen(false),anchor,'menu');
  const last=useRef(false);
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
    focusItem(popup,last.current);
    last.current=false;
    window.addEventListener('resize',position);
    const strip=trigger.parentElement;
    strip?.addEventListener('scroll',position);
    return ()=>{
      window.removeEventListener('resize',position);
      strip?.removeEventListener('scroll',position);
    };
  },[disabled,visible,panel]);

  function onKey(e:KeyboardEvent<HTMLDivElement>){
    if(e.nativeEvent.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey)return;
    const target=e.target;
    if(!(target instanceof HTMLElement))return;
    if(e.key==='Tab'){
      // The popup is portalled to the end of the document. Resume the
      // natural tab order at the button that opened it.
      anchor.current?.focus({preventScroll:true});
      setOpen(false);
      return;
    }
    if(target instanceof HTMLInputElement&&['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    const items=Array.from(e.currentTarget.querySelectorAll<HTMLElement>(controls));
    const current=items.indexOf(target);
    const next=e.key==='ArrowDown'?current+1:e.key==='ArrowUp'?current-1:
      e.key==='Home'?0:e.key==='End'?items.length-1:undefined;
    if(next===undefined||!items.length)return;
    e.preventDefault();e.stopPropagation();
    const item=items[(next+items.length)%items.length]!;
    item.focus({preventScroll:true});item.scrollIntoView({block:'nearest'});
  }
  return <>
    <button type="button" className="workbench-menu-toggle" ref={anchor} aria-expanded={visible}
      data-active={active||undefined} aria-controls={visible?id:undefined} disabled={disabled}
      onClick={()=>setOpen(!open)}
      onKeyDown={e=>{
        if(e.key!=='ArrowDown'&&e.key!=='ArrowUp'||e.altKey||e.metaKey||e.ctrlKey)return;
        e.preventDefault();e.stopPropagation();
        if(visible&&panel.current)focusItem(panel.current,e.key==='ArrowUp');
        else{last.current=e.key==='ArrowUp';setOpen(true);}
      }}>{name}</button>
    {visible&&createPortal(<div className="workbench-menu" id={id} ref={panel} role="group"
      aria-label={label??name+'菜单'} onKeyDown={onKey} onClick={e=>{
        if(e.target instanceof Element&&e.target.closest('button:enabled')&&!e.defaultPrevented)setOpen(false);
      }}>{children()}</div>,document.body)}
  </>;
}
