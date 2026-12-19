// Synthetic regression fixtures, not the original author or editorial files.
// Both diagrams have the same 33-topic tree but different node and relation IDs.
import {createHash} from 'node:crypto';
import {encodeProject} from '../../../dist/project-files/src/index.js';

const novel=[
  '雾港末班灯',
  '修订真相','许澜把药倒进热牛奶后，才去关掉走廊的灯','顾宁赶到医院时，码头的末班船还没离岸','药瓶和进货账本都还没有找到',
  '失踪的守灯人','钟伯最后一次点灯是在夜里九点一刻','门闩上嵌着一小片铜屑','塔楼钥匙一直挂在厨房门背后',
  '顾宁','她在医院陪父亲，缴费单留有具体时间','医院的挂钟比码头慢了七分钟','她收到过一张没有落款的明信片',
  '许澜','修理铺送来的灯芯不合尺寸','袖口的蓝蜡','许澜说自己入夜后从没离开过报馆',
  '封蜡照片','相纸右下角有一小段划痕','冲印店那晚已经打烊','原始底片尚未找到，不能靠颜色认定同一枚印章',
  '末班渡轮','船票背面有一串铅笔字','水手说下船的人提着一个空木箱','雾号响过两次后，客舱才打开',
  '蓝色封蜡','信封在门缝下面压了一夜','邮局柜台也在用同色的蜡','封口的缺角能否与照片重合还要复查',
  '第三章的改动','旧稿保留顾宁的口供，但删去认罪段落','钟伯倒下时，灯罩里的火还没有熄灭','结尾回到渡口，许澜把账本交给谁？',
];
const editorial=['城市年鉴编校',...['交通','教育','医疗','园林','文保','港务','气象','人口']
  .flatMap(group=>[group+'卷',group+'原稿',group+'校样',group+'定稿'])];
const judgments=[['旧稿凶手判断（已推翻）',1,9],['真相中的凶手',1,13],['封蜡关联（待核实）',17,25]];
const links=[
  ['核对里程',2,31],['核实校名',6,27],['复查床位',10,23],['移交底图',14,19],
  ['查验旧址',18,15],['补录船次',22,11],['统一单位',26,7],['重算总数',30,3],
  ['签发附表',4,20],['补齐图注',8,24],['复核日期',12,28],['调换版面',16,32],
  ['会签勘误',2,15],['补送清样',2,19],
];

export async function readingDiagram(kind,sharedAt){
  const story=kind==='novel'||kind==='stress';
  const names=story?novel:editorial;
  // Vary only the shared source. Keep real participant IDs and display IDs
  // aligned, including the two pairs of relations sharing both participants.
  const definitions=story?judgments:links.map(([label,a,b])=>[label,sharedAt??a,b]);
  const record=i=>kind+':record:'+i,node=i=>kind+':node:'+i;
  const records=names.map((name,i)=>({id:record(i),typeId:'topic',schemaVersion:1,fields:{name},
    ...(story&&i%4===1?{mailuoNote:'试读笔记 · '+name+'。有关说法仍需与原稿核对。'}:{})}));
  if(kind==='stress')for(const i of [2,3,6,7,10,11,14,15,18,19,30]){
    records[i].fields.name+='（校稿第'+i+'处）｜这一处仍须逐行核对，记录发生的时间、当事人说过的原话以及能够查证的证据。等原始材料和照片找齐之后，再判断是否可以采用，不能把旁人的猜测写成目击记录。';
  }
  const nodeDisplays=names.map((_,i)=>({id:node(i),entityId:record(i),layerId:'one',
    ...(i?{mailuoParentDisplayId:node(i%4===1?0:i-(i-1)%4)}:{})}));
  const roles={source:{min:1,max:1,label:'起点'},target:{min:1,max:1,label:'终点'}};
  const relationTypes=definitions.map(([label],i)=>({id:'type:'+i,label,version:1,roles,
    fields:[{id:'description',label:'说明',dataType:'text'}]}));
  const relations=definitions.map(([label,a,b],i)=>{
    const id=kind+':relation:'+i,typeId=relationTypes[i].id;
    const roles={source:[record(a)],target:[record(b)]},fields={description:label+'的复核说明'};
    const relation={id,typeId,schemaVersion:1,roles,fields};
    if(story&&i<2)relation.mailuoSemantics={format:'mailuo-relation-semantics',version:1,sourceRelationIds:[id],
      fusionSeed:1,items:[{id:'claim:'+i,relationTypeId:typeId,schemaVersion:1,roles,fields}]};
    return relation;
  });
  const relationDisplays=relations.map((relation,i)=>({id:kind+':display:'+String(i+1).padStart(2,'0'),
    relationId:relation.id,layerId:'one',branches:['source','target'].map((role,j)=>({
      id:'branch:'+i+':'+role,role,participantId:relation.roles[role][0],nodeDisplayId:node(definitions[i][j+1]),
      ...(relation.mailuoSemantics?{semanticId:'claim:'+i}:{})}))}));
  const workspace={format:'mailuo-workspace',formatVersion:'0.5.3',id:'reading:'+kind+(sharedAt===undefined?'':':'+sharedAt),
    exchange:{format:'mailuo-exchange',version:1},
    schema:{recordTypes:[{id:'topic',version:1,label:'主题',fields:[{id:'name',dataType:'string',label:'名称'}]}],relationTypes},
    records,relations,sources:[],views:[{id:'map',label:'试读',positions:{},authoredDisplay:{
      format:'mailuo-authored-display',version:1,layers:[{id:'one',name:'主题',visible:true,mailuoLayoutMode:'auto'}],
      nodeDisplays,relationDisplays}}]};
  const raw=Buffer.from(JSON.stringify(workspace));
  const bytes=await encodeProject({manifest:{format:'mailuo-project',formatVersion:1,projectId:workspace.id,name:names[0]+'（重建样本）',
    resources:[{kind:'workspace',path:'workspace.json',size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')}]},
    resources:new Map([['workspace.json',raw]])});
  return {workspace,bytes};
}
