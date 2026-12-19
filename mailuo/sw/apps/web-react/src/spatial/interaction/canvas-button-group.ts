// Each overlay gets one Tab stop. Use the placement pass for visibility, so
// an idle canvas never needs a DOM scan or a second round of layout reads.
export function canvasButtonGroup(root:HTMLElement,selector:string){
  let current:HTMLButtonElement|undefined;
  let first:HTMLButtonElement|undefined,preferred:HTMLButtonElement|undefined;
  let retained=false;
  function select(button?:HTMLButtonElement){
    if(current===button)return;
    if(current)current.tabIndex=-1;
    if(button)button.tabIndex=0;
    current=button;
  }
  function isItem(target:EventTarget|null):target is HTMLButtonElement{
    return target instanceof HTMLButtonElement&&target.matches(selector);
  }
  function onFocus(event:FocusEvent){
    if(isItem(event.target))select(event.target);
  }
  function onKey(event:KeyboardEvent){
    if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey||!isItem(event.target))return;
    const key=event.key;
    const delta=key==='ArrowRight'||key==='ArrowDown'?1:key==='ArrowLeft'||key==='ArrowUp'?-1:0;
    if(!delta&&key!=='Home'&&key!=='End')return;
    // DOM order is independent of hover, selection and collision priority.
    const items=Array.from(root.querySelectorAll<HTMLButtonElement>(selector))
      .filter(item=>!item.disabled&&!item.hidden&&item.style.display!=='none'&&item.style.visibility!=='hidden');
    const index=items.indexOf(event.target);
    if(index<0)return;
    event.preventDefault();
    event.stopPropagation();
    const next=key==='Home'?0:key==='End'?items.length-1:(index+delta+items.length)%items.length;
    items[next].focus({preventScroll:true});
  }
  root.addEventListener('focusin',onFocus);
  root.addEventListener('keydown',onKey);
  return {
    visible(item:HTMLButtonElement,priority:boolean){
      if(item===current)retained=true;
      first??=item;
      if(priority)preferred??=item;
    },
    commit(){
      if(!retained)select(preferred??first);
      retained=false;
      first=preferred=undefined;
    },
    dispose(){
      root.removeEventListener('focusin',onFocus);
      root.removeEventListener('keydown',onKey);
    }
  };
}
