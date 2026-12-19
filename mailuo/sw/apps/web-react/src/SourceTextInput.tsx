import {useRef} from 'react';
import {insertSourceText,reconcileSourceText,sourceTextDisplayLength} from './source-text-draft';

export type SourceFileState={name:string;loading:boolean};

/** The chosen file is read once into a draft. It is never an attachment. */
export function SourceTextInput({file,text,disabled,onPick,onEdit}:{
  file?:SourceFileState;text:string;disabled:boolean;onPick:(file:File)=>void;onEdit:(text:string)=>void;
}){
  const picker=useRef<HTMLInputElement>(null);
  return <>
    <div className="source-text-picker">
      <input ref={picker} type="file" accept=".txt,.md" aria-label="选择文本文件" hidden disabled={disabled}
        onChange={event=>{
          const input=event.currentTarget,chosen=input.files?.[0];
          input.value=''; // Choosing the same file again should start a fresh read.
          if(chosen)onPick(chosen);
        }}/>
      {file&&!file.loading?<strong>待添加</strong>:
        <button type="button" disabled={disabled||!!text} onClick={()=>picker.current?.click()}>选择文本文件</button>}
      <span aria-live="polite" title={file?.name}>{file?.loading?'正在读取 '+file.name:
        file?.name||(text?'清空正文后可选文件':'TXT / Markdown')}</span>
    </div>
    <label className="field">正文<textarea aria-label="正文" rows={6} value={text} disabled={disabled}
      onChange={event=>onEdit(reconcileSourceText(text,event.target.value))}
      onPaste={event=>{
        const pasted=event.clipboardData.getData('text/plain');if(!pasted)return;event.preventDefault();
        const input=event.currentTarget,start=input.selectionStart,end=input.selectionEnd;
        const value=insertSourceText(text,start,end,pasted);
        onEdit(value);
        requestAnimationFrame(()=>{
          if(input.isConnected&&input.ownerDocument.activeElement===input&&input.value===value.replace(/\r\n?/g,'\n')){
            const caret=start+sourceTextDisplayLength(pasted);input.setSelectionRange(caret,caret);
          }
        });
      }}/>
    </label>
  </>;
}
