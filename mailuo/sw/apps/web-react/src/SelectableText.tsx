import {useLayoutEffect,type RefObject,type TextareaHTMLAttributes} from 'react';

type Props=Pick<TextareaHTMLAttributes<HTMLTextAreaElement>,
  'aria-label'|'className'|'rows'|'disabled'|'onSelect'|'onScroll'>&{
    input:RefObject<HTMLTextAreaElement|null>;value:string;
  };

/** Chromium does not move the caret with arrow keys in native read-only
 * textareas. Support mouse, keyboard and copy while keeping the original
 * string authoritative even for non-cancelable input methods. */
export function SelectableText({input,value,...props}:Props){
  useLayoutEffect(()=>{
    const element=input.current;if(!element)return;
    const prevent=(event:Event)=>event.preventDefault();
    element.addEventListener('beforeinput',prevent);
    return ()=>element.removeEventListener('beforeinput',prevent);
  },[input]);
  return <textarea {...props} ref={input} aria-readonly="true" spellCheck={false}
    value={value} onChange={()=>{}} onPaste={event=>event.preventDefault()}
    onCut={event=>event.preventDefault()} onDrop={event=>event.preventDefault()}/>;
}
