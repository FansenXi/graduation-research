/** Canvas commands never override text entry, modified keys or IME composition. */
export function canvasEditShortcut(event:{key:string;repeat:boolean;isComposing:boolean;keyCode:number;altKey:boolean;ctrlKey:boolean;metaKey:boolean;shiftKey:boolean}):'rename'|'remove'|undefined{
  if(event.repeat||event.isComposing||event.keyCode===229||event.altKey||event.ctrlKey||event.metaKey||event.shiftKey)return;
  if(event.key==='F2')return 'rename';
  if(event.key==='Delete'||event.key==='Backspace')return 'remove';
}
