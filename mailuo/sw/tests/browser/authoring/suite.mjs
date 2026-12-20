// node tests/browser/authoring/suite.mjs <new evidence directory> [all|press|newton|edit|data|camera|manage|basics|response]
import {indexSuite} from './index.mjs';
// Each step starts at Home on a new loopback server. Inputs crossing a process
// boundary are always real .mlproj downloads, never generated workspace JSON.
import {spawn,execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const runner=fileURLToPath(new URL('../journeys/run.mjs',import.meta.url));
const scenarios=[];
function add(group,key,journey=key,{width=1440,after,file,env}={}){
  scenarios.push({group,key,journey,width,after,file,env});
}
function link(group,key,after,edges){
  add(group,key,'bindery',{after,file:edges==='cross'?'edges':'nodes',env:{AUTHOR_EDGES:edges}});
}
add('press','press','workshop');
add('press','press1024','workshop',{width:1024});
link('press','strands','press','strands');
link('press','cross','strands','cross');
add('press','proofs','proofs',{after:'cross',file:'edges'});
link('press','checks','proofs','checks');
add('press','routes','bookroutes',{after:'checks',file:'edges'});
for(const width of [1440,1024])add('press','read'+width,'readproofs',{after:'routes',file:'模拟校勘',width});
for(const width of [1440,1024]){
  const suffix=width===1440?'':String(width);
  add('press','picks'+suffix,'pickproofs',{after:'routes',file:'模拟校勘',width});
  add('press','prune'+suffix,'pruneproofs',{after:'routes',file:'模拟校勘',width});
}
add('newton','six','workshop',{env:{AUTHOR_BASE:'newton'}});
link('newton','newtonLinks','six','newton');
for(const name of ['existingrecord','study','studycontext','pyramidedit'])add('newton',name);
for(const name of ['openread','canvasfocus','readbreadth','readrelations','readedition','sametopic','readswitch','readnote','readnoteaccess','readnoteconflict','readnotesmall','readnotesnapshot','sourcepriority','resumetopic','comparewrite','recordquote','quoteplaces'])add('newton',name);
add('newton','sourceopen');
add('newton','readmenu');
for(const width of [1440,1024]){
  add('newton','markread'+width,'markread',{width});
  add('newton','readingentry'+width,'readingentry',{width});
  add('newton','pairreading'+width,'pairreading',{width});
  add('newton','compareresume'+width,'compareresume',{width});
  add('newton','pairednotes'+width,'pairednotes',{width});
}
add('newton','readfocusreturn','readfocusreturn',{width:1024});
for(const width of [1024,1440])for(const name of ['searchtitles','fulltext','readlayers','readothers','opticalreading'])add('newton',name+width,name,{width});
for(const width of [1440,1024]){
  for(const name of ['shelftargets','shelfspace','menulayout','editmenu','pasterename','panelresume','solowriting','repeatquotes','copy'])add('basics',name+width,name,{width});
}
add('basics','roleallocation');
add('basics','editresume');
add('basics','topicguard');
add('basics','topiccontinue');
for(const width of [1440,1024])add('basics','topicanchor'+width,'topicanchor',{width});
add('basics','topicbranch');
add('data','homehistory');
add('newton','contextrestore','contextrestore',{after:'studycontext',file:'研究专题'});
add('newton','contextvisible','contextrestore',{after:'studycontext',file:'研究专题',env:{AUTHOR_CONTEXT_VISIBLE:'1'}});
for(const name of ['create','semantics','semanticcycle','semanticroundtrip','layercycle','layerreuse','manualbranch','removal','viewcycle','endpointmove','clipboardcycle','positions','crossviewcut','directselect'])add('edit',name);
for(const width of [1440,1024]){
  if(width===1024)add('edit','create1024','create',{width});
  if(width===1024)add('edit','layerreuse1024','layerreuse',{width});
  for(const name of ['linkpairs','sharedmarks','sharedmarksmove'])add('edit',name+width,name,{width});
  for(const name of ['sourceentry','topicpath','extractparent','visiblelayer','firstlayer','layerentry','relationfirst','sharedplaces','readlinkedit','storypreview','structuretools','quickdirection','writtenbranch','writerreturn','formpair','layermeaning','chapterscope','chapterform','formname','pairedmeanings','linkstability','linkintent','topicremoval','topicfit','clearbranches','longtitlesparse','relationcontrast'])add('edit',name+width,name,{width});
  add('edit','shortcaption'+width,'shortcaption',{width});
  add('edit','semanticchoice'+width,'semanticchoice',{width});
}
for(const name of ['canvaskeys','projectbranch','branchpartial','relationpanel','topiccontrast','firsttopic','topicmove','selectdrag','searchscope','pinnededit','pinreplay','windowlayout','pinmaterial','pinswitch','pinrestore','topicdrop','projectnaming','edgecaptions','edgecaptionsreuse','edgecaptionstea','edgecaptionsshare'])add('basics',name);
add('edit','styles','styleroundtrip',{env:{MAILUO_RAPID_STYLE:'1'}});
add('edit','participantlock');
add('edit','edgecaptionproximity');
add('edit','participantlegacy','participantlock',{env:{MAILUO_LEGACY_PARTICIPANTS:'1'}});
add('edit','layerlegacy','layercycle',{env:{MAILUO_LEGACY_LAYER_EDIT:'1'}});
for(const name of ['snapshots','fusioncycle','importdata','writeback','sessionupdates'])add('data',name);

for(const width of [1440,1024]){
  for(const name of ['cameraread','camerareturn','branchframe','backtrack'])add('camera',name+width,name,{width});
  add('camera','wheel'+width,'reading',{width});
  add('camera','flat'+width,'density',{width});
  add('camera','pickcenter'+width,'pickcenter',{width});
  add('camera','density'+width,'density',{width,env:{MAILUO_TEST_TERRACES:'1'}});
}
add('camera','densityclick','densityclick',{width:1024});
add('camera','densityclick1440','densityclick',{width:1440});
for(const name of ['manageviews','typeremoval','crossviewlinks','fusionchoices','writefailures'])add('manage',name);

// Assert the editing contract independently of machine speed. The reports
// record misses and gaps, including the browser's separate presentation clock.
const responseChecks={
  MAILUO_EVENT_TIMING:'1',MAILUO_EXPECT_FEEDBACK:'1',MAILUO_REQUIRE_PENDING:'1',MAILUO_REQUIRE_CONTINUOUS:'1',
  MAILUO_REQUIRE_COALESCED:'1',MAILUO_REQUIRE_CONFIRMED_GROUP:'1',MAILUO_REQUIRE_DIRECT_NODES:'1',
  MAILUO_REQUIRE_DIRECT_FIELDS:'1',MAILUO_REQUIRE_DIRECT_LINK:'1',MAILUO_REQUIRE_DIRECT_OFFSET:'1',
  MAILUO_REQUIRE_DIRECT_OFFSET_FREEZE:'1',MAILUO_REQUIRE_DIRECT_SOURCES:'1',
  MAILUO_REQUIRE_LAZY_OVERLAY:'1',MAILUO_REQUIRE_SHARED_CANVAS_READ:'1',MAILUO_REQUIRE_PARTICIPANT_CONFIRMATION:'1',
};
for(const name of [
  'editactivity','topicresponse','editresponse','formfieldsresponse','edgetopicresponse','edgeorderresponse',
  'formparticipantsresponse','formlayerresponse','formtypedresponse','formsemanticresponse','formenumresponse',
  'edgebatchresponse','formrootresponse','immediate','draglatency','immediatefield','immediatemixed',
  'layoutresponse','fieldsequence',
])add('response',name,name,{env:responseChecks});

const [, ,output,group='all']=process.argv;
const queue=scenarios.filter(s=>group==='all'||s.group===group);
if(!output||!queue.length)throw Error('Specify a new evidence directory and all, press, newton, edit, data, camera, manage, basics or response');
const root=resolve(output);
await mkdir(root);
const status={group,scenarios:[]};
try{status.commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();}catch{/* Export without Git. */}
const save=()=>writeFile(join(root,'suite.json'),JSON.stringify(status,null,2));
const sha=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
for(const task of queue){
  const {key,journey,width,after,file}=task;
  const target=join(root,key),dir=join(target,journey+'-'+width);
  const result={key,journey,width,after,outcome:'running'};
  status.scenarios.push(result);
  const env={...process.env,MAILUO_ACTION_TIMEOUT_MS:process.env.MAILUO_ACTION_TIMEOUT_MS||'60000'};
  for(const k of ['MAILUO_TEST_TERRACES','AUTHOR_BASE','AUTHOR_EDGES','AUTHOR_INPUT','AUTHOR_CONTEXT_VISIBLE','MAILUO_RAPID_STYLE','MAILUO_LEGACY_PARTICIPANTS'])delete env[k];
  Object.assign(env,task.env);
  if(after){
    const prior=status.scenarios.find(s=>s.key===after);
    if(prior?.outcome!=='passed'){
      result.outcome='blocked';await save();continue;
    }
    const input=join(root,prior.key,prior.journey+'-'+prior.width,file+'.mlproj');
    env.AUTHOR_INPUT=input;
    result.input=await sha(input);
  }
  await save();
  try{
    const code=await new Promise((done,fail)=>{
      const child=spawn(process.execPath,[runner,journey,target,String(width)],{env,stdio:'inherit'});
      child.once('error',fail);child.once('close',done);
    });
    const report=JSON.parse(await readFile(join(dir,'steps.json'),'utf8'));
    result.steps=report.steps.length;
    result.siteHash=report.siteHash;
    if(after&&result.input!==await sha(env.AUTHOR_INPUT))throw Error('Input download changed while testing '+key);
    if(code!==0||report.outcome!=='passed'||report.errors.length||!result.steps||report.steps.some(s=>s.status!=='ok'))
      throw Error(report.reason||'Incomplete run '+key);
    result.outcome='passed';
  }catch(error){result.outcome='failed';result.error=error.message;}
  await save();
}
console.log(await indexSuite(root));
console.table(status.scenarios.map(({key,steps,outcome})=>({key,steps,outcome})));
if(status.scenarios.some(r=>r.outcome!=='passed'))process.exitCode=1;
