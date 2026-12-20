import {isFieldSources} from '../../core-model/src/field-sources.js';
import {readFusionAliases} from './fusion-alias.js';
import {readRecordSeparation} from './record-separation.js';
export type IdentityDomain='record'|'relation'|'relation-type'|'source'|'citation'|'view'|'layer'|'node-display'|'relation-display'|'branch'|'transition'|'node-style-rule'|'edge-style-rule'|'other';
export type IdentityOccurrence={kind:'value'|'opaque'|'identity'|'reference';domain?:IdentityDomain;viewId?:string;displayId?:string};
type Obj=Record<string,any>;
const obj=(v:unknown):v is Obj=>!!v&&typeof v==='object'&&!Array.isArray(v);
const list=(v:unknown):any[]=>Array.isArray(v)?v:[];
function knownPath(path:string[],isKey:boolean):boolean{
  const p=path.slice(1),n=(s:string|undefined)=>s!==undefined&&/^(0|[1-9]\d*)$/.test(s),one=(v:string|undefined,values:string[])=>!!v&&values.includes(v);
  if(p.length===1&&one(p[0],['id','format','formatVersion']))return true;
  if(p[0]==='exchange'&&p.length===2&&one(p[1],['format','version']))return true;
  if(p[0]==='mailuoEditorPreferences'&&p.length===2&&one(p[1],['format','version','schemaDropReminderDisabled']))return true;
  if(p[0]==='schema'&&one(p[1],['recordTypes','relationTypes'])&&n(p[2])){
    if(p.length===4&&one(p[3],['id','label','version']))return true;
    if(p[3]==='roles'&&p.length>=6&&(p.length===6&&one(p[5],['min','max','label'])||p.length===7&&p[5]==='allowedTypes'&&n(p[6])))return true;
    if(p[3]==='fields'&&n(p[4])){
      if(p.length===6&&one(p[5],['id','label','dataType','required','defaultValue']))return true;
      if(p.length===7&&p[5]==='validation'&&one(p[6],['min','max','minLength','maxLength']))return true;
      if(p.length===7&&p[5]==='presentation'&&one(p[6],['editorId','rendererId','group','order']))return true;
    }
  }
  if(one(p[0],['records','relations'])&&n(p[1])){
    if(p.length===3&&one(p[2],['id','typeId','schemaVersion','revision']))return true;
    if(p[0]==='relations'&&p[2]==='roles'&&p.length>=4&&p.length<=5)return true;
  }
  if(p[0]==='views'&&n(p[1])){
    if(p.length===3&&one(p[2],['id','label']))return true;
    if(p[2]==='positions'&&(p.length===4||p.length===5&&one(p[4],['x','y'])))return true;
    if(p[2]==='contextLayouts'&&p.length>=5){
      if(p.length===5&&p[4]==='algorithm')return true;
      if(one(p[4],['positions','fixed'])&&(p.length===6||p.length===7&&one(p[6],['x','y'])))return true;
    }
    if(p[2]==='crossScaleAnchors'&&n(p[3])&&p.length===5&&one(p[4],['recordId','macroRecordId','weight','mappingType','basis']))return true;
    if(p[2]==='semanticProjection'){
      if(p.length===4&&one(p[3],['granularityField','detailScopeField']))return true;
      if(p[3]==='overviewTiers'&&p.length===5&&n(p[4]))return true;
      if(p[3]==='fieldRoles'&&p.length===5&&one(p[4],['tier','scope']))return true;
      if(p[3]==='portalLinks'&&(p.length===5||p.length===6&&n(p[5])))return true;
      if(p[3]==='rules'&&n(p[4])&&(p.length===6&&one(p[5],['id','label','enterZoom','exitZoom'])||p.length===7&&p[5]==='allowedTiers'&&n(p[6])))return true;
      if(p[3]==='detailBundles'&&n(p[4])&&(p.length===6&&one(p[5],['id','label'])||p.length===7&&one(p[5],['macroIds','memberIds'])&&n(p[6])))return true;
    }
    if(p[2]==='contextProjection'&&p[3]==='levels'&&n(p[4])&&p.length===6&&one(p[5],['id','label','minScale','maxScale','contextVisible','sections','memberships','claims']))return true;
    if(p[2]==='spatial'){
      if(p.length===4&&one(p[3],['version','unitScale','anchorEmphasis','contextOpacity']))return true;
      if(p[3]==='layerBands'&&p.length===5&&one(p[4],['mesoStart','mesoFull']))return true;
      if(p[3]==='layers'&&n(p[4])){
        if(p.length===6&&one(p[5],['id','label','semanticLevel','depth','localScale']))return true;
        if(p[5]==='strata'&&n(p[6])&&(p.length===8&&one(p[7],['id','label','offsetY','offsetZ'])||p.length===9&&p[7]==='types'&&n(p[8])))return true;
      }
      if(p[3]==='groups'&&n(p[4])&&(p.length===6&&one(p[5],['id','label','offsetX','offsetY'])||p.length===7&&one(p[5],['macroIds','memberIds'])&&n(p[6])))return true;
    }
    if(p[2]==='authoredDisplay'){
      if(p.length===4&&one(p[3],['format','version']))return true;
      if(one(p[3],['layers','nodeDisplays','relationDisplays','transitions'])&&n(p[4])){
        if(p.length===6&&one(p[5],p[3]==='layers'?['id','name','visible']:p[3]==='nodeDisplays'?['id','entityId','layerId','fixed','mailuoParentDisplayId','mailuoCollapsed','mailuoTopicSide']:p[3]==='relationDisplays'?['id','relationId','layerId']:['id','upperNodeDisplayId','lowerNodeDisplayId']))return true;
        if(p[3]==='nodeDisplays'&&p[5]==='position'&&(p.length===6&&isKey||p.length===7&&one(p[6],['x','y'])))return true;
        if(p[3]==='relationDisplays'&&p[5]==='mailuoVisibleSemanticIds'&&n(p[6])&&p.length===7)return true;
        if(p[3]==='relationDisplays'&&p[5]==='branches'&&n(p[6])&&p.length===8&&one(p[7],['id','role','participantId','nodeDisplayId','semanticId']))return true;
        if(p[3]==='layers'&&p[5]==='mailuoLayerDepth'&&p.length===7&&one(p[6],['format','version','depth']))return true;
      }
    }
    if(p[2]==='authoredStyles'){
      if(p.length===4&&one(p[3],['format','version']))return true;
      if(one(p[3],['node','edge'])){
        const t=p.slice(4);
        if(t[0]==='layers'&&n(t[1])&&t.length===3&&t[2]==='layerId')return true;
        if(t[0]==='rules'&&n(t[1])){
          if(t.length===3&&one(t[2],['id','priority']))return true;
          if(t[2]==='match'&&(t.length===4&&one(t[3],['layerId','typeId'])||t.length===5&&t[3]==='field'&&one(t[4],['fieldId','equals'])))return true;
        }
        if(t[0]==='displays'&&n(t[1])&&t.length===3&&one(t[2],['nodeDisplayId','displayId']))return true;
        if(t[0]==='displays'&&n(t[1])&&t[2]==='branches'&&n(t[3])&&t.length===5&&t[4]==='branchId')return true;
        const styleIndex=t.findIndex(x=>x==='style'||x==='defaults');
        if(styleIndex>=0){const s=t.slice(styleIndex+1);
          if(s.length===1&&one(s[0],p[3]==='node'?['shape','fill','stroke','opacity','labels']:['line','widthPx','color','lightness','opacity','name','roleLabels','direction','labels']))return true;
          if(s[0]==='widthPx'&&(s.length===2&&(one(s[1],['fieldId','fallback'])||isKey&&one(s[1],['domain','rangePx']))||s.length===3&&one(s[1],['domain','rangePx'])&&n(s[2])))return true;
          if(s[0]==='direction'&&s.length===2&&one(s[1],['fromRole','toRole']))return true;
          if(s[0]==='labels'&&one(s[1],['overview','detail','selected'])&&(s.length===3&&one(s[2],['separator','fallback'])||s.length===3&&s[2]==='fields'&&isKey||s.length===5&&s[2]==='fields'&&n(s[3])&&one(s[4],['fieldId','fallback'])))return true;
        }
      }
    }
  }
  if(p[0]==='citations'&&n(p[1])){
    if(p.length===3&&one(p[2],['id','status']))return true;
    if(p[2]==='target'&&p.length===4&&one(p[3],['kind','id']))return true;
    const locator=p[2]==='history'?p.slice(4):one(p[2],['locator','originalLocator'])?p.slice(3):[];
    if(locator.length===1&&one(locator[0],['sourceId','versionId','pageId','excerpt']))return true;
    if(locator.length===2&&locator[0]==='range'&&one(locator[1],['start','end']))return true;
  }
  if(p[0]==='sourceVersions'&&n(p[1]))return p.length===3&&one(p[2],['sourceId','versionId','label'])||p[2]==='pages'&&n(p[3])&&p.length===5&&one(p[4],['pageId','text']);
  if(p[0]==='sources'&&n(p[1])&&p.length===3&&one(p[2],['id','title','note','date','evidence_level','url','uri','archive_id']))return true;
  if(p[0]==='contexts'&&n(p[1])){
    if(p.length===3&&one(p[2],['format','formatVersion']))return true;
    const part=p[2],tail=p.slice(3);
    if(part==='context'){
      if(tail.length===1&&one(tail[0],['id','typeId','label','description','status','author','version','createdAt','updatedAt']))return true;
      if(tail.length===2&&one(tail[0],['focusRecordIds','activityRecordIds','claimIds','sourceIds','sectionIds','pathIds','anchorIds','viewIds','macroAnchorIds','coverageGaps'])&&n(tail[1]))return true;
      if(tail[0]==='scope'&&(tail.length===2&&tail[1]==='timeRange'||tail.length===3&&one(tail[1],['regions','keywords'])&&n(tail[2])))return true;
      if(tail[0]==='revisionHistory'&&n(tail[1])&&tail.length===3&&one(tail[2],['revision','author','at','summary','ops']))return true;
    }
    if(one(part,['sections','memberships','anchors','paths','views','claims','episodes'])&&n(tail[0])){
      const t=tail.slice(1);
      if(t.length===1&&one(t[0],['id','contextId','sectionId','typeId','label','description','order','parentSectionId','role','reason','status','addedBy','addedAt','macroRecordId','basis','weight','level','question','statement','interpretation','reviewStatus','author','createdAt']))return true;
      if(t.length===2&&one(t[0],['membershipIds','pathIds','coverageGaps','claimIds','relationIds','visibleSectionIds','visibleMembershipIds','subjectIds','activityIds'])&&n(t[1]))return true;
      if(t.length===2&&t[0]==='subject'&&one(t[1],['kind','id']))return true;
      if(t.length===3&&t[0]==='evidence'&&one(t[1],['sourceIds','relationIds'])&&n(t[2])||t.length===2&&t[0]==='evidence'&&t[1]==='note')return true;
      if(t.length===3&&t[0]==='steps'&&n(t[1])&&one(t[2],['sectionId','membershipId','note']))return true;
    }
    const owner=part==='context'?tail:tail.slice(1);
    if(owner[0]==='provenance'&&n(owner[1])&&owner.length===3&&one(owner[2],['kind','id','note']))return true;
  }
  if(p[0]==='organization'&&p[1]==='lineages'&&n(p[2])){
    const t=p.slice(3);
    if(t.length===1&&one(t[0],['id','label']))return true;
    if(t.length===2&&one(t[0],['skeletonIds','baseRelationIds','coverageGaps'])&&n(t[1]))return true;
    if(t[0]==='steps'&&n(t[1])&&(t.length===3&&one(t[2],['recordId','role','baseRelationId','order','placement'])||t.length===4&&one(t[2],['relationIds','coverageGaps'])&&n(t[3])))return true;
  }
  return false;
}

