// node tests/browser/authoring/index.mjs <evidence directory>
// All links are relative so that the evidence remains readable offline.
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {readSamples,responseStats,timingFile} from './response-summary.mjs';

const titles={
  firstlayer:'从空白项目创建第一层',formpair:'在表单补充已有判断',chapterform:'反向连线和同一人物的两处显示',formname:'表单建线和命名',
  chapterscope:'每章显示不同判断',layermeaning:'跨层连线和共享判断',pairedmeanings:'同一关系的多组角色',
  readmenu:'连续切换读法',markread:'阅读标记与连线端点',readingentry:'密集区域的记录与书页',
  pairreading:'从画布选择两份对读材料',compareresume:'重开比较、展开项与滚动位置',pairednotes:'对读时的笔记归属',
  searchtitles:'按画面标题查找记录',fulltext:'长文展开、收起与来源',readlayers:'切换章节并沿原路返回',
  readothers:'查找其他图里的记录',opticalreading:'多方关系的搜索、出处与续读',
  shelftargets:'工具栏与资料入口',shelfspace:'浏览关系、来源与专题',menulayout:'菜单失焦、键盘切换和类型草稿',
  editmenu:'编辑菜单与共享记录',pasterename:'粘贴后直接改名',panelresume:'重开工作区和恢复默认布局',
  solowriting:'人物笔记与参考资料',repeatquotes:'从多份资料连续摘引',copy:'副本的关系、语义与角色',
  roleallocation:'分配参与者与角色',topicguard:'连续按键与提交保护',topiccontinue:'连续创建和粘贴主题',
  topicanchor:'新增主题的输入位置',semantics:'合并关系中的角色和判断',linkpairs:'多组关系编号与窗口缩放',
  sharedmarks:'共用端点的编号与选择',topicpath:'深层主题的路径和续写',extractparent:'从资料提炼下级主题',
  layerentry:'新建图层与返回原层',relationfirst:'引用关系并补齐参与者',sharedplaces:'定位同一记录的不同显示',
  readlinkedit:'从阅读切到原连线编辑',storypreview:'多章稿的空间预览',writtenbranch:'从笔记提炼分支并继续写作',
  writerreturn:'保存笔记后返回原记录',linkstability:'连线前后的节点位置',linkintent:'选择起点、中断和恢复连线',
  topicremoval:'取消移除、删除上级与撤销',topicfit:'密集分支的完整标题',clearbranches:'折叠数量与标题间距',
  participantlock:'编辑参与者与恢复两层角色',participantlegacy:'旧服务上的参与者修改和撤销',
  edgecaptionproximity:'连线名称与相邻节点的距离',branchframe:'扩写和移动分支时的取景',
  pinrestore:'本机窗口恢复与项目隔离',topicdrop:'拖动分支改变归属',projectnaming:'项目名称与下载副本',
  edgecaptions:'新建并命名连线',edgecaptionsreuse:'复用名称与角色',edgecaptionstea:'分支与连线标题避让',edgecaptionsshare:'连续命名和图片导出',
  firsttopic:'首个主题的连续输入',topicmove:'更换上级和剪切分支',selectdrag:'选择工具拖动自动排布节点',searchscope:'找回未显示记录',
  pinnededit:'多个编辑窗口的草稿和属性',pinreplay:'核对创建回执与并发修改',windowlayout:'面板布局和锁定草稿',pinmaterial:'跨窗口查阅来源、保存和重开',pinswitch:'窗口撤销、重做和切换工作区',
  canvaskeys:'重命名和移除显示',projectbranch:'跨项目粘贴分支',branchpartial:'复制部分多方关系',relationpanel:'关系表单与语义草稿',
  topiccontrast:'主题对比度、移除影响与图片中的长标题',
  editactivity:'日常编辑与画布操作',topicresponse:'连续添加主题',editresponse:'图层显隐和历史',
  formfieldsresponse:'字段编辑与提交',edgetopicresponse:'主题分支操作',edgeorderresponse:'图层排序',
  formparticipantsresponse:'参与者与角色',formlayerresponse:'图层表单与取景',formtypedresponse:'不同类型的字段',
  formsemanticresponse:'多语义关系与来源',formenumresponse:'枚举字段',edgebatchresponse:'批量编辑与跨层剪切',
  formrootresponse:'根主题',immediate:'连续在画布上建点',draglatency:'拖动与松手落点',
  immediatefield:'等待写入时继续输入',immediatemixed:'节点写入失败时保留草稿',
  layoutresponse:'自动排布的预览与确认',fieldsequence:'连续修改字段',
  wheel:'聚焦后连续滚动下探与返回',
  flat:'未指定层深的密集图',
  pickcenter:'选中、居中与键盘定位',backtrack:'跨层阅读焦点与沿来路返回',
  density:'四层 256 个节点的取景和点选',
  manageviews:'新建、复制、改名和删除视图',typeremoval:'类型用量、删除限制与恢复',
  crossviewlinks:'跨视图迁移关联节点，核对角色和层间路线',fusionchoices:'独立选择保留的身份、字段、位置与样式',
  writefailures:'授权、写回结果未知与文件移除',
  press:'独立项目 · 总览与 24 个分册节点',strands:'初校到定稿 · 18 条纵向关系',cross:'横向与斜向 · 15 条关系',
  proofs:'复核档案 · 12 个节点',checks:'档案中的 11 条关系',routes:'新增、修改、去重和删除层间对应',
  read:'逐层展开与俯视',picks:'逐个点选 36 个节点和 44 条连线',prune:'单点与中间层删除后的完整恢复',
  openread:'打开项目时的画布计数与书页入口',canvasfocus:'键盘遍历书页和关系',
  sourceopen:'外部史料的打开反馈',readfocusreturn:'聚焦、足迹和重开',editresume:'恢复键盘编辑和焦点中断',
  topicbranch:'分支副本与引用',
  sourceentry:'连续添加两份资料',
  visiblelayer:'编辑层隐藏后的可见内容',
  structuretools:'切换长短笔记后的结构按钮',
  quickdirection:'反向连线与名称复用',
  readbreadth:'短文、聚焦与全图范围',readrelations:'预言与观测的关系、编号和导出',readedition:'初版的两种读法及其书信出处',
  sametopic:'同一记录的跨层阅读',readswitch:'切换读法与来路恢复',
  cameraread:'恢复阅读位置',
  camerareturn:'恢复编辑取景',
  manualbranch:'沿手动分支新建主题',layerreuse:'空层与跨层引用',densityclick:'点击密集编号旁的标题',
  longtitlesparse:'稀疏分支的长标题',
  relationcontrast:'关系名称和端点的对比度',
  readnote:'直接记录阅读笔记并跨视图重开',readnoteaccess:'只读项目与阅读笔记',
  readnoteconflict:'同时修改同一条笔记',readnotesmall:'窄窗阅读笔记',readnotesnapshot:'历史快照与阅读笔记',
  sourcepriority:'摘引时优先采用当前主题出处',resumetopic:'同一文件多份编辑稿的章节与笔记',comparewrite:'对照项目资料提炼子主题',
  recordquote:'摘引原文、撤销与重开',quoteplaces:'引文位置和归属',homehistory:'首页展开历史、快照与会话身份',
  shortcaption:'短关系名称与参与者',
  sharedmarksmove:'移动共用节点与关系编号',
  semanticchoice:'已有关系追加语义时选择类型',
  positions:'手动坐标、画布放置和自动排布',crossviewcut:'跨视图迁移书稿、撤销和重做',directselect:'选择模式下拖动节点',
  six:'牛顿副本 · 新增手动图层',newtonLinks:'牛顿副本 · 新类型与 5 条关系',
  existingrecord:'原有记录、证据与新命题',study:'原文版本与引文定位',studycontext:'专题与研究单元',pyramidedit:'预览、拖动、重开',
  create:'从空项目建点、连线和移动',semanticcycle:'语义与参与者的修改和移除',semanticroundtrip:'在已有关系上增加第四种语义',
  layercycle:'新旧图层的改名、排序与删除',layerlegacy:'旧服务上的图层编辑与撤销',removal:'移除显示、删除共享记录和关系',viewcycle:'切换视图、引用关系和拆除分支',
  endpointmove:'跨层剪切的边界',clipboardcycle:'批量字段、位移、复制、剪切和删除',styles:'连续编辑节点、关系和分支样式',
  contextrestore:'专题版本恢复、局部布局和固定坐标 · 人物层隐藏',contextvisible:'专题固定坐标对照 · 人物层可见',
  writeback:'写回、备份与外部修改冲突 · 临时文件句柄',
  sessionupdates:'两窗口更新与草稿保留',
  snapshots:'命名版本、导出、恢复和历史分支',fusioncycle:'同名记录的区分与融合',importdata:'类型、实例、来源与字段迁移'
};
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function timingTable(groups){
  const labels={main:'常规操作',create:'连续建点',drag:'拖动与松手',held:'暂扣响应时输入'};
  const count=summary=>summary.measured?summary.within50+' / '+summary.measured:'—';
  const rows=Object.entries(labels).filter(([key])=>groups[key]).map(([key,title])=>{
    const {count:n,feedbackMs,readyMs,trigger}=groups[key];
    return '<tr><th scope="row">'+title+'</th><td>'+n+'</td><td>'+count(feedbackMs)+'</td><td>'+count(readyMs)+'</td>'+
      [trigger.within,trigger.boundary,trigger.over,trigger.unknown].map(n=>'<td>'+n+'</td>').join('')+'</tr>';
  });
  return '<section><table><caption><a href="response-summary.json">50 ms 响应记录</a></caption><thead><tr><th rowspan="2">操作</th>'+
    '<th rowspan="2">次数</th><th colspan="2">应用达标 / 已测</th><th colspan="4">浏览器触发事件呈现</th></tr>'+
    '<tr><th>首次反馈</th><th>结果就绪</th><th>≤ 40 ms</th><th>48 ms</th><th>≥ 56 ms</th><th>未知</th></tr></thead>'+
    '<tbody>'+rows.join('')+'</tbody></table></section><p>应用在绘制前检查反馈和结果。拖动的结果从松手起算。浏览器按 8 ms 取整，48 ms 的记录可能跨过 50 ms。</p>';
}
export async function indexSuite(root){
  const {scenarios}=JSON.parse(await readFile(join(root,'suite.json'),'utf8'));
  const sections=[],sites=new Set(),samples=[];
  let steps=0,files=0,passed=0;
  for(const run of scenarios){
    const {key,journey,width,outcome}=run;
    // The same journey can run at different sizes or resize during a step.
    const scenario=key.endsWith(String(width))?key.slice(0,-String(width).length):key;
    const title=escape(titles[scenario]??titles[journey]??key);
    if(outcome==='blocked'){
      sections.push('<p>'+title+' · 上一步未完成</p>');continue;
    }
    const prefix=key+'/'+journey+'-'+width+'/',path=join(root,prefix);
    let report;
    try{report=JSON.parse(await readFile(join(path,'steps.json'),'utf8'));}
    catch(error){if(outcome==='passed')throw error;sections.push('<p>'+title+' · 没有步骤记录</p>');continue;}
    const ok=outcome==='passed';
    if(ok){
      assert.equal(report.outcome,'passed');assert.deepEqual(report.errors,[]);
      assert.equal(report.steps.length,run.steps);
      assert.equal(report.siteHash,run.siteHash);
      passed++;
    }
    sites.add(report.siteHash);
    const rows=[],sizes=new Set();
    for(const entry of report.steps){
      const bytes=await readFile(join(path,entry.image));
      if(ok)assert.equal(entry.status,'ok');
      assert.equal(bytes.readUInt32BE(0),0x89504e47);
      const viewport=entry.viewport??report;
      sizes.add(viewport.width+' × '+viewport.height);
      assert.equal(bytes.readUInt32BE(16),viewport.width);
      assert.equal(bytes.readUInt32BE(20),viewport.height);
      steps++;
      const link=prefix+entry.image;
      rows.push('<a class="shot" href="'+link+'"><img loading="lazy" src="'+link+'" alt=""><span>'+entry.image.split('.')[0]+'　'+escape(entry.action)+'</span></a>');
    }
    const links=[];
    const entries=await readdir(path),timing=timingFile(entries);
    if(ok&&timing){
      const load=async file=>JSON.parse(await readFile(join(path,file),'utf8'));
      const events=entries.includes('event-timing.json')?await load('event-timing.json'):undefined;
      samples.push(...readSamples(key,timing,await load(timing),events));
    }
    for(const file of entries.filter(f=>/\.(mlproj|json)$/.test(f)).sort()){
      if(file.endsWith('.mlproj'))files++;
      links.push('<a href="'+prefix+encodeURIComponent(file)+'">'+escape(file)+'</a>');
    }
    if(run.input){
      const prior=scenarios.find(t=>t.key===run.after);
      const source=join(root,prior.key,prior.journey+'-'+prior.width);
      const outputs=(await readdir(source)).filter(f=>f.endsWith('.mlproj'));
      const hashes=await Promise.all(outputs.map(async f=>hash(await readFile(join(source,f)))));
      assert.ok(hashes.includes(run.input),'Missing input from '+prior.key);
    }
    let note='';
    if(ok&&(key==='contextvisible'||key==='contextrestore')){
      const frames=JSON.parse(await readFile(join(path,'members.json'),'utf8'));
      const {initialMarker,moved}=JSON.parse(await readFile(join(path,'preview.json'),'utf8'));
      assert.notDeepEqual(initialMarker,moved);
      assert.deepEqual(frames['回到图层'],frames['布局前']);
      note='<p>固定位置后，牛顿在专题中移动。返回原图层，成员的显示位置保持不变。</p>';
    }
    sections.push('<details id="'+key+'"><summary>'+title+' <b>'+[...sizes].join('、')+'　'+rows.length+' 步　'+(ok?'通过':'未通过')+'</b></summary>'+note+'<nav>'+links.join(' ')+'</nav><div>'+rows.join('')+'</div></details>');
  }
  const summary=responseStats(samples);
  if(samples.length)await writeFile(join(root,'response-summary.json'),JSON.stringify({...summary,samples},null,2));
  const body=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>脉络 · 编辑验收</title><style>
  *{box-sizing:border-box}body{margin:36px auto;padding:0 4%;max-width:1320px;font:16px/1.6 system-ui;color:#172934;background:#f4f5f2}h1{letter-spacing:.03em;margin-bottom:4px}
  p{margin:4px 0 22px}a{color:#095d61;text-decoration:none}a:hover{text-decoration:underline}
  section{overflow-x:auto}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;white-space:nowrap}
  caption{text-align:left;font-weight:650}td,th{border-bottom:1px solid #c7cfcd;padding:5px 10px;text-align:center}tbody th{text-align:left}
  details{border-top:1px solid #c7cfcd}summary{padding:15px 0;cursor:pointer;font-weight:600}summary:hover{color:#006060}
  b{float:right;font-size:14px;color:#53676f;font-weight:400}nav{display:flex;gap:4px 18px;flex-wrap:wrap;font-size:14px;margin-bottom:14px}
  div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(330px,100%),1fr));gap:18px 14px;margin:0 0 26px}
  img{display:block;width:100%;margin-bottom:6px}span{font-size:14px}footer{padding:18px 0;font-size:13px}
  @media(max-width:720px){b{float:none;display:block}}
  </style><h1>脉络 · 编辑验收</h1><p>${passed} / ${scenarios.length} 个流程通过　${steps} 张步骤截图　${files} 份项目文件　${sites.size} 个站点版本</p>
  ${samples.length?timingTable(summary.groups):''}
  ${sections.join('')}<footer><a href="suite.json">运行记录与文件摘要</a></footer></html>`;
  await writeFile(join(root,'index.html'),body);
  return {passed,flows:scenarios.length,steps,files,sites:[...sites]};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(await indexSuite(resolve(process.argv[2])));
