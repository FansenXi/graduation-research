import type {AuthoredDisplayConfig,GraphSnapshot} from '../../core-model/src/index.js';
import {decodeWorkspaceV3} from '../../package-io/src/index.js';
import {ViewEditor,type NodeDisplayMovePolicy} from '../../view-engine/src/index.js';
import {CutClipboardController,type CutPastePreview,type CutPasteTarget} from './cut-clipboard.js';
import type {PreparedHistoryAction,WorkspaceHistoryApi,WorkspaceSession,HistoryCommitResult} from './history-contract.js';
import {sameValue} from './value-equality.js';
import {indexWorkspaceGraph} from './workspace-index.js';
import {checkedHistoryDocumentV3,digestHistoryRequest,inspectTrustedWorkspaceHistorySession} from './workspace-history.js';
import {planCrossViewCut} from './cross-view-cut.js';

type Context={sessionKey:string;session:WorkspaceSession};
type PreviewInput=Context&{targets:readonly CutPasteTarget[];policy?:NodeDisplayMovePolicy;requestId:string;targetViewId?:string;removeTransitions?:readonly string[];preludeOperations?:readonly unknown[]};
type Prepared={key:string;workspaceId:string;revision:number;workspace:WorkspaceSession['workspace'];generation:number;
  history:PreparedHistoryAction;projectId:string;graph:GraphSnapshot;sourceView:ViewEditor;crossView:boolean;targetViewId:string};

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
    const workspace=context.session.workspace;
    const checked=checkedHistoryDocumentV3(workspace);
    const source=checked?{views:checked.views,graph:indexWorkspaceGraph(checked),workspace}:
      await decodeWorkspaceV3(JSON.stringify(workspace)).then(decoded=>({
        views:decoded.views,graph:decoded.editor.snapshot,workspace:undefined
      }));
    const view=source.views.find(item=>item.id===viewId);
    if(!view)throw Error('cut view is unavailable');
    return {viewEditor:new ViewEditor(view),graph:source.graph,workspace:source.workspace};
  }
  async cut(context:Context&{projectId:string;viewId:string;displayIds:readonly string[]}){
    if(this.busy)throw Error('cut operation is busy');
    if(!context.sessionKey?.trim()||!context.projectId?.trim()||!context.viewId?.trim())throw Error('project session and view are required');
    this.busy=true;
    try{
      const source=await this.inputs(context,context.viewId);
      const selected=this.cutController.cut({projectId:context.projectId,workspaceVersion:'0.5.3',viewEditor:source.viewEditor,graph:source.graph,displayIds:context.displayIds});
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
      const common={projectId:identity.projectId,workspaceVersion:'0.5.3',viewEditor:source.viewEditor,graph:source.graph};
      if(input.targetViewId&&input.targetViewId!==identity.viewId){
        this.cutController.assertCurrent(common);
        const selected=this.cutController.selection?.displayIds;
        if(!selected||!Array.isArray(input.targets)||input.targets.length!==selected.length||input.targets.some(target=>!target||!selected.includes(target.id)))throw Error('目标与剪切标记不一致，请重新剪切。');
        const plan=await planCrossViewCut(input.session.workspace,identity.viewId,input.targetViewId,input.targets,input.removeTransitions);
        const {operations,...crossView}=plan,token={};
        const result:CutPastePreview={token,nodes:[],relations:[],transitions:[],conflicts:[],uninspectedDisplayIds:[],canCommit:plan.canCommit,crossView};
        if(plan.canCommit&&operations){
          // A cross-view cut builds a complete target config from the original view.
          // Merge the server's frozen target layers into that config so its view.setting
          // cannot overwrite the just-confirmed manual-layout transition.
          const prelude=input.preludeOperations?.[0] as {viewId?:string;operations?:{key?:string;value?:unknown}[]}|undefined;
          const frozen=prelude?.operations?.find(edit=>edit.key==='authoredDisplay')?.value as AuthoredDisplayConfig|undefined;
          const targetEdit=operations.find(op=>op.viewId===prelude?.viewId)?.operations.find(edit=>edit.type==='view.setting'&&edit.key==='authoredDisplay');
          if(frozen&&targetEdit&&targetEdit.type==='view.setting'){
            const target=targetEdit.value as AuthoredDisplayConfig,byLayer=new Map(frozen.layers.map(layer=>[layer.id,layer])),byNode=new Map(frozen.nodeDisplays.map(node=>[node.id,node]));
            targetEdit.value={...target,layers:target.layers.map(layer=>byLayer.get(layer.id)??layer),nodeDisplays:target.nodeDisplays.map(node=>byNode.get(node.id)??node)};
          }
          const history=await this.history.prepareHistoryAction(input.session,{workspaceId:input.session.workspaceId,
            expectedRevision:input.session.revision,requestId:input.requestId,action:{kind:'edit',operations}});
          this.prepared.set(token,{key:input.sessionKey,workspaceId:input.session.workspaceId,revision:input.session.revision,
            workspace:source.workspace??structuredClone(input.session.workspace),generation,history,projectId:identity.projectId,graph:source.graph,sourceView:source.viewEditor,crossView:true,targetViewId:input.targetViewId});
        }
        return result;
      }
      const result=this.cutController.previewPaste({...common,targets:input.targets,policy:input.policy});
      if(result.canCommit){
        // The history owner checks and stages the full sequence, including any
        // preceding manual-layout edits. Capture it before exposing the preview.
        if(!result.command)throw Error('cut preview has no move command');
        const history=await this.history.prepareHistoryAction(input.session,{workspaceId:input.session.workspaceId,
          expectedRevision:input.session.revision,requestId:input.requestId,action:{kind:'edit',operations:[...input.preludeOperations??[],result.command]}});
        this.prepared.set(result.token,{key:input.sessionKey,workspaceId:input.session.workspaceId,revision:input.session.revision,
          workspace:source.workspace??structuredClone(input.session.workspace),generation,history,projectId:identity.projectId,graph:source.graph,sourceView:source.viewEditor,crossView:false,targetViewId:identity.viewId});
      }
      return result;
    }finally{this.busy=false;}
  }
  async commit(input:Context&{preview:CutPastePreview;targetViewId?:string}):Promise<HistoryCommitResult>{
    if(this.busy)throw Error('cut operation is busy');this.check(input);
    const saved=input.preview?.token&&this.prepared.get(input.preview.token);
    if(!saved||saved.generation!==this.generation||saved.key!==input.sessionKey||saved.workspaceId!==input.session.workspaceId||
      saved.revision!==input.session.revision||saved.targetViewId!==(input.targetViewId??this.identity?.viewId)||!sameValue(saved.workspace,input.session.workspace))throw Error('cut preview is stale or invalid');
    this.busy=true;
    try{
      // Recheck dynamic move policy immediately before the authoritative publish.
      if(saved.crossView)this.cutController.assertCurrent({projectId:saved.projectId,workspaceVersion:'0.5.3',viewEditor:saved.sourceView,graph:saved.graph});
      else {
        const {action}=saved.history;
        const command=action.kind==='edit'?action.operations.at(-1):undefined;
        this.cutController.assertPreparedPaste({projectId:saved.projectId,workspaceVersion:'0.5.3',
          viewEditor:saved.sourceView,graph:saved.graph,preview:input.preview},command);
      }
      let result:HistoryCommitResult;
      try{result=await this.history.commitHistoryAction(input.session,saved.history);}
      catch(error){
        // Check the authoritative receipt for the same request; never issue a second edit.
        let current:WorkspaceSession;
        try{current=await this.history.loadWorkspaceSession(saved.workspaceId);}
        catch{throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');}
        let receipt:Awaited<ReturnType<typeof inspectTrustedWorkspaceHistorySession>>['receipts'][number]|undefined,digest:string,untrusted=false;
        try{
          const inspection=await inspectTrustedWorkspaceHistorySession(this.history.serializeWorkspaceSession(current));
          receipt=inspection.receipts.find(item=>item.requestId===saved.history.requestId);
          untrusted=inspection.untrustedRequestIds.includes(saved.history.requestId);
          digest=await digestHistoryRequest({workspaceId:saved.workspaceId,expectedRevision:saved.revision,
            requestId:saved.history.requestId,action:saved.history.action});
        }catch{throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');}
        if(receipt&&!untrusted&&receipt.requestDigest===digest){
          result={session:current,receipt:{requestId:receipt.requestId,committedRevision:receipt.committedRevision,replayed:true}};
        }else if(!receipt){throw error;}
        else throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');
      }
      if(result.receipt.requestId!==saved.history.requestId)throw Error('粘贴结果暂时无法确认，请重新打开项目检查操作历史，暂勿重复粘贴。');
      // The authoritative transaction receipt, including recovery of a lost
      // response, is the only point where either kind of cut is consumed.
      this.cutController.cancel();
      this.prepared.delete(input.preview.token);this.identity=undefined;this.generation++;
      return result;
    }finally{this.busy=false;}
  }
}
