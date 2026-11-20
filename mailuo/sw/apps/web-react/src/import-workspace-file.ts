import {convertWorkspaceToCurrentProject,decodeProject} from '../../../packages/project-files/src/index.js';
import {parseWorkspace,parseWorkspaceArchive,workspaceNameFromFile,type Workspace} from './workspace.js';

/** Prepare supported workspace inputs as a current project containing the exact selected file. */
export async function prepareWorkspaceFileImport(file:File,localId:string):Promise<{workspace:Workspace;projectBytes?:Uint8Array}>{
  const bytes=new Uint8Array(await file.arrayBuffer()),isZip=file.name.toLowerCase().endsWith('.zip');
  const text=isZip?undefined:new TextDecoder().decode(bytes);
  const parsed=isZip?undefined:JSON.parse(text!);
  const workspace=isZip?await parseWorkspaceArchive(bytes):await parseWorkspace(text!,localId);
  const convertible=isZip||parsed?.format==='mailuo-workspace'&&
    (parsed.formatVersion==='0.5.1'||parsed.formatVersion==='0.5.2'||parsed.formatVersion==='0.5.3');
  // Schema-only imports retain their existing path and are not labelled as a project.
  if(!convertible)return {workspace};
  const projectBytes=await convertWorkspaceToCurrentProject(bytes,{name:workspaceNameFromFile(file.name),sourceName:file.name});
  const project=await decodeProject(projectBytes);
  if(project.workspace.formatVersion!=='0.5.3'||project.unverifiedResources.length)throw Error('导入的工作区版本暂不支持创建项目副本');
  return {workspace:await parseWorkspace(JSON.stringify(project.workspace)),projectBytes};
}
