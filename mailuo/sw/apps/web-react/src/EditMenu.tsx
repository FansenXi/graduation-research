import {WorkbenchMenu} from './WorkbenchMenu';
import {useEditPending} from './EditButton';
import type {EditActivity} from './edit-activity';
import type {CanvasEdits} from './canvas-edit-shortcuts';

type Props={
  branch:EditActivity;
  layer:EditActivity;
  commands:CanvasEdits;
  history:Record<'undo'|'redo',boolean>;
  onHistory:(direction:'undo'|'redo')=>void;
  focusCanvas:()=>void;
  copies:number;
  selected:number;
  pasteLabel:string;
  layerName?:string;
  layerCount:()=>number;
};

const mac=typeof navigator!=='undefined'&&/Mac|iPhone|iPad/.test(navigator.platform);
const mod=mac?'⌘':'Ctrl+';

/** The menu is a second presentation of the active canvas and history commands.
 * Its lifetime must not own an operation, the clipboard or a pending request. */
export function EditMenu(props:Props){
  return <WorkbenchMenu name="编辑">{()=><EditItems {...props}/>}</WorkbenchMenu>;
}

function EditItems({commands,history,branch,layer,focusCanvas,onHistory,copies,selected,pasteLabel,layerName,layerCount}:Props){
  const count=layerCount();
  const branchPending=useEditPending(branch),layerPending=useEditPending(layer);
  function action(name:string,key:string,run:(()=>void)|undefined,count?:number,detail?:string){
    return <button type="button" disabled={!run||branchPending||layerPending} aria-label={name}
      title={detail?name+' · '+detail:undefined} onClick={()=>{
        if(!run||branch.pending()||layer.pending())return;
        focusCanvas();
        run();
      }}>
      <span>{name}{detail&&<span className="edit-detail"> · {detail}</span>}</span>
      {!!count&&count>1&&<span className="edit-count">×{count}</span>}
      {key&&<kbd>{key}</kbd>}
    </button>;
  }
  return <div className="edit-menu">
    {action('撤销',mod+'Z',history.undo?()=>onHistory('undo'):undefined)}
    {action('重做',mac?'⇧⌘Z':'Ctrl+Y',history.redo?()=>onHistory('redo'):undefined)}
    <hr/>
    {action('剪切显示',mod+'X',commands.cut,selected)}
    {action('复制副本',mod+'C',commands.duplicate,copies)}
    {action('复制引用','',commands.reference,copies)}
    {action(pasteLabel,mod+'V',commands.paste)}
    <hr/>
    {action('重命名','F2',commands.rename)}
    {action('移除选中显示',mac?'⌫':'Del',commands.remove,selected)}
    <hr/>
    {action('全选本层节点',mod+'A',count?commands.selectLayer:undefined,count,layerName)}
  </div>;
}
