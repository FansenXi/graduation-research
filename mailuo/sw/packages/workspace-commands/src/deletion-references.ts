import type {DataOrganization,GraphSnapshot,ViewDefinition} from '../../core-model/src/index.js';
import {parseResearchContextDocuments} from '../../context-engine/src/index.js';
import type {SemanticConfig} from '../../projection-engine/src/semantic.js';
import type {CrossScaleAnchor,SpatialConfig} from '../../spatial-engine/src/types.js';
import {inspectAuthoredDisplay} from '../../view-engine/src/index.js';
import type {GraphDeletion} from './index.js';

/** The graph transaction checks graph fields. This checks the workspace resources that refer to it. */
export function assertDeletionReferences(workspace:Record<string,unknown>,graph:GraphSnapshot,deletions:readonly GraphDeletion[]){
  const records=new Set(deletions.filter(op=>op.type==='record.delete'&&!graph.records.has(op.id)).map(op=>op.id));
  const relations=new Set(deletions.filter(op=>op.type==='relation.delete'&&!graph.relations.has(op.id)).map(op=>op.id));
  if(!records.size&&!relations.size)return;

  const views=(workspace.views??[]) as ViewDefinition[];
  for(const view of views){
    const authored=inspectAuthoredDisplay(view);
    if(authored.status==='authored'&&(authored.config.nodeDisplays.some(node=>records.has(node.entityId))||
      authored.config.relationDisplays.some(display=>relations.has(display.relationId)||
        display.branches.some(branch=>records.has(branch.participantId))))){
      throw Error(`视图「${view.label??view.id}」仍引用该记录或关系。请先移除对应的显示。`);
    }
    const anchors=Array.isArray(view.crossScaleAnchors)?view.crossScaleAnchors as CrossScaleAnchor[]:[];
    const spatial=view.spatial as SpatialConfig|undefined;
    const semantic=view.semanticProjection as SemanticConfig|undefined;
    const groups=[...(spatial?.groups??[]),...(semantic?.detailBundles??[])];
    if(anchors.some(anchor=>anchor&&(records.has(anchor.recordId)||records.has(anchor.macroRecordId)||
      anchor.basis?.startsWith('relation:')&&relations.has(anchor.basis.slice('relation:'.length))))||
      groups.some(group=>group?.macroIds?.some(id=>records.has(id))||group?.memberIds?.some(id=>records.has(id)))||
      Object.entries(semantic?.portalLinks??{}).some(([id,children])=>records.has(id)||Array.isArray(children)&&children.some(child=>records.has(child)))){
      throw Error(`视图「${view.label??view.id}」的跨层导航仍引用该记录或关系。`);
    }
  }

  const organization=workspace.organization as DataOrganization|undefined;
  for(const lineage of organization?.lineages??[]){
    if(lineage.skeletonIds.some(id=>records.has(id))||lineage.baseRelationIds?.some(id=>relations.has(id))||
      lineage.steps.some(step=>records.has(step.recordId)||!!step.baseRelationId&&relations.has(step.baseRelationId)||
        step.relationIds?.some(id=>relations.has(id)))){
      throw Error(`研究脉络「${lineage.label??lineage.id}」仍引用该记录或关系。`);
    }
  }

  if(Array.isArray(workspace.citations))for(const citation of workspace.citations){
    const target=citation?.target;
    if(target?.kind==='record'&&records.has(target.id)||target?.kind==='relation'&&relations.has(target.id)){
      throw Error(`引文 ${citation.id} 仍引用该记录或关系。`);
    }
  }

  if(workspace.contexts===undefined)return;
  try{
    parseResearchContextDocuments(workspace.contexts,{recordIds:new Set(graph.records.keys()),
      relationIds:new Set(graph.relations.keys()),sourceIds:new Set(graph.sources.keys())});
  }catch(error){throw Error(`研究语境仍有引用。${error instanceof Error?error.message:String(error)}`);}
}
