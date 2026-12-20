import {useCallback,useRef,useState} from 'react';
import type {CanvasSelectionItem} from '../../../packages/view-engine/src/index.js';

/** The last occurrence is the active one. A record without a placement is
 * represented by a record-only item, never by the previous render ID. */
export function useCanvasSelection(){
  const [canvasSelection,publish]=useState<CanvasSelectionItem[]>([]);
  const canvasSelectionRef=useRef(canvasSelection);
  const replaceSelection=useCallback((items:CanvasSelectionItem[])=>{
    // A second command may run in the same React event before the next render.
    canvasSelectionRef.current=items;
    publish(items);
  },[]);
  const selectRecordId=useCallback((id:string)=>{
    if(id&&canvasSelectionRef.current.at(-1)?.recordId===id)return;
    replaceSelection(id?[{recordId:id}]:[]);
  },[replaceSelection]);
  const lead=canvasSelection.at(-1);
  return {canvasSelection,canvasSelectionRef,replaceSelection,selectRecordId,
    selected:lead?.recordId??'',selectedNodeRenderId:lead?.renderId};
}
