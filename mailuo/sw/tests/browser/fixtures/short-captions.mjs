// Two synthetic single-layer novels reproduce short, near-edge relations.
import {createHash} from 'node:crypto';
import {encodeProject} from '../../../dist/project-files/src/index.js';

export async function shortCaptionDiagram(kind,reverse=false){
  const port=kind==='port';
  const names=port?[
    '夜港旧案','人物','宋遥：失踪记者的妹妹','谢珂：保护证人的警探，曾误导宋遥','沈澜：码头老板',
    '事件','记者失踪','宋遥收到匿名信','仓库失火','线索','半张船票','烧焦的录音带',
  ]:[
    '雨夜书店命案','人物','店主沈舟：死者','店员林岚：目击者，排除嫌疑','修钟师顾川：后来发现的凶手',
    '证据','停摆的座钟：被人为拨慢','蓝色油漆：沾在后门锁上','时间','20:00 店主关门',
    '20:20 顾川进入后门','20:40 林岚发现尸体','店员林岚：目击者，排除嫌疑',
  ];
  const parent=port?[-1,0,1,1,1,0,5,5,5,0,9,9]:[-1,0,1,1,1,0,5,5,0,8,8,8,11];
  const record=i=>`record:${String(i).padStart(2,'0')}`,node=i=>`node:${String(i).padStart(2,'0')}`;
  const entity=i=>!port&&i===12?record(3):record(i);
  const roles={source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}};
  const definitions=port?[['误导与保护',3,2]]:[['林岚目击顾川出后门',3,4],['油漆与顾川工具箱一致',4,7]];
  const records=names.flatMap((name,i)=>!port&&i===12?[]:[{id:record(i),typeId:'topic',schemaVersion:1,fields:{name}}]);
  const nodeDisplays=names.map((_,i)=>({id:node(i),entityId:entity(i),layerId:'one',
    ...(parent[i]<0?{}:{mailuoParentDisplayId:node(parent[i])})}));
  const relationTypes=definitions.map(([label],i)=>({id:'type:'+i,label,version:1,roles,fields:[]}));
  const relations=definitions.map(([_,a,b],i)=>({id:'relation:'+i,typeId:'type:'+i,schemaVersion:1,
    roles:{source:[entity(reverse?b:a)],target:[entity(reverse?a:b)]},fields:{}}));
  const relationDisplays=relations.map((relation,i)=>({id:'display:'+i,relationId:relation.id,layerId:'one',
    branches:['source','target'].map((role,j)=>({id:`branch:${i}:${role}`,role,
      participantId:relation.roles[role][0],nodeDisplayId:node(definitions[i][reverse?2-j:1+j])}))}));
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.3',id:`short:${kind}:${reverse}`,exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:[{id:'topic',version:1,label:'主题',fields:[{id:'name',dataType:'string',label:'名称'}]}],relationTypes},
    records,relations,sources:[],views:[{id:'map',label:'推理图',positions:{},authoredDisplay:{
      format:'mailuo-authored-display',version:1,layers:[{id:'one',name:'主题',visible:true,mailuoLayoutMode:'auto'}],nodeDisplays,relationDisplays}}]};
  const raw=Buffer.from(JSON.stringify(workspace));
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:names[0]+'（合成测试）',
    resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}]},
    resources:new Map([['workspace.json',raw]])});
  return {bytes,workspace,target:port?3:4,caption:definitions[0][0],nodeId:node(port?3:4)};
}
