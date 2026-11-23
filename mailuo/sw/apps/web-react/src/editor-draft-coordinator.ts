/** Identifies the editor state which an interaction would replace. */
export type EditorDraftOwner =
  | {kind:'record';session:string;recordId?:string}
  | {kind:'position';session:string;viewId:string;displayId?:string;recordId:string}
  | {kind:'context';session:string;contextId?:string}
  | {kind:'other';session:string};

export type EditorDraftIntent = 'target'|'view'|'mode'|'reload'|'close'|'project';

/** Pure policy: only an actual unsaved change can require a discard decision. */
export function draftNeedsDecision(owner:EditorDraftOwner|undefined,dirty:boolean,intent:EditorDraftIntent):boolean {
  return !!owner&&dirty&&['target','view','mode','reload','close','project'].includes(intent);
}
