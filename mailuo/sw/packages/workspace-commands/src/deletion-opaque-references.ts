import {readFusionAliases} from './fusion-alias.js';

/** Scan the planned result, including unknown keys, for identities that would be removed. */
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** These are immutable recovery resources. References inside them describe their original state. */
function archived(path:readonly string[]):boolean{
  if(path[0]==='contextVersions')return true;
  if(path[0]==='exchange'&&['origin','directory','displacedRoot'].includes(path[1]??''))return true;
  // Source text and quoted excerpts are historical content, not live identity references.
  if(path[0]==='sourceVersions'&&path[2]==='pages'&&path[4]==='text')return true;
  if(path[0]==='citations'&&path.at(-1)==='excerpt'&&
    ['locator','originalLocator','history'].includes(path[2]??''))return true;
  return false;
}

/** A branch ID is scoped to a display. A role name or another branch may have the same spelling. */
function knownBranchName(path:readonly string[],keyOccurrence:boolean):boolean{
  if(path.some(part=>part.includes('/')))return false;
  const s=path.join('/');
  if(keyOccurrence&&/^schema\/relationTypes\/\d+\/roles\/[^/]+$/.test(s))return true;
  if(keyOccurrence&&/^relations\/\d+\/roles\/[^/]+$/.test(s))return true;
  if(keyOccurrence&&/^citations\/\d+\/target$/.test(s))return true;
  if(!keyOccurrence&&/^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s))return true;
  if(!keyOccurrence&&/^relations\/\d+\/mailuoRelationCompletion\/missing\/\d+\/role$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/(?:recordTypes|relationTypes)\/\d+\/(?:id|label)$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/(?:id|label|dataType)$/.test(s))return true;
  if(!keyOccurrence&&/^schema\/relationTypes\/\d+\/roles\/[^/]+\/(?:label|allowedTypes\/\d+)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/(?:id|role)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredDisplay\/(?:layers|nodeDisplays|relationDisplays|transitions)\/\d+\/(?:id|name)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/displays\/\d+\/branches\/\d+\/branchId$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/.+\/direction\/(?:fromRole|toRole)$/.test(s))return true;
  if(!keyOccurrence&&/^views\/\d+\/semanticProjection\/rules\/\d+\/id$/.test(s))return true;
  return false;
}

/**
 * The candidate is assembled from the proposed operations before publication. Its known live
 * references are also checked by assertDeletionReferences; this scan additionally catches
 * arbitrary extension keys and values without predicting every possible extension structure.
 */
