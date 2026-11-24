import type {GraphSnapshot} from '../../core-model/src/index.js';
import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {ViewEditor,type NodeDisplayMovePolicy} from '../../view-engine/src/index.js';
import {CutClipboardController,type CutPastePreview,type CutPasteTarget} from './cut-clipboard.js';
import type {PreparedHistoryAction,WorkspaceHistoryApi,WorkspaceSession,HistoryCommitResult} from './history-contract.js';
import {sameValue} from './value-equality.js';
import {digestHistoryRequest,inspectWorkspaceHistorySession} from './workspace-history.js';

type Context={sessionKey:string;session:WorkspaceSession};
type PreviewInput=Context&{targets:readonly CutPasteTarget[];policy?:NodeDisplayMovePolicy;requestId:string};
type Prepared={key:string;workspaceId:string;revision:number;workspace:WorkspaceSession['workspace'];generation:number;
  history:PreparedHistoryAction;stage:ReturnType<CutClipboardController['stagePaste']>;projectId:string;graph:GraphSnapshot;sourceView:ViewEditor};

/** Binds a cut mark to one opened project session and publishes a paste through unified history. */
export class CutPasteHistoryController {
  private readonly cutController=new CutClipboardController();
  private generation=0;
  private busy=false;
  private identity?:{key:string;workspaceId:string;projectId:string;viewId:string};
  private prepared=new WeakMap<object,Prepared>();
  constructor(private readonly history:WorkspaceHistoryApi){}
  get selection(){return this.cutController.selection;}
  private check(context:Context){
    if(!context.sessionKey?.trim()||!this.identity||context.sessionKey!==this.identity.key||
      context.session.workspaceId!==this.identity.workspaceId)throw Error('cut belongs to a different project session');
  }
  private async inputs(context:Context,viewId:string){
    const decoded=await decodeWorkspaceV3(JSON.stringify(context.session.workspace));
    const view=decoded.views.find(item=>item.id===viewId);
    if(!view)throw Error('cut view is unavailable');
    return {viewEditor:new ViewEditor(view),graph:decoded.editor.snapshot};
  }
  async cut(context:Context&{projectId:string;viewId:string;displayIds:readonly string[]}){
    if(this.busy)throw Error('cut operation is busy');
    if(!context.sessionKey?.trim()||!context.projectId?.trim()||!context.viewId?.trim())throw Error('project session and view are required');
    this.busy=true;
    try{
      const source=await this.inputs(context,context.viewId);
      const selected=this.cutController.cut({projectId:context.projectId,workspaceVersion:'0.5.3',...source,displayIds:context.displayIds});
      this.identity={key:context.sessionKey,workspaceId:context.session.workspaceId,projectId:context.projectId,viewId:context.viewId};
      this.generation++;return selected;
    }finally{this.busy=false;}
  }
  /** Close the paste plan while retaining the marked selection for another attempt. */
  cancelPaste(){if(this.busy)throw Error('cut operation is busy');this.generation++;}
  /** Explicitly discard the cut mark without editing the project. */
  cancel(){if(this.busy)throw Error('cut operation is busy');this.cutController.cancel();this.identity=undefined;this.generation++;}
  async preview(input:PreviewInput):Promise<CutPastePreview>{
    if(this.busy)throw Error('cut operation is busy');this.check(input);
    if(!input.requestId?.trim())throw Error('history request ID is required');
    this.busy=true;const generation=++this.generation;
    try{
      const identity=this.identity!,source=await this.inputs(input,identity.viewId);
      const common={projectId:identity.projectId,workspaceVersion:'0.5.3',...source};
      const result=this.cutController.previewPaste({...common,targets:input.targets,policy:input.policy});
      if(result.canCommit){
        const stage=this.cutController.stagePaste({...common,preview:result});
        const history=await this.history.prepareHistoryAction(input.session,{workspaceId:input.session.workspaceId,
          expectedRevision:input.session.revision,requestId:input.requestId,action:{kind:'edit',operations:[stage.command]}});
        this.prepared.set(result.token,{key:input.sessionKey,workspaceId:input.session.workspaceId,revision:input.session.revision,
          workspace:structuredClone(input.session.workspace),generation,history,stage,projectId:identity.projectId,graph:source.graph,sourceView:source.viewEditor});
      }
      return result;
    }finally{this.busy=false;}
  }
  async commit(input:Context&{preview:CutPastePreview}):Promise<HistoryCommitResult>{
    if(this.busy)throw Error('cut operation is busy');this.check(input);
    const saved=input.preview?.token&&this.prepared.get(input.preview.token);
    if(!saved||saved.generation!==this.generation||saved.key!==input.sessionKey||saved.workspaceId!==input.session.workspaceId||
      saved.revision!==input.session.revision||!sameValue(saved.workspace,input.session.workspace))throw Error('cut preview is stale or invalid');
    this.busy=true;
    try{
      // Recheck dynamic move policy immediately before the authoritative publish.
      this.cutController.stagePaste({projectId:saved.projectId,workspaceVersion:'0.5.3',viewEditor:saved.sourceView,graph:saved.graph,preview:input.preview});
      let result:HistoryCommitResult;
      try{result=await this.history.commitHistoryAction(input.session,saved.history);}
      catch(error){
        // Check the authoritative receipt for the same request; never issue a second edit.
        let current:WorkspaceSession;
        try{current=await this.history.loadWorkspaceSession(saved.workspaceId);}
        catch{throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');}
        let receipt:Awaited<ReturnType<typeof inspectWorkspaceHistorySession>>['receipts'][number]|undefined,digest:string;
        try{
          const inspection=await inspectWorkspaceHistorySession(this.history.serializeWorkspaceSession(current));
          receipt=inspection.receipts.find(item=>item.requestId===saved.history.requestId);
          digest=await digestHistoryRequest({workspaceId:saved.workspaceId,expectedRevision:saved.revision,
            requestId:saved.history.requestId,action:saved.history.action});
        }catch{throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');}
        if(receipt&&receipt.requestDigest===digest){
          result={session:current,receipt:{requestId:receipt.requestId,committedRevision:receipt.committedRevision,replayed:true}};
        }else if(!receipt){throw error;}
        else throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');
      }
      if(result.receipt.requestId!==saved.history.requestId)throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');
      try{this.cutController.confirmPaste({projectId:saved.projectId,workspaceVersion:'0.5.3',viewEditor:saved.stage.viewEditor,
        graph:saved.graph,receipt:saved.stage.receipt});}
      catch(error){console.error('粘贴已提交，清除剪切标记时出现问题',error);this.cutController.cancel();}
      this.prepared.delete(input.preview.token);this.identity=undefined;this.generation++;
      return result;
    }finally{this.busy=false;}
  }
}
