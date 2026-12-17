import {existingSemantics} from '../../dist/core-model/src/relation-semantics.js';
import {classifyWorkspaceOccurrence} from '../../dist/workspace-commands/src/workspace-identity-classification.js';

const list = value => Array.isArray(value) ? value : [];
const copy = value => structuredClone(value);
const pointer = path => '/' + path.map(part => String(part).replaceAll('~','~0').replaceAll('/','~1')).join('/');
const participantIds = relation => [...new Set([relation.roles, ...list(relation.mailuoSemantics?.items).map(item => item.roles)]
  .flatMap(roles => Object.values(roles ?? {}).flatMap(list)))];

/** Read-only context from a project_snapshot workspace. Paths are JSON pointers into that snapshot. */
export function relationContext(workspace, {relationId, recordId} = {}) {
  const chosen=[relationId,recordId].filter(id=>id!==undefined);
  if(chosen.length!==1||typeof chosen[0]!=='string'||!chosen[0].trim())
    throw Error('请指定一个关系或记录 ID。');
  const records = list(workspace.records), allRelations = list(workspace.relations);
  if (relationId && !allRelations.some(item => item.id === relationId)) throw Error(`找不到关系 ${relationId}`);
  if (recordId && !records.some(item => item.id === recordId)) throw Error(`找不到记录 ${recordId}`);
  const selected = allRelations.filter(item => relationId ? item.id === relationId : participantIds(item).includes(recordId));
  const recordById = new Map(records.map(record => [record.id, record]));
  const ids = new Set(selected.flatMap(participantIds));
  if (recordId) ids.add(recordId);
  const summary = id => {
    const record = recordById.get(id);
    return record ? {id, typeId:record.typeId, name:typeof record.fields?.name === 'string' ? record.fields.name : id} : {id, missing:true};
  };
  const references = new Map(selected.map(item => [item.id, []]));
  const sources = new Set();
  const evidence = new Map(selected.map(item => [item.id, []]));
  const selectedIndexes = new Set(allRelations.flatMap((item,i) => references.has(item.id) ? [i] : []));
  function walk(value, path = []) {
    if (typeof value === 'string') {
      // Classify only possible matches. Full text, source versions and other
      // records can dominate a project and are never scanned for substrings.
      const basis=path.at(-1)==='basis' && path[0]==='views' && value.startsWith('relation:');
      const selectedRelation=path[0]==='relations' && selectedIndexes.has(Number(path[1]));
      if(!selectedRelation&&!references.has(value)&&!basis)return;
      const occurrence = classifyWorkspaceOccurrence(workspace, path, false);
      if (occurrence.kind !== 'reference') return;
      if (occurrence.domain === 'source' && selectedRelation) sources.add(value);
      if (occurrence.domain !== 'relation' || path[0] === 'contextVersions') return;
      const id = basis ? value.slice('relation:'.length) : value;
      if (!references.has(id)) return;
      references.get(id).push({path:pointer(path), value});
      let owner;
      if (path[0] === 'citations') owner = workspace.citations?.[Number(path[1])];
      if (path[0] === 'contexts' && ['claims','anchors'].includes(path[2])) owner = workspace.contexts?.[Number(path[1])]?.[path[2]]?.[Number(path[3])];
      const ownerPath=owner && pointer(path.slice(0,path[0] === 'citations' ? 2 : 4));
      if (owner && !evidence.get(id).some(entry => entry.path === ownerPath)) {
        evidence.get(id).push({path:ownerPath, value:copy(owner)});
        if (path[0] === 'citations') for (const locator of [owner.locator, owner.originalLocator, ...list(owner.history)]) if (locator?.sourceId) sources.add(locator.sourceId);
        if (path[0] === 'contexts') for (const sourceId of list(owner.evidence?.sourceIds)) sources.add(sourceId);
      }
      return;
    }
    if (Array.isArray(value)) value.forEach((item, i) => walk(item, [...path, String(i)]));
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
  }
  if(selected.length)for(const [key,value] of Object.entries(workspace)){
    if(!['contextVersions','sourceVersions','sources','schema','records'].includes(key))walk(value,[key]);
  }
  const relations = selected.map(relation => {
    const {id,typeId,schemaVersion,revision,roles,fields,legacy,mailuoRelationCompletion,mailuoSemantics} = relation;
    const semantics = existingSemantics(relation);
    const displays = [];
    for (const view of list(workspace.views)) {
      const authored = view.authoredDisplay;
      if (authored?.format !== 'mailuo-authored-display' || authored.version !== 1) continue;
      for (const display of list(authored.relationDisplays).filter(item => item.relationId === id)) {
        const layer = list(authored.layers).find(item => item.id === display.layerId);
        displays.push({view:{id:view.id,label:view.label ?? view.id},layer:layer ? {id:layer.id,name:layer.name ?? layer.id,visible:layer.visible} : {id:display.layerId,missing:true},display:copy(display)});
      }
    }
    return {id,typeId,schemaVersion,...(revision !== undefined ? {revision} : {}),
      roles:copy(roles),fields:copy(fields),...(legacy !== undefined ? {legacy:copy(legacy)} : {}),
      ...(mailuoRelationCompletion !== undefined ? {mailuoRelationCompletion:copy(mailuoRelationCompletion)} : {}),
      ...(mailuoSemantics ? {sourceRelationIds:copy(mailuoSemantics.sourceRelationIds)} : {}),
      semantics,participants:participantIds(relation).map(summary),displays,
      references:references.get(id),evidence:evidence.get(id)};
  });
  const matchedSources=list(workspace.sources).filter(source=>sources.has(source.id));
  const found=new Set(matchedSources.map(source=>source.id));
  return {
    query:relationId ? {relationId} : {recordId},relations,
    records:[...ids].map(id=>{
      const note=recordById.get(id)?.mailuoNote;
      return {...summary(id),...(typeof note==='string'?{note}:{})};
    }),
    recordTypes:copy(list(workspace.schema?.recordTypes)),
    relationTypes:copy(list(workspace.schema?.relationTypes)),
    sources:copy(matchedSources),missingSourceIds:[...sources].filter(id=>!found.has(id)),
    referenceCoverage:'仅列出能定位到的当前结构化引用。未检查自由文本、归档版本和未知扩展。'
  };
}
