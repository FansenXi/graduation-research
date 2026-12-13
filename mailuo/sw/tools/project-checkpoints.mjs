import {isDeepStrictEqual} from 'node:util';
import {encodeProject, replaceEditedProjectWorkspace} from '../dist/project-files/src/project-codec.js';

const collections = new Set(['records','relations','sources','views','contexts','contextVersions','sourceVersions','citations']);

function itemKey(resource, item) {
  if (item === null || typeof item !== 'object') return;
  if (resource === 'contexts') return item.context?.id;
  if (resource === 'contextVersions' && typeof item.context?.id === 'string')
    return JSON.stringify([item.context.id, item.context.version]);
  if (resource === 'sourceVersions' && typeof item.sourceId === 'string' && typeof item.versionId === 'string')
    return JSON.stringify([item.sourceId, item.versionId]);
  return item.id;
}

function indexItems(resource, items) {
  if (!Array.isArray(items)) return;
  const indexed = new Map();
  for (const item of items) {
    const id = itemKey(resource, item);
    if (typeof id !== 'string' || indexed.has(id)) return;
    indexed.set(id, item);
  }
  return indexed;
}

function describeChanges(current, target) {
  const result = [];
  for (const resource of new Set([...Object.keys(current), ...Object.keys(target)])) {
    if (isDeepStrictEqual(current[resource], target[resource]) && Object.hasOwn(current, resource) === Object.hasOwn(target, resource)) continue;
    const change = {resource, change:!Object.hasOwn(current,resource)?'added':!Object.hasOwn(target,resource)?'removed':'changed'};
    const before = collections.has(resource) && indexItems(resource, current[resource]);
    const after = collections.has(resource) && indexItems(resource, target[resource]);
    if (before && after) {
      const oldIds = [...before.keys()], newIds = [...after.keys()];
      change.added = newIds.filter(id => !before.has(id));
      change.removed = oldIds.filter(id => !after.has(id));
      change.updated = newIds.filter(id => before.has(id) && !isDeepStrictEqual(before.get(id),after.get(id)));
      change.reordered = !isDeepStrictEqual(oldIds.filter(id => after.has(id)), newIds.filter(id => before.has(id)));
    }
    result.push(change);
  }
  return result;
}

function info({id, name, revision, createdAt}) { return {id, name, revision, createdAt:createdAt??null}; }

export function createProjectCheckpoints({store,project,manifest=project.manifest,documentId=project.workspace.id,
  readOnly=project.unverifiedResources.length>0,loadProject=async()=>project}) {
  // The session chooses its own store and immutable original project resource bundle.
  async function inspect(expectedRevision) {
    const state = await store.inspect();
    if (state.record.workspaceId !== manifest.projectId || state.record.documentId !== documentId)
      throw Error('快照不属于当前项目');
    if (expectedRevision !== undefined && state.inspection.revision !== expectedRevision)
      throw Error('工作区在快照预览后发生变化，请重新预览。');
    return state;
  }
  function find(record, id) {
    const checkpoint = record.checkpoints.find(item => item.id === id);
    if (!checkpoint) throw Error('当前项目会话中找不到此快照。');
    return checkpoint;
  }
  async function exportWithInfo({id,expectedRevision}){
    const {record}=await inspect(expectedRevision),checkpoint=find(record,id);
    const document=await replaceEditedProjectWorkspace(await loadProject(),checkpoint.workspace);
    document.manifest.name=checkpoint.name;
    return {bytes:await encodeProject(document),snapshot:info(record.version===1?{...checkpoint,createdAt:null}:checkpoint)};
  }
  return {
    async list() {
      const {record} = await inspect();
      return record.checkpoints.map(item=>info(record.version===1?{...item,createdAt:null}:item)).reverse();
    },
    async create({expectedRevision, requestId, name}) {
      if (readOnly) throw Error('只读项目无法创建命名快照。');
      // checkpoint() validates the revision and original request inside the publication.
      const {checkpoint} = await store.checkpoint({expectedRevision, requestId, name});
      return info(checkpoint);
    },
    async preview({expectedRevision, id}) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw Error('快照预览需要有效的项目修订。');
      const {record, inspection} = await inspect(expectedRevision);
      const checkpoint = find(record, id);
      return {id, revision:inspection.revision, snapshot:info(record.version===1?{...checkpoint,createdAt:null}:checkpoint), changes:describeChanges(inspection.workspace,checkpoint.workspace)};
    },
    async export({id, expectedRevision}) {
      return (await exportWithInfo({id,expectedRevision})).bytes;
    },
    exportWithInfo,
  };
}
