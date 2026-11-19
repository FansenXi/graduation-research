import type {ViewDefinition,ID} from '../../core-model/src/index.js';
export interface ViewRevision {revision:number;op:string;ids:ID[];}
export type ViewOp=|{type:'position.set';id:ID;x:number;y:number}|{type:'position.remove';id:ID}|{type:'view.setting';key:string;value:unknown};
export interface ViewSession {format:'mailuo-view-session';version:1;current:ViewDefinition;past:ViewDefinition[];future:ViewDefinition[];history:ViewRevision[];revision:number;}
const copy=<T>(value:T)=>structuredClone(value);
/** View edits are not historical record edits; own undo stack and revision clock. */
export class ViewEditor {
  private current:ViewDefinition;private past:ViewDefinition[]=[];private future:ViewDefinition[]=[];
  readonly history:ViewRevision[]=[];private revision=0;
  constructor(view:ViewDefinition){this.current=copy(view);this.validate(this.current);}
  private validate(view:ViewDefinition){
    if(typeof view?.id!=='string'||!view.id.trim()||!view.positions||typeof view.positions!=='object'||Array.isArray(view.positions))throw Error('invalid view');
    for(const [id,p] of Object.entries(view.positions))if(!id||!p||!Number.isFinite(p.x)||!Number.isFinite(p.y))throw Error(`invalid position ${id}`);
  }
  get view(){return copy(this.current);}
  get canUndo(){return !!this.past.length;}
  get canRedo(){return !!this.future.length;}
  transact(ops:ViewOp[]){
    if(!ops.length)throw Error('empty view transaction');
    const next=copy(this.current),ids:ID[]=[];
    for(const op of ops){
      if(op.type==='position.set'){next.positions[op.id]={x:op.x,y:op.y};ids.push(op.id);}
      else if(op.type==='position.remove'){delete next.positions[op.id];ids.push(op.id);}
      else {if(['id','positions'].includes(op.key))throw Error('reserved view setting');next[op.key]=copy(op.value);ids.push(op.key);}
    }
    this.validate(next);this.past.push(this.current);this.current=next;this.future=[];this.revision++;
    this.history.push({revision:this.revision,op:ops.map(o=>o.type).join(','),ids});
  }
  undo(){const prior=this.past.pop();if(!prior)return false;this.future.push(this.current);this.current=prior;return true;}
  redo(){const next=this.future.pop();if(!next)return false;this.past.push(this.current);this.current=next;return true;}
  exportSession():ViewSession{return {format:'mailuo-view-session',version:1,current:this.view,past:copy(this.past),future:copy(this.future),history:copy(this.history),revision:this.revision};}
  static restoreSession(session:ViewSession){
    if(session.format!=='mailuo-view-session'||session.version!==1)throw Error('unsupported view session');
    const editor=new ViewEditor(session.current);
    for(const view of [...session.past,...session.future])editor.validate(view);
    editor.past=copy(session.past);editor.future=copy(session.future);editor.revision=session.revision;editor.history.push(...copy(session.history));return editor;
  }
}