/** Classify one occurrence from its actual structural position. Unknown keys and
 * values remain opaque; array indexes are traversed by container type. */
export function classifyWorkspaceOccurrence(workspace:Obj,path:readonly string[],isKey:boolean):IdentityOccurrence{
  const p=[...path],num=(s:string|undefined)=>s!==undefined&&/^(0|[1-9]\d*)$/.test(s),one=(s:string|undefined,values:string[])=>!!s&&values.includes(s),value:IdentityOccurrence={kind:'value'},opaque:IdentityOccurrence={kind:'opaque'};
  const result=(kind:'identity'|'reference',domain:IdentityDomain,scope:Partial<IdentityOccurrence>={}):IdentityOccurrence=>({kind,domain,...scope});
  // A recognized author note is text, even if it happens to equal an ID.
  // Unknown historical values retain their opaque identity protection.
  if(p[0]==='records'&&num(p[1])&&p.length===3&&p[2]==='mailuoNote'&&
    typeof list(workspace.records)[Number(p[1])]?.mailuoNote==='string')return value;
  if(!isKey&&p.length===2&&p[0]==='mailuoEditorPreferences'&&p[1]==='defaultCanvasRelationTypeId'&&
    obj(workspace.mailuoEditorPreferences)&&workspace.mailuoEditorPreferences.format==='mailuo-editor-preferences'&&workspace.mailuoEditorPreferences.version===1&&
    typeof workspace.mailuoEditorPreferences.defaultCanvasRelationTypeId==='string'&&workspace.mailuoEditorPreferences.defaultCanvasRelationTypeId.trim())return result('reference','relation-type');
  if(p[0]==='mailuoRecordFusionAliases'){
    try{
      if(workspace.mailuoRecordFusionAliases===undefined)return opaque;
      readFusionAliases(workspace.mailuoRecordFusionAliases);
      const s=p.join('/');
      if(!isKey&&/^mailuoRecordFusionAliases\/aliases\/\d+\/from$/.test(s))return result('identity','record');
      if(!isKey&&/^mailuoRecordFusionAliases\/aliases\/\d+\/to$/.test(s))return result('identity','record');
      if(/^mailuoRecordFusionAliases\/(?:format|version|aliases|aliases\/\d+\/(?:from|to|source)|aliases\/\d+\/source\/(?:name|typeLabel|display)|aliases\/\d+\/source\/display\/(?:viewName|layerName|position)|aliases\/\d+\/source\/display\/position\/(?:x|y))$/.test(s)||isKey&&s==='mailuoRecordFusionAliases')return value;
    }catch{return opaque;}
  }
  if(p[0]==='mailuoRecordSeparation'){
    try{
      if(workspace.mailuoRecordSeparation===undefined)return opaque;
      readRecordSeparation(workspace.mailuoRecordSeparation,new Set(list(workspace.records).map(record=>record.id)));
      const s=p.join('/');
      if(!isKey&&/^mailuoRecordSeparation\/pairs\/\d+\/[01]$/.test(s))return result('reference','record');
      if(/^mailuoRecordSeparation\/(?:format|version|pairs|pairs\/\d+)$/.test(s)||isKey&&s==='mailuoRecordSeparation')return value;
    }catch{return opaque;}
  }
  const view=p[0]==='views'&&num(p[1])?list(workspace.views)[Number(p[1])]:undefined,viewId=typeof view?.id==='string'?view.id:undefined;
  if(view&&p.length>3&&p[2]==='authoredDisplay'&&(!obj(view.authoredDisplay)||view.authoredDisplay.format!=='mailuo-authored-display'||view.authoredDisplay.version!==1))return opaque;
  if(view&&p.length>3&&p[2]==='authoredStyles'&&(!obj(view.authoredStyles)||view.authoredStyles.format!=='mailuo-authored-styles'||view.authoredStyles.version!==1))return opaque;
  // Interpret the fields on each semantic with its own schema. Do not
  // propagate the primary relation's role names to the other semantics.
  const declaredField=(owner:Obj,type:Obj,parts:string[]):IdentityOccurrence=>{
    const field=list(type?.fields).find(x=>x?.id===parts[0]);
    if(field){
      if(parts.length===1){if(isKey)return value;if(field.dataType==='record-reference')return result('reference','record');if(field.dataType==='source-reference')return result('reference','source');
        if(one(field.dataType,['string','text','enum']))return value;}
      if(parts.length===2&&(field.dataType==='quantity'&&one(parts[1],['value','unit'])||field.dataType==='date-range'&&one(parts[1],['start','end'])))return value;
      if(parts.length>1&&one(field.dataType,['array','source-reference-list'])){
        let item=owner?.fields?.[parts[0]!],arrayOnly=true;for(const part of parts.slice(1)){if(!Array.isArray(item)||!num(part)){arrayOnly=false;break;}item=item[Number(part)];}
        if(arrayOnly&&!isKey&&(item===null||typeof item!=='object'))return field.dataType==='source-reference-list'?result('reference','source'):value;
      }
    }
    return opaque;
  };
  if(one(p[0],['records','relations'])&&num(p[1])&&p[2]==='fields'&&p.length>=4){
    const owner=list(workspace[p[0]!])[Number(p[1])],types=list(workspace.schema?.[p[0]==='records'?'recordTypes':'relationTypes']);
    return declaredField(owner,types.find(x=>x?.id===owner?.typeId),p.slice(3));
  }
  if(p[0]==='relations'&&num(p[1])&&p[2]==='mailuoSemantics'&&p[3]==='items'&&num(p[4])){
    const collection=list(workspace.relations)[Number(p[1])]?.mailuoSemantics;
    if(!obj(collection)||collection.format!=='mailuo-relation-semantics'||collection.version!==1)return opaque;
    const item=list(collection.items)[Number(p[4])];
    if(!obj(item)||typeof item.id!=='string'||!item.id.trim()||typeof item.relationTypeId!=='string')return opaque;
    const type=list(workspace.schema?.relationTypes).find(t=>t?.id===item.relationTypeId);
    if(!type)return opaque;
    if(p[5]==='roles'&&p[6]&&obj(type.roles)&&Object.hasOwn(type.roles,p[6])&&obj(item.roles)){
      const ids=item.roles[p[6]];
      if(!Array.isArray(ids)||!ids.every(id=>typeof id==='string'&&id.trim()))return opaque;
      if(isKey&&p.length===7)return value;
      if(!isKey&&p.length===8&&num(p[7]))return result('reference','record');
    }
    if(p[5]==='fields'&&p.length>=7&&obj(item.fields))return declaredField(item,type,p.slice(6));
    if(!isKey&&p[5]==='sourceIds'&&Array.isArray(item.sourceIds)&&p.length===7&&num(p[6]))return result('reference','source');
    if(!isKey&&p.length===6&&p[5]==='relationTypeId')return result('reference','relation-type');
    return opaque;
  }
  if(p[0]==='records'&&num(p[1])&&p[2]==='mailuoFieldSources'&&p[3]==='fields'&&num(p[4])){
    const record=list(workspace.records)[Number(p[1])],type=list(workspace.schema?.recordTypes).find(x=>x?.id===record?.typeId);
    if(type&&isFieldSources(record.mailuoFieldSources,type.fields)){
      if(p.length===6&&p[5]==='fieldId'||isKey&&p.length===6&&p[5]==='sourceIds')return value;
      if(!isKey&&p.length===7&&p[5]==='sourceIds'&&num(p[6]))return result('reference','source');
    }
  }
  if(p[0]==='records'&&num(p[1])&&p[2]==='mailuoFieldSources'&&p.length===4&&one(p[3],['format','version','fields'])&&(isKey||p[3]!=='fields')){
    const record=list(workspace.records)[Number(p[1])],type=list(workspace.schema?.recordTypes).find(x=>x?.id===record?.typeId);
    if(type&&isFieldSources(record.mailuoFieldSources,type.fields))return value;
  }
  if(p[0]==='relations'&&num(p[1])&&p[2]==='mailuoRelationCompletion'&&p[3]==='missing'&&num(p[4])&&p.length===6&&p[5]==='role'&&!isKey)return value;
  if(p[0]==='relations'&&num(p[1])&&p[2]==='mailuoRelationCompletion'&&obj(list(workspace.relations)[Number(p[1])]?.mailuoRelationCompletion)&&
    list(workspace.relations)[Number(p[1])].mailuoRelationCompletion.format==='mailuo-relation-completion'&&
    (p.length===4&&one(p[3],['format','version','status'])||p[3]==='missing'&&num(p[4])&&p.length===6&&one(p[5],['role','minimum','actual'])))return value;
  if(one(p[0],['records','relations','sources'])&&num(p[1])&&p.length===3&&p[2]==='id'&&!isKey)
    return result('identity',p[0]==='records'?'record':p[0]==='relations'?'relation':'source');
  if(p[0]==='relations'&&num(p[1])&&p[2]==='roles'){
    if(p.length===4&&isKey)return value;
    if(p.length===5&&num(p[4])&&!isKey)return result('reference','record');
  }
  if(p[0]==='schema'&&p[1]==='relationTypes'&&num(p[2])&&p[3]==='roles'&&p.length===5&&isKey)return value;
  if(p[0]==='schema'&&one(p[1],['recordTypes','relationTypes'])&&num(p[2])&&p[3]==='fields'&&num(p[4])){
    const field=list(list(workspace.schema?.[p[1]!])[Number(p[2])]?.fields)[Number(p[4])];
    if(p[5]==='defaultValue'&&p.length===7&&(field?.dataType==='quantity'&&one(p[6],['value','unit'])||field?.dataType==='date-range'&&one(p[6],['start','end'])))return value;
    const offset=p[5]==='defaultValue'?6:p[5]==='validation'&&p[6]==='choices'?7:-1;
    if(offset===7&&p.length===7&&isKey)return value;
    if(offset>=0&&p.length>offset&&!isKey){let item=offset===6?field?.defaultValue:field?.validation?.choices,onlyArrays=true;
      for(const part of p.slice(offset)){if(!Array.isArray(item)||!num(part)){onlyArrays=false;break;}item=item[Number(part)];}
      if(onlyArrays&&(item===null||typeof item!=='object'))return value;
    }
  }
  if(p[0]==='citations'&&num(p[1])){
    if(p.length===3&&p[2]==='id'&&!isKey)return result('identity','citation');
    if(p.length===4&&p[2]==='target'&&p[3]==='id'&&!isKey){const kind=list(workspace.citations)[Number(p[1])]?.target?.kind;return kind==='record'||kind==='relation'?result('reference',kind):opaque;}
    if((one(p[2],['locator','originalLocator'])&&p.length===4||p[2]==='history'&&num(p[3])&&p.length===5)&&p.at(-1)==='sourceId'&&!isKey)return result('reference','source');
  }
  if(p[0]==='sourceVersions'&&num(p[1])&&p.length===3&&p[2]==='sourceId'&&!isKey)return result('reference','source');
  const presentationPath=p[0]==='schema'&&p[1]==='presentation'?p.slice(2):p[0]==='views'&&viewId&&p[2]==='presentation'?p.slice(3):undefined;
  if(presentationPath){const t=presentationPath;
    if(isKey&&t.length===1&&one(t[0],['version','fieldRoles','typeLabels','evidencePolicy','toneColors','connectionExpansions','organizationView']))return value;
    if(isKey&&t.length===2&&t[0]==='evidencePolicy'&&one(t[1],['reviewWeightByStatus','statusLabels','dashedStatuses']))return value;
    if(isKey&&t.length===2&&t[0]==='organizationView'&&t[1]==='lineageIds')return value;
    if(t.length===1&&t[0]==='version')return value;
    if(t[0]==='fieldRoles'&&t.length===2&&one(t[1],['label','date','tier','scope','evidenceStatus','typeLabel']))return value;
    if(one(t[0],['typeLabels','toneColors'])&&t.length===2)return value;
    if(t[0]==='evidencePolicy'){
      if(t.length===2&&one(t[1],['relationStatusField','defaultReviewWeight']))return value;
      if(t.length===3&&one(t[1],['reviewWeightByStatus','statusLabels']))return value;
      if(t.length===3&&t[1]==='dashedStatuses'&&num(t[2]))return value;
    }
    if(t[0]==='organizationView'&&(t.length===2&&one(t[1],['defaultLineageId','planeDepth','skeletonEmphasis','skeletonLayerWeight','anchorLineOpacity'])||t.length===3&&t[1]==='lineageIds'&&num(t[2])))return value;
    if(t[0]==='connectionExpansions'&&num(t[1])){
      if(isKey&&t.length===3&&one(t[2],['baseRelationId','entryRecordId','exitRecordId','detailRelationIds','spineRecordIds','coverageGaps']))return value;
      if(!isKey&&t.length===3&&t[2]==='baseRelationId'||!isKey&&t.length===4&&t[2]==='detailRelationIds'&&num(t[3]))return result('reference','relation');
      if(!isKey&&t.length===3&&one(t[2],['entryRecordId','exitRecordId'])||!isKey&&t.length===4&&t[2]==='spineRecordIds'&&num(t[3]))return result('reference','record');
      if(t.length===3&&one(t[2],['id','label','enterScale','exitScale','provenance'])||t.length===4&&t[2]==='coverageGaps'&&num(t[3]))return value;
    }
  }
  if(p[0]==='views'&&viewId){
    if(p.length===3&&p[2]==='id'&&!isKey)return result('identity','view');
    if(p[2]==='positions'&&p.length===4&&isKey)return result('reference','record');
    if(p[2]==='contextLayouts'&&p.length===6&&one(p[4],['positions','fixed'])&&isKey)return result('reference','record');
    if(p[2]==='crossScaleAnchors'&&num(p[3])&&p.length===5&&!isKey){
      if(one(p[4],['recordId','macroRecordId']))return result('reference','record');
      if(p[4]==='basis'&&typeof view.crossScaleAnchors?.[Number(p[3])]?.basis==='string'&&view.crossScaleAnchors[Number(p[3])].basis.startsWith('relation:'))return result('reference','relation');
    }
    if(p[2]==='authoredDisplay'&&num(p[4])){
      const section=p[3],field=p[5],scope={viewId};
      if(p.length===6&&!isKey){
        if(field==='id'&&one(section,['layers','nodeDisplays','relationDisplays','transitions']))return result('identity',section==='layers'?'layer':section==='nodeDisplays'?'node-display':section==='relationDisplays'?'relation-display':'transition',scope);
        if(field==='layerId'&&one(section,['nodeDisplays','relationDisplays']))return result('reference','layer',scope);
        if(section==='nodeDisplays'&&field==='mailuoParentDisplayId')return result('reference','node-display',scope);
        if(section==='nodeDisplays'&&field==='entityId')return result('reference','record');
        if(section==='relationDisplays'&&field==='relationId')return result('reference','relation');
        if(section==='transitions'&&one(field,['upperNodeDisplayId','lowerNodeDisplayId']))return result('reference','node-display',scope);
      }
      // Assertion ids are local to a relation. They are neither display
      // ids nor references to records, even when the strings coincide.
      if(section==='relationDisplays'&&field==='mailuoVisibleSemanticIds'&&num(p[6])&&p.length===7&&!isKey)return value;
      if(section==='relationDisplays'&&field==='branches'&&num(p[6])&&p.length===8&&!isKey){
        if(p[7]==='semanticId')return value;
        const displayId=view.authoredDisplay?.relationDisplays?.[Number(p[4])]?.id;
        if(p[7]==='id')return result('identity','branch',{viewId,displayId});
        if(p[7]==='nodeDisplayId')return result('reference','node-display',scope);
        if(p[7]==='participantId')return result('reference','record');
      }
    }
    if(p[2]==='authoredStyles'&&one(p[3],['node','edge'])){
      const domain=p[3],section=p[4];
      if(section==='layers'&&num(p[5])&&p.length===7&&p[6]==='layerId'&&!isKey)return result('reference','layer',{viewId});
      if(section==='rules'&&num(p[5])&&!isKey){if(p.length===7&&p[6]==='id')return result('identity',domain==='node'?'node-style-rule':'edge-style-rule',{viewId});if(p.length===8&&p[6]==='match'&&p[7]==='layerId')return result('reference','layer',{viewId});}
      if(section==='displays'&&num(p[5])&&!isKey){
        if(p.length===7&&p[6]==='nodeDisplayId'&&domain==='node')return result('reference','node-display',{viewId});
        if(p.length===7&&p[6]==='displayId'&&domain==='edge')return result('reference','relation-display',{viewId});
        if(p.length===9&&p[6]==='branches'&&num(p[7])&&p[8]==='branchId'&&domain==='edge')return result('reference','branch',{viewId,displayId:view.authoredStyles?.edge?.displays?.[Number(p[5])]?.displayId});
      }
    }
  }
  if(one(p[0],['contexts','contextVersions'])&&num(p[1])){
    const document=list(workspace[p[0]!])[Number(p[1])],part=p[2],t=p.slice(3);
    if(!isKey&&part==='context'&&t.length===2&&num(t[1])){
      if(one(t[0],['focusRecordIds','activityRecordIds','macroAnchorIds']))return result('reference','record');if(t[0]==='sourceIds')return result('reference','source');
    }
    if(!isKey&&one(part,['claims','anchors'])&&num(t[0])){
      if(part==='claims'&&t.length===3&&one(t[1],['subjectIds','activityIds'])&&num(t[2]))return result('reference','record');
      if(part==='claims'&&t.length===4&&t[1]==='evidence'&&one(t[2],['relationIds','sourceIds'])&&num(t[3]))return result('reference',t[2]==='relationIds'?'relation':'source');
      if(part==='anchors'&&t.length===3&&t[1]==='relationIds'&&num(t[2]))return result('reference','relation');
      if(part==='anchors'&&t.length===2&&t[1]==='macroRecordId')return result('reference','record');
    }
    if(!isKey&&one(part,['anchors','memberships'])&&num(t[0])&&t.length===3&&t[1]==='subject'&&t[2]==='id')return result('reference','record');
    const owner=part==='context'?document?.context:list(document?.[part!])[Number(t[0])],q=part==='context'?t:t.slice(1);
    if(!isKey&&q[0]==='provenance'&&num(q[1])&&q.length===3&&q[2]==='id'){const kind=owner?.provenance?.[Number(q[1])]?.kind;return result('reference',kind==='relation'?'relation':kind==='source'?'source':'other');}
  }
  if(p[0]==='organization'&&p[1]==='lineages'&&num(p[2])&&!isKey){const t=p.slice(3);
    if(t.length===2&&num(t[1])&&one(t[0],['skeletonIds','baseRelationIds']))return result('reference',t[0]==='skeletonIds'?'record':'relation');
    if(t[0]==='steps'&&num(t[1])&&(t.length===3&&one(t[2],['recordId','baseRelationId'])||t.length===4&&t[2]==='relationIds'&&num(t[3])))return result('reference',t[2]==='recordId'?'record':'relation');
  }
  if(knownPath(['workspace',...(p[0]==='contextVersions'?['contexts',...p.slice(1)]:p)],isKey))return value;
  // Known container keys are structural labels; unknown nested keys are not.
  if(isKey){
    if(p.length===1&&one(p[0],['schema','records','relations','sources','views','contexts','contextVersions','citations','sourceVersions','organization','exchange']))return value;
    if(p.length===1&&p[0]==='mailuoEditorPreferences'&&obj(workspace.mailuoEditorPreferences)&&workspace.mailuoEditorPreferences.format==='mailuo-editor-preferences'&&workspace.mailuoEditorPreferences.version===1)return value;
    if(p[0]==='sourceVersions'&&num(p[1])&&p.length===3&&p[2]==='pages')return value;
    if(p[0]==='citations'&&num(p[1])&&p.length===3&&one(p[2],['target','locator','originalLocator','history']))return value;
    if(p[0]==='citations'&&num(p[1])&&p.at(-1)==='range'&&(p.length===4&&one(p[2],['locator','originalLocator'])||p.length===5&&p[2]==='history'&&num(p[3])))return value;
    if(one(p[0],['records','relations'])&&num(p[1])&&p.length===3&&one(p[2],p[0]==='records'?['fields','mailuoFieldSources']:['fields','roles','mailuoRelationCompletion']))return value;
    if(p[0]==='schema'&&(p.length===2&&one(p[1],['recordTypes','relationTypes'])||num(p[2])&&p.length===4&&one(p[3],['roles','fields'])))return value;
    if(p[0]==='views'&&num(p[1])&&(p.length===3&&one(p[2],['positions','authoredDisplay','authoredStyles','contextLayouts','semanticProjection','contextProjection','spatial','presentation','crossScaleAnchors'])||p[2]==='authoredDisplay'&&p.length===4&&one(p[3],['layers','nodeDisplays','relationDisplays','transitions'])||p[2]==='authoredDisplay'&&p[3]==='relationDisplays'&&num(p[4])&&p.length===6&&one(p[5],['branches','mailuoVisibleSemanticIds'])))return value;
    if(p[0]==='views'&&num(p[1])&&p[2]==='authoredStyles'&&p.length===4&&one(p[3],['node','edge']))return value;
    if(p[0]==='views'&&num(p[1])&&p[2]==='authoredStyles'&&one(p[3],['node','edge'])){
      const t=p.slice(4);
      if(t.length===1&&one(t[0],['defaults','layers','rules','displays'])||
        one(t[0],['layers','rules','displays'])&&num(t[1])&&t.length===3&&t[2]==='style'||
        t[0]==='rules'&&num(t[1])&&t.length===3&&t[2]==='match'||
        p[3]==='edge'&&t[0]==='displays'&&num(t[1])&&(t.length===3&&t[2]==='branches'||t.length===5&&t[2]==='branches'&&num(t[3])&&t[4]==='style'))return value;
    }
  }
  return opaque;
}