export function opaqueDeletionReferences(input:Record<string,unknown>,candidate:Record<string,unknown>,
  entityIds:ReadonlySet<string>,viewIds:ReadonlyMap<string,ReadonlySet<string>>,
  branchIds:ReadonlySet<string>,nonBranchIds:ReadonlySet<string>,deletedRecordId:string,removedCitationIds:ReadonlySet<string>=new Set()):string[]{
  const paths=new Set<string>(),allIds=new Set([...entityIds,...nonBranchIds,...branchIds]);
  if(object(input.mailuoLocalSnapshot)&&input.mailuoLocalSnapshot.format==='mailuo-local-snapshot-session')
    paths.add('workspace.mailuoLocalSnapshot');
  function declaredField(path:readonly string[]):string|undefined{
    if(path.length!==4||!['records','relations'].includes(path[0]??'')||path[2]!=='fields')return;
    const owners=candidate[path[0]!];if(!Array.isArray(owners))return;
    const owner=owners[Number(path[1])];if(!object(owner)||typeof owner.typeId!=='string'||!object(candidate.schema))return;
    const definitions=candidate.schema[path[0]==='records'?'recordTypes':'relationTypes'];
    if(!Array.isArray(definitions))return;
    const type=definitions.find(item=>object(item)&&item.id===owner.typeId);
    if(!object(type)||!Array.isArray(type.fields))return;
    const field=type.fields.find(item=>object(item)&&item.id===path[3]);
    return object(field)&&typeof field.dataType==='string'?field.dataType:undefined;
  }
  function declaredFieldSource(path:readonly string[]):boolean{
    const record=Array.isArray(candidate.records)?candidate.records[Number(path[1])]:undefined,ext=object(record)?record.mailuoFieldSources:undefined;
    if(!object(record)||!object(ext)||ext.format!=='mailuo-field-sources'||ext.version!==1||!Array.isArray(ext.fields))return false;
    const entry=ext.fields[Number(path[4])],types=object(candidate.schema)?candidate.schema.recordTypes:undefined;
    const type=Array.isArray(types)?types.find(value=>object(value)&&value.id===record.typeId):undefined;
    return object(entry)&&typeof entry.fieldId==='string'&&Array.isArray(entry.sourceIds)&&object(type)&&Array.isArray(type.fields)&&
      type.fields.some(field=>object(field)&&field.id===entry.fieldId);
  }
  // These are property names in specific, recognized structures, not arbitrary
  // string keys. Dynamic maps (positions, roles, fields and extensions) keep
  // their own reference rules; a name such as "y" inside an unknown extension is
  // therefore still examined.
  function knownStructuralKey(path:readonly string[]):boolean{
    const s=path.join('/'),n=(v:string|undefined)=>v!==undefined&&/^(0|[1-9]\d*)$/.test(v);
    if(path[0]==='views'&&n(path[1])&&path[2]==='positions'&&path.length===5&&['x','y'].includes(path[4]!))return true;
    // An opaque property can itself contain '/'; it must not impersonate a
    // known path after joining. Dynamic map keys are handled by segment below.
    if(path.some(part=>part.includes('/')))return false;
    if(path.length===1)return ['format','formatVersion','id','schema','records','relations','sources','views','exchange','contexts','contextVersions','sourceVersions','citations','organization','mailuoRecordSeparation','mailuoEditorPreferences','mailuoRecordFusionAliases'].includes(path[0]!);
    if(/^schema\/(?:recordTypes|relationTypes|presentation)$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/(?:id|version|label|fields)$/.test(s)||
      /^schema\/relationTypes\/\d+\/roles$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/(?:id|label|dataType|required|defaultValue|validation|presentation)$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/validation\/(?:min|max|minLength|maxLength|choices)$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/presentation\/(?:editorId|rendererId|group|order)$/.test(s)||
      /^schema\/relationTypes\/\d+\/roles\/[^/]+\/(?:min|max|allowedTypes|label)$/.test(s))return true;
    if(/^(?:records|relations)\/\d+\/(?:id|typeId|schemaVersion|fields|revision|legacy)$/.test(s)||
      /^records\/\d+\/mailuoFieldSources$/.test(s)||/^relations\/\d+\/(?:roles|mailuoRelationCompletion)$/.test(s)||
      /^relations\/\d+\/mailuoRelationCompletion\/(?:format|version|status|missing)$/.test(s)||
      /^relations\/\d+\/mailuoRelationCompletion\/missing\/\d+\/(?:role|minimum|actual)$/.test(s))return true;
    if(/^records\/\d+\/mailuoFieldSources\//.test(s)){
      const records=candidate.records,record=Array.isArray(records)?records[Number(path[1])]:undefined,ext=object(record)?record.mailuoFieldSources:undefined;
      if(object(ext)&&ext.format==='mailuo-field-sources'&&ext.version===1&&
        (/^records\/\d+\/mailuoFieldSources\/(?:format|version|fields)$/.test(s)||
         /^records\/\d+\/mailuoFieldSources\/fields\/\d+\/(?:fieldId|sourceIds)$/.test(s)&&declaredFieldSource(path)))return true;
    }
    if(/^sources\/\d+\/(?:id|title|note|date|evidence_level|url|uri|archive_id)$/.test(s)||
      /^sourceVersions\/\d+\/(?:sourceId|versionId|label|pages)$/.test(s)||
      /^sourceVersions\/\d+\/pages\/\d+\/(?:pageId|text)$/.test(s)||
      /^citations\/\d+\/(?:id|target|locator|originalLocator|history|status)$/.test(s)||
      /^citations\/\d+\/target\/(?:kind|id)$/.test(s)||
      /^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/(?:sourceId|versionId|pageId|range|excerpt)$/.test(s)||
      /^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/range\/(?:start|end)$/.test(s)||
      /^exchange\/(?:format|version|origin|directory|displacedRoot)$/.test(s))return true;
    if(/^mailuoRecordSeparation\/(?:format|version|pairs)$/.test(s)){
      const ext=candidate.mailuoRecordSeparation;
      return object(ext)&&ext.format==='mailuo-record-separation'&&ext.version===1;
    }
    if(/^mailuoRecordFusionAliases\/(?:format|version|aliases|aliases\/\d+\/(?:from|to|source)|aliases\/\d+\/source\/(?:name|typeLabel|display)|aliases\/\d+\/source\/display\/(?:viewName|layerName|position)|aliases\/\d+\/source\/display\/position\/(?:x|y))$/.test(s)){
      try{if(candidate.mailuoRecordFusionAliases===undefined)return false;readFusionAliases(candidate.mailuoRecordFusionAliases);return true;}catch{return false;}
    }
    if(/^mailuoEditorPreferences\/(?:format|version|schemaDropReminderDisabled)$/.test(s)){
      const ext=candidate.mailuoEditorPreferences;
      return object(ext)&&ext.format==='mailuo-editor-preferences'&&ext.version===1;
    }
    if(path[0]==='organization'&&object(candidate.organization)&&Array.isArray(candidate.organization.lineages)){
      return /^organization\/(?:version|lineages)$/.test(s)||
        /^organization\/lineages\/\d+\/(?:id|label|skeletonIds|baseRelationIds|steps|provenance|coverageGaps)$/.test(s)||
        /^organization\/lineages\/\d+\/steps\/\d+\/(?:recordId|role|baseRelationId|order|placement|relationIds|provenance|coverageGaps)$/.test(s)||
        /^organization\/lineages\/\d+\/(?:provenance|steps\/\d+\/provenance)\/\d+\/(?:sourceId|claim)$/.test(s);
    }
    if(path[0]==='contexts'&&n(path[1])){
      const document=Array.isArray(candidate.contexts)?candidate.contexts[Number(path[1])]:undefined;
      if(!object(document)||document.format!=='mailuo-research-context'||document.formatVersion!=='0.1')return false;
      return /^contexts\/\d+\/(?:format|formatVersion|context|sections|memberships|claims|anchors|paths|views|episodes)$/.test(s)||
        /^contexts\/\d+\/context\/(?:id|typeId|label|description|scope|focusRecordIds|activityRecordIds|claimIds|sourceIds|sectionIds|pathIds|anchorIds|viewIds|macroAnchorIds|status|author|version|createdAt|updatedAt|revisionHistory|provenance|coverageGaps)$/.test(s)||
        /^contexts\/\d+\/context\/scope\/(?:timeRange|regions|keywords)$/.test(s)||
        /^contexts\/\d+\/context\/revisionHistory\/\d+\/(?:revision|author|at|summary|ops)$/.test(s)||
        /^contexts\/\d+\/sections\/\d+\/(?:id|contextId|typeId|label|description|order|parentSectionId|membershipIds|pathIds|coverageGaps)$/.test(s)||
        /^contexts\/\d+\/memberships\/\d+\/(?:id|contextId|sectionId|subject|role|reason|order|status|provenance|addedBy|addedAt)$/.test(s)||
        /^contexts\/\d+\/claims\/\d+\/(?:id|contextId|subjectIds|activityIds|statement|evidence|interpretation|reviewStatus|author|createdAt|provenance)$/.test(s)||
        /^contexts\/\d+\/anchors\/\d+\/(?:id|contextId|subject|macroRecordId|basis|relationIds|reason|weight|status|provenance)$/.test(s)||
        /^contexts\/\d+\/paths\/\d+\/(?:id|contextId|label|steps|order|provenance)$/.test(s)||
        /^contexts\/\d+\/views\/\d+\/(?:id|contextId|label|level|visibleSectionIds|visibleMembershipIds|layoutHints)$/.test(s)||
        /^contexts\/\d+\/episodes\/\d+\/(?:id|sectionId|label|question|membershipIds|claimIds)$/.test(s)||
        /^contexts\/\d+\/(?:memberships|anchors)\/\d+\/subject\/(?:kind|id)$/.test(s)||
        /^contexts\/\d+\/claims\/\d+\/evidence\/(?:sourceIds|relationIds|note)$/.test(s)||
        /^contexts\/\d+\/paths\/\d+\/steps\/\d+\/(?:sectionId|membershipId|note)$/.test(s)||
        /^contexts\/\d+\/(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/(?:kind|id|note)$/.test(s);
    }
    if(path[0]!=='views'||!n(path[1]))return false;
    if(path.length===3&&['id','label','positions','authoredDisplay','authoredStyles','spatial','semanticProjection','crossScaleAnchors','contextLayouts'].includes(path[2]!))return true;
    if(path[2]==='contextLayouts'&&path.length===5&&['algorithm','positions','fixed'].includes(path[4]!))return true;
    if(path[2]==='contextLayouts'&&path.length===7&&['positions','fixed'].includes(path[4]!)&&['x','y'].includes(path[6]!))return true;
    const view=Array.isArray(candidate.views)?candidate.views[Number(path[1])]:undefined;
    if(!object(view))return false;
    if(path[2]==='authoredDisplay'){
      const config=view.authoredDisplay;if(!object(config)||config.format!=='mailuo-authored-display'||config.version!==1)return false;
      if(/^views\/\d+\/authoredDisplay\/layers\/\d+\/mailuoLayerDepth\/(?:format|version|depth)$/.test(s)){
        const layer=Array.isArray(config.layers)?config.layers[Number(path[4])]:undefined,depth=object(layer)?layer.mailuoLayerDepth:undefined;
        return object(depth)&&depth.format==='mailuo-authored-layer-depth'&&depth.version===1;
      }
      return /^views\/\d+\/authoredDisplay\/(?:format|version|layers|nodeDisplays|relationDisplays|transitions)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/layers\/\d+\/(?:id|name|visible|mailuoLayerDepth)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/(?:id|entityId|layerId|position|fixed)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/position\/(?:x|y)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/(?:id|relationId|layerId|branches)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/(?:id|role|participantId|nodeDisplayId)$/.test(s)||
        /^views\/\d+\/authoredDisplay\/transitions\/\d+\/(?:id|upperNodeDisplayId|lowerNodeDisplayId)$/.test(s);
    }
    if(path[2]==='authoredStyles'){
      const config=view.authoredStyles;if(!object(config)||config.format!=='mailuo-authored-styles'||config.version!==1)return false;
      return /^views\/\d+\/authoredStyles\/(?:format|version|node|edge)$/.test(s)||
        /^views\/\d+\/authoredStyles\/(?:node|edge)\/(?:defaults|layers|rules|displays)$/.test(s)||
        /^views\/\d+\/authoredStyles\/(?:node|edge)\/layers\/\d+\/(?:layerId|style)$/.test(s)||
        /^views\/\d+\/authoredStyles\/(?:node|edge)\/rules\/\d+\/(?:id|priority|match|style)$/.test(s)||
        /^views\/\d+\/authoredStyles\/(?:node|edge)\/rules\/\d+\/match\/(?:layerId|typeId|field)$/.test(s)||
        /^views\/\d+\/authoredStyles\/(?:node|edge)\/rules\/\d+\/match\/field\/(?:fieldId|equals)$/.test(s)||
        /^views\/\d+\/authoredStyles\/node\/displays\/\d+\/(?:nodeDisplayId|style)$/.test(s)||
        /^views\/\d+\/authoredStyles\/edge\/displays\/\d+\/(?:displayId|style|branches)$/.test(s)||
        /^views\/\d+\/authoredStyles\/edge\/displays\/\d+\/branches\/\d+\/(?:branchId|style)$/.test(s)||
        /^views\/\d+\/authoredStyles\/node\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style)\/(?:shape|fill|stroke|labels)$/.test(s)||
        /^views\/\d+\/authoredStyles\/edge\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style|displays\/\d+\/branches\/\d+\/style)\/(?:line|widthPx|color|lightness|opacity|name|direction|roleLabels)$/.test(s)||
        /^views\/\d+\/authoredStyles\/edge\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style|displays\/\d+\/branches\/\d+\/style)\/(?:widthPx\/(?:fieldId|domain|rangePx|fallback)|direction\/(?:fromRole|toRole))$/.test(s)||
        /^views\/\d+\/authoredStyles\/node\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style)\/labels\/(?:overview|detail|selected)(?:\/(?:fields|separator|fallback)|\/fields\/\d+\/(?:fieldId|fallback))?$/.test(s);
    }
    return false;
  }
  function knownTextOrScopedIdentity(path:readonly string[],isKey:boolean,id:string):boolean{
    if(isKey&&knownStructuralKey(path))return true;
    const scopedPath=path.join('/');
    if(path[0]==='views'&&path[2]==='contextLayouts'&&path.length===4&&isKey)return true; // context identity, not a record
    if(path[0]==='views'&&path[2]==='contextLayouts'&&['positions','fixed'].includes(path[4]??'')&&path.length===6&&isKey)return id!==deletedRecordId;
    if(!isKey&&/^mailuoRecordFusionAliases\/aliases\/\d+\/(?:from|to)$/.test(scopedPath)){
      try{const entries=readFusionAliases(candidate.mailuoRecordFusionAliases),entry=entries[Number(path[2])];
        if(entry&&entry[path[3] as 'from'|'to']===id)return true;
      }catch{/* malformed mapping is an opaque reference */}
    }
    if(!isKey&&/^mailuoRecordFusionAliases\/aliases\/\d+\/source\/(?:name|typeLabel|display\/(?:viewName|layerName))$/.test(scopedPath)){
      try{readFusionAliases(candidate.mailuoRecordFusionAliases);return true;}catch{/* malformed mapping is an opaque reference */}
    }
    if(isKey&&path[0]==='views'&&/^(0|[1-9]\d*)$/.test(path[1]??'')&&path[2]==='positions'&&path.length===4)return id!==deletedRecordId;
    if(!isKey&&path.length===5&&['records','relations'].includes(path[0]??'')&&path[2]==='fields'&&
      /^(0|[1-9]\d*)$/.test(path[4]??'')&&declaredField(path.slice(0,4))==='source-reference-list')return true;
    const field=declaredField(path);
    if(field){
      if(isKey)return true; // This is a declared field name, not an object reference.
      if(['string','text','enum','source-reference'].includes(field))return true;
      if(field==='record-reference')return id!==deletedRecordId;
    }
    if(path.some(part=>part.includes('/')))return false;
    if(!isKey&&/^records\/\d+\/mailuoFieldSources\/fields\/\d+\/(?:fieldId|sourceIds\/\d+)$/.test(scopedPath)&&declaredFieldSource(path))return true;
    if(!isKey&&/^mailuoRecordSeparation\/pairs\/\d+\/[01]$/.test(scopedPath)&&id!==deletedRecordId){
      const ext=candidate.mailuoRecordSeparation;
      if(object(ext)&&ext.format==='mailuo-record-separation'&&ext.version===1&&Array.isArray(candidate.records)&&
        candidate.records.some(record=>object(record)&&record.id===id))return true;
    }
    const s=path.join('/');
    if(!isKey&&/^contexts\/\d+\/(?:context\/(?:id|typeId|claimIds\/\d+|sectionIds\/\d+|pathIds\/\d+|anchorIds\/\d+|viewIds\/\d+)|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+\/(?:id|contextId|sectionId|parentSectionId)|(?:sections|episodes)\/\d+\/(?:membershipIds|pathIds|claimIds)\/\d+|views\/\d+\/(?:visibleSectionIds|visibleMembershipIds)\/\d+|paths\/\d+\/steps\/\d+\/(?:sectionId|membershipId))$/.test(s))return true;
    if(!isKey&&/^contexts\/\d+\/(?:context\/(?:status|createdAt|updatedAt|coverageGaps\/\d+|scope\/(?:timeRange|regions\/\d+|keywords\/\d+)|revisionHistory\/\d+\/(?:author|at|summary))|sections\/\d+\/(?:typeId|coverageGaps\/\d+)|memberships\/\d+\/(?:role|status|addedBy|addedAt|subject\/kind)|anchors\/\d+\/(?:basis|status|subject\/kind)|claims\/\d+\/(?:reviewStatus|author|createdAt|evidence\/note)|views\/\d+\/level|(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/kind)$/.test(s))return true;
    if(!isKey&&path[0]==='views'&&path[2]==='contextLayouts'&&path.length===5&&path[4]==='algorithm')return true;
    if(!isKey&&/^contexts\/\d+\/(?:memberships|anchors)\/\d+\/subject\/id$/.test(s)){
      const doc=Array.isArray(candidate.contexts)?candidate.contexts[Number(path[1])]:undefined;
      const list=object(doc)?doc[path[2]!]:undefined,entry=Array.isArray(list)?list[Number(path[3])]:undefined;
      if(object(entry)&&object(entry.subject)&&['claim','section'].includes(String(entry.subject.kind)))return true;
    }
    if(!isKey&&/^(?:records|relations)\/\d+\/typeId$/.test(s)&&object(candidate.schema)){
      const types=candidate.schema[path[0]==='records'?'recordTypes':'relationTypes'];
      if(Array.isArray(types)&&types.some(type=>object(type)&&type.id===id))return true;
    }
    if(!isKey&&/^relations\/\d+\/mailuoRelationCompletion\/missing\/\d+\/role$/.test(s)&&object(candidate.schema)){
      const relation=Array.isArray(candidate.relations)?candidate.relations[Number(path[1])]:undefined;
      const marker=object(relation)?relation.mailuoRelationCompletion:undefined,types=candidate.schema.relationTypes;
      const type=object(relation)&&Array.isArray(types)?types.find(value=>object(value)&&value.id===relation.typeId):undefined;
      if(object(marker)&&marker.format==='mailuo-relation-completion'&&marker.version===1&&object(type)&&object(type.roles)&&Object.hasOwn(type.roles,id))return true;
    }
    if(!isKey&&/^schema\/relationTypes\/\d+\/roles\/[^/]+\/allowedTypes\/\d+$/.test(s))return true;
    const styleView=path[0]==='views'&&Array.isArray(candidate.views)?candidate.views[Number(path[1])]:undefined;
    const styleValue=object(styleView)?styleView.authoredStyles:undefined;
    const recognizedStyle=object(styleValue)&&styleValue.format==='mailuo-authored-styles'&&styleValue.version===1;
    const displayValue=object(styleView)?styleView.authoredDisplay:undefined;
    if(!isKey&&object(displayValue)&&displayValue.format==='mailuo-authored-display'&&displayValue.version===1){
      if((/^views\/\d+\/authoredDisplay\/(?:nodeDisplays|relationDisplays)\/\d+\/layerId$/.test(s)||
        recognizedStyle&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/(?:layers\/\d+\/layerId|rules\/\d+\/match\/layerId)$/.test(s))&&
        Array.isArray(displayValue.layers)&&displayValue.layers.some(layer=>object(layer)&&layer.id===id))return true;
      if(recognizedStyle&&/^views\/\d+\/authoredStyles\/node\/displays\/\d+\/nodeDisplayId$/.test(s)&&
        Array.isArray(displayValue.nodeDisplays)&&displayValue.nodeDisplays.some(node=>object(node)&&node.id===id))return true;
      if(recognizedStyle&&/^views\/\d+\/authoredStyles\/edge\/displays\/\d+\/displayId$/.test(s)&&
        Array.isArray(displayValue.relationDisplays)&&displayValue.relationDisplays.some(display=>object(display)&&display.id===id))return true;
      const edge=recognizedStyle&&object(styleValue.edge)?styleValue.edge:undefined;
      if(edge&&/^views\/\d+\/authoredStyles\/edge\/displays\/\d+\/branches\/\d+\/branchId$/.test(s)&&Array.isArray(edge.displays)){
        const entry=edge.displays[Number(path[5])],display=Array.isArray(displayValue.relationDisplays)?displayValue.relationDisplays.find(value=>object(value)&&value.id===entry?.displayId):undefined;
        if(object(display)&&Array.isArray(display.branches)&&display.branches.some(branch=>object(branch)&&branch.id===id))return true;
      }
    }
    // A label/rule's field ID and literal fallback are scoped to the schema or
    // presentation, even when their string happens to equal a record ID.
    if(!isKey&&recognizedStyle&&/^views\/\d+\/authoredStyles\/node\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style)\/labels\/(?:overview|detail|selected)\/(?:separator|fallback|fields\/\d+\/(?:fieldId|fallback))$/.test(s))return true;
    if(!isKey&&recognizedStyle&&/^views\/\d+\/authoredStyles\/(?:node|edge)\/rules\/\d+\/match\/(?:typeId|field\/fieldId)$/.test(s))return true;
    if(!isKey&&recognizedStyle&&/^views\/\d+\/authoredStyles\/edge\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style|displays\/\d+\/branches\/\d+\/style)\/(?:widthPx\/fieldId|direction\/(?:fromRole|toRole))$/.test(s))return true;
    if(isKey&&/^schema\/relationTypes\/\d+\/roles\/[^/]+$/.test(s))return true;
    if(isKey&&/^relations\/\d+\/roles\/[^/]+$/.test(s))return true;
    if(isKey&&/^contexts\/\d+\/context\/(?:label|description|author)$/.test(s))return true;
    if(isKey&&/^views\/\d+\/positions\/[^/]+$/.test(s)&&id!==deletedRecordId)return true;
    if(isKey)return false;
    // These positions refer to records even if an unrelated relation or display has the same ID.
    if(id!==deletedRecordId&&(/^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s)||
      /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/entityId$/.test(s)||
      /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/participantId$/.test(s)||
      /^organization\/lineages\/\d+\/(?:skeletonIds\/\d+|steps\/\d+\/recordId)$/.test(s)||
      /^contexts\/\d+\/(?:context\/(?:focusRecordIds|activityRecordIds|macroAnchorIds)\/\d+|claims\/\d+\/(?:subjectIds|activityIds)\/\d+|anchors\/\d+\/(?:macroRecordId|subject\/id)|memberships\/\d+\/subject\/id)$/.test(s)))return true;
    if(/^contexts\/\d+\/(?:context\/sourceIds|claims\/\d+\/evidence\/sourceIds)\/\d+$/.test(s))return true;
    if(/^citations\/\d+\/target\/id$/.test(s)&&Array.isArray(candidate.citations)){
      const citation=candidate.citations[Number(path[1])];
      if(object(citation)&&object(citation.target)){
        if(citation.target.kind==='record'&&id!==deletedRecordId)return true;
        if(citation.target.kind==='relation'&&Array.isArray(candidate.relations)&&
          candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
      }
    }
    if(/^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/relationId$/.test(s)&&Array.isArray(candidate.relations)&&
      candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
    if(/^contexts\/\d+\/(?:anchors\/\d+\/relationIds|claims\/\d+\/evidence\/relationIds)\/\d+$/.test(s)&&
      Array.isArray(candidate.relations)&&candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
    if(/^contexts\/\d+\/(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/id$/.test(s)){
      let entry:unknown=candidate;
      for(const part of path.slice(0,-1))entry=Array.isArray(entry)?entry[Number(part)]:object(entry)?entry[part]:undefined;
      if(object(entry)&&entry.kind==='relation'&&Array.isArray(candidate.relations)&&
        candidate.relations.some(relation=>object(relation)&&relation.id===id))return true;
      if(object(entry)&&entry.kind==='source'&&Array.isArray(candidate.sources)&&
        candidate.sources.some(source=>object(source)&&source.id===id))return true;
      if(object(entry)&&entry.kind==='editorial')return true;
      const doc=Array.isArray(candidate.contexts)?candidate.contexts[Number(path[1])]:undefined;
      if(object(entry)&&entry.kind==='anchor'&&object(doc)&&Array.isArray(doc.anchors)&&doc.anchors.some(anchor=>object(anchor)&&anchor.id===id))return true;
    }
    if(/^views\/\d+\/authoredDisplay\/(?:transitions\/\d+\/(?:upperNodeDisplayId|lowerNodeDisplayId)|relationDisplays\/\d+\/branches\/\d+\/nodeDisplayId)$/.test(s)&&
      Array.isArray(candidate.views)){
      const view=candidate.views[Number(path[1])];
      if(object(view)&&object(view.authoredDisplay)&&Array.isArray(view.authoredDisplay.nodeDisplays)&&
        view.authoredDisplay.nodeDisplays.some(node=>object(node)&&node.id===id))return true;
    }
    if(/^citations\/\d+\/id$/.test(s)&&!removedCitationIds.has(id))return true;
    return /^sources\/\d+\/(?:title|note|date|evidence_level|url|uri|archive_id)$/.test(s)||
      /^sources\/\d+\/id$/.test(s)||/^sourceVersions\/\d+\/(?:sourceId|versionId|pages\/\d+\/pageId)$/.test(s)||
      /^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/(?:sourceId|versionId|pageId)$/.test(s)||
      /^views\/\d+\/authoredStyles\/edge\/(?:defaults|layers\/\d+\/style|rules\/\d+\/style|displays\/\d+\/style|displays\/\d+\/branches\/\d+\/style)\/name$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/(?:id|label)$/.test(s)||
      /^schema\/(?:recordTypes|relationTypes)\/\d+\/fields\/\d+\/(?:id|label|dataType)$/.test(s)||
      /^schema\/relationTypes\/\d+\/roles\/[^/]+\/(?:label|allowedTypes\/\d+)$/.test(s)||
      /^(?:records|relations)\/\d+\/id$/.test(s)||/^views\/\d+\/(?:id|label)$/.test(s)||
      /^organization\/lineages\/\d+\/label$/.test(s)||
      /^contexts\/\d+\/context\/(?:label|description|author)$/.test(s)||
      /^contexts\/\d+\/(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+\/(?:label|description|reason|statement|interpretation|question)$/.test(s)||
      /^sourceVersions\/\d+\/label$/.test(s)||
      /^contexts\/\d+\/(?:context|(?:sections|memberships|claims|anchors|paths|views|episodes)\/\d+)\/provenance\/\d+\/note$/.test(s)||
      /^contexts\/\d+\/paths\/\d+\/steps\/\d+\/note$/.test(s)||
      /^views\/\d+\/authoredDisplay\/(?:layers|nodeDisplays|relationDisplays|transitions)\/\d+\/(?:id|name)$/.test(s)||
      /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/branches\/\d+\/(?:id|role)$/.test(s);
  }
  function check(id:string,path:string[],isKey:boolean,ids:ReadonlySet<string>){
    if(!ids.has(id))return;
    if(knownTextOrScopedIdentity(path,isKey,id))return;
    // A citation ID and a live record/source ID may legitimately have the same spelling.
    // These schema-defined positions refer to those other resources, not to citations.
    if(removedCitationIds.has(id)&&!entityIds.has(id)){
      const s=path.join('/');
      if(isKey&&/^views\/\d+\/positions\/[^/]+$/.test(s))return;
      if(!isKey&&(/^(?:records|relations|sources)\/\d+\/id$/.test(s)||
        /^relations\/\d+\/roles\/[^/]+\/\d+$/.test(s)||/^sourceVersions\/\d+\/sourceId$/.test(s)||
        /^citations\/\d+\/target\/id$/.test(s)||/^citations\/\d+\/(?:locator|originalLocator|history\/\d+)\/sourceId$/.test(s)||
        /^views\/\d+\/authoredDisplay\/nodeDisplays\/\d+\/entityId$/.test(s)||
        /^views\/\d+\/authoredDisplay\/relationDisplays\/\d+\/(?:relationId|branches\/\d+\/participantId)$/.test(s)))return;
    }
    if(branchIds.has(id)&&!entityIds.has(id)&&!nonBranchIds.has(id)&&knownBranchName(path,isKey))return;
    paths.add('workspace.'+path.join('.'));
  }
  // These are structural boundaries, not assumptions about fields inside an extension.
  // Unknown children are scanned as whole subtrees, so references split across
  // nested objects or arrays are considered together without joining local displays.
  const index=(value:string|undefined)=>value!==undefined&&/^(0|[1-9]\d*)$/.test(value);
  function styleContainer(tail:string[]):boolean{
    if(!tail.length)return true;
    if(tail.length===1&&['widthPx','direction','labels'].includes(tail[0]!))return true;
    if(tail[0]!=='labels'||!['overview','detail','selected'].includes(tail[1]??''))return false;
    return tail.length===2||tail.length===3&&tail[2]==='fields'||
      tail.length===4&&tail[2]==='fields'&&index(tail[3]);
  }
  function viewContainer(view:Record<string,unknown>,tail:string[]):boolean{
    if(!tail.length)return true;
    if(tail[0]==='positions')return tail.length<=2;
    if(tail[0]==='contextLayouts')return tail.length<=2||tail.length<=4&&['positions','fixed'].includes(tail[2]??'');
    if(tail[0]==='authoredDisplay'){
      const config=view.authoredDisplay;
      if(!object(config)||config.format!=='mailuo-authored-display'||config.version!==1)return false;
      if(tail.length===1)return true;
      if(!['layers','nodeDisplays','relationDisplays','transitions'].includes(tail[1]??''))return false;
      if(tail.length===2||tail.length===3&&index(tail[2]))return true;
      if(tail[1]==='nodeDisplays'&&index(tail[2])&&tail.length===4&&tail[3]==='position')return true;
      return tail[1]==='relationDisplays'&&index(tail[2])&&tail[3]==='branches'&&
        (tail.length===4||tail.length===5&&index(tail[4]));
    }
    if(tail[0]!=='authoredStyles')return false;
    const styles=view.authoredStyles;
    if(!object(styles)||styles.format!=='mailuo-authored-styles'||styles.version!==1)return false;
    if(tail.length===1)return true;
    if(!['node','edge'].includes(tail[1]??''))return false;
    if(tail.length===2)return true;
    if(tail[2]==='defaults')return styleContainer(tail.slice(3));
    if(!['layers','rules','displays'].includes(tail[2]??''))return false;
    if(tail.length===3)return true;
    if(!index(tail[3]))return false;
    if(tail.length===4)return true;
    if(tail[4]==='style')return styleContainer(tail.slice(5));
    if(tail[2]==='rules'&&tail[4]==='match')return tail.length===5||tail.length===6&&tail[5]==='field';
    if(tail[2]!=='displays'||tail[4]!=='branches')return false;
    if(tail.length===5)return true;
    if(!index(tail[5]))return false;
    return tail.length===6||tail[6]==='style'&&styleContainer(tail.slice(7));
  }
  function scanForeignViewExtensions(view:Record<string,unknown>,viewIndex:number){
    if(typeof view.id!=='string')return;
    function inspect(value:unknown,path:string[],propertyKey?:string){
      const occurrences=new Map<string,number>();
      const add=(text:string)=>occurrences.set(text,(occurrences.get(text)??0)+1);
      if(propertyKey!==undefined)add(propertyKey);
      function collect(item:unknown):void{
        if(typeof item==='string'){add(item);return;}
        if(Array.isArray(item)){for(const child of item)collect(child);return;}
        if(object(item))for(const [key,child] of Object.entries(item)){add(key);collect(child);}
      }
      collect(value);
      for(const [target,removed] of viewIds){
        if(target===view.id||!occurrences.has(target))continue;
        if([...removed].some(id=>occurrences.has(id)&&(id!==target||(occurrences.get(id)??0)>1))){
          paths.add('workspace.'+path.join('.'));return;
        }
      }
    }
    function visit(value:unknown,tail:string[],propertyKey?:string):void{
      const path=['views',String(viewIndex),...tail];
      if(!viewContainer(view,tail)){inspect(value,path,propertyKey);return;}
      if(Array.isArray(value))value.forEach((item,i)=>visit(item,[...tail,String(i)]));
      else if(object(value)){
        // Direct opaque fields on a known object can jointly describe a link;
        // declared text and typed identities do not participate in that match.
        const direct=Object.fromEntries(Object.entries(value).filter(([key,item])=>typeof item==='string'&&
          !knownTextOrScopedIdentity([...path,key],false,item)));
        inspect(direct,path);
        for(const [key,item] of Object.entries(value))visit(item,[...tail,key],key);
      }
    }
    visit(view,[]);
  }
  function walk(value:unknown,path:string[],ids:ReadonlySet<string>){
    if(archived(path))return;
    if(typeof value==='string'){check(value,path,false,ids);return;}
    if(Array.isArray(value)){
      for(const [index,item] of value.entries()){
        let scope=ids;
        if(path.length===1&&path[0]==='views'&&object(item)&&typeof item.id==='string'){
          scanForeignViewExtensions(item,index);
          scope=new Set([...entityIds,...removedCitationIds,...viewIds.get(item.id)??[]]);
        }
        walk(item,[...path,String(index)],scope);
      }
      return;
    }
    if(!object(value))return;
    for(const [key,item] of Object.entries(value)){
      const next=[...path,key];if(archived(next))continue;
      check(key,next,true,ids);walk(item,next,ids);
    }
  }
  walk(candidate,[],allIds);
  return [...paths];
}
