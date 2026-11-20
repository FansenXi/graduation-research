import {useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {decodeWorkspaceV2,type PortablePackV2} from '../../../packages/package-io/src/index.js';
import {parseCitations,parseSourceVersions,prepareCitationBatchV2,sourceVersionKey,type CitationEntity,type CitationLocator} from '../../../packages/citation-engine/src/index.js';
import {CitationEvidence} from './CitationEvidence';
import './citation-review.css';

function CitationReview(){
  const [workspace,setWorkspace]=useState<PortablePackV2>();
  const [notice,setNotice]=useState('');
  async function load(text:string){
    const decoded=await decodeWorkspaceV2(text);
    parseSourceVersions(decoded.raw.sourceVersions??[]);parseCitations(decoded.raw.citations??[]);
    setWorkspace(decoded.raw);setNotice('');
  }
  useEffect(()=>{void fetch('/samples/citation-review-v2.json').then(response=>response.text()).then(load).catch(error=>setNotice(String(error)));},[]);
  const snapshot=useMemo(()=>{
    if(!workspace)return undefined;
    const versions=parseSourceVersions(workspace.sourceVersions??[]),citations=parseCitations(workspace.citations??[]);
    return {sources:new Map(workspace.sources.map(source=>[source.id,source])),
      sourceVersions:new Map(versions.map(version=>[sourceVersionKey(version.sourceId,version.versionId),version])),
      citations:new Map(citations.map(citation=>[citation.id,citation]))};
  },[workspace]);
  async function commit(operation:unknown){
    if(!workspace)return;
    try{
      const result=prepareCitationBatchV2(workspace,[operation]);
      const decoded=await decodeWorkspaceV2(JSON.stringify(result.workspace));
      setWorkspace(decoded.raw);setNotice('已保存到当前示例，可导出工作区。');
    }catch(error){setNotice(error instanceof Error?error.message:String(error));}
  }
  function reverify(id:string,expectedLocator:CitationLocator,locator:CitationLocator){
    void commit({type:'citation.reverify',id,expectedVersionId:expectedLocator.versionId,expectedLocator,locator});
  }
  function create(value:CitationEntity){void commit({type:'citation.set',value});}
  function download(){
    if(!workspace)return;
    const url=URL.createObjectURL(new Blob([JSON.stringify(workspace,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='citation-review-v2.json';link.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  return <main className="review">
    <header><div><h1>引文核对</h1><p>此处使用合成来源和文本。</p></div>
      <div className="actions"><label className="file-button">导入工作区<input aria-label="导入工作区" type="file" accept=".json" onChange={event=>{
        const file=event.currentTarget.files?.[0];
        if(file)void file.arrayBuffer().then(bytes=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)).then(load).catch(error=>setNotice(String(error)));
      }}/></label><button onClick={download} disabled={!workspace}>导出工作区</button></div>
    </header>
    {notice&&<p role="status">{notice}</p>}
    {snapshot&&<CitationEvidence relation={{id:'r1'}} snapshot={snapshot} onReverify={reverify} onSetCitation={create}/>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<CitationReview/>);
