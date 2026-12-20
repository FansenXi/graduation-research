/** Only resolve a command here. The canvas owns focus, selection and availability. */
export function canvasEditShortcut(event:Pick<KeyboardEvent,'key'|'repeat'|'isComposing'|'keyCode'|'altKey'|'ctrlKey'|'metaKey'|'shiftKey'>){
  if(event.repeat||event.isComposing||event.keyCode===229||event.altKey||event.shiftKey)return;
  if(event.ctrlKey||event.metaKey){
    switch(event.key.toLowerCase()){
      case 'a':return 'selectLayer';
      case 'x':return 'cut';
      case 'c':return 'duplicate';
      case 'v':return 'paste';
    }
    return;
  }
  if(event.key==='F2')return 'rename';
  if(event.key==='Delete'||event.key==='Backspace')return 'remove';
  if(event.key==='Tab')return 'child';
  if(event.key==='Enter')return 'sibling';
}

export type CanvasEdit=NonNullable<ReturnType<typeof canvasEditShortcut>>|'reference';
export type CanvasEdits=Record<CanvasEdit,(()=>void)|undefined>;
