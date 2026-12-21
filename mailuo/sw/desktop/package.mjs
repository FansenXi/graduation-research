// Run after build:project on Linux. Refuse to overlay an earlier deliverable.
import {execFileSync as run} from 'node:child_process';
import {createHash} from 'node:crypto';
import {basename,join,resolve} from 'node:path';
import {createReadStream,cpSync,mkdirSync,readFileSync,readdirSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {build} from 'esbuild';
import * as PE from 'resedit';

process.chdir(join(import.meta.dirname,'..'));
const readJSON=file=>JSON.parse(readFileSync(file,'utf8'));
const {version}=readJSON('package.json');
const [target,archive,destination]=process.argv.slice(2);
const sha={
  'win32-x64':'995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3',
  'linux-x64':'fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3'
};
if(!Object.hasOwn(sha,target)||!archive||!destination)
  throw Error('Usage: npm run build:desktop -- win32-x64|linux-x64 electron-v45.8.2-<target>.zip <new directory>');
const hash=createHash('sha256');
for await(const bytes of createReadStream(archive))hash.update(bytes);
if(hash.digest('hex')!==sha[target])throw Error('Electron 45.8.2 archive checksum mismatch');
const output=resolve(destination),app=join(output,'resources/app'),site=join(app,'site');
mkdirSync(output);
run('unzip',['-q',resolve(archive),'-d',output]);
unlinkSync(join(output,'resources/default_app.asar'));
renameSync(join(output,'LICENSE'),join(output,'LICENSE.electron.txt'));
cpSync('../LICENSE',join(output,'LICENSE.txt'));
mkdirSync(app);
writeFileSync(join(app,'package.json'),JSON.stringify({name:'mailuo-desktop',productName:'脉络',version,license:'SEE LICENSE IN ../../LICENSE.txt',main:'main.cjs',type:'module'}));
for(const entry of ['main.cjs','service.mjs'])cpSync('desktop/'+entry,join(app,entry));
await build({
  entryPoints:['tools/start-project-service.mjs','tools/project-catalog-worker.mjs'],
  outdir:join(app,'tools'),outExtension:{'.js':'.mjs'},bundle:true,platform:'node',target:'node24',format:'esm',
  banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}
});
cpSync('dist/workspace-commands/src/history-hash-worker.js',join(app,'tools/history-hash-worker.js'));
cpSync('apps/web-react/dist',site,{recursive:true});
const samples=readJSON('desktop/samples.json');
mkdirSync(join(site,'samples'));
for(const [index,file] of samples.entries()){
  cpSync(join('../案例项目',file),join(site,'samples',index+'.mlproj'));
}
const data=JSON.stringify(samples.map(file=>basename(file))).replaceAll('<','\\u003c');
const index=join(site,'index.html');
writeFileSync(index,readFileSync(index,'utf8').replace('</head>','<script type="application/json" id="mailuo-samples">'+data+'</script></head>'));

const licenses=[];
const deps=run('npm',['ls','--omit=dev','--workspace','@mailuo/web-react','--all','--parseable'],{encoding:'utf8'}).trim().split('\n');
for(const path of [...new Set([...deps,resolve('node_modules/elkjs'),resolve('node_modules/zod')])]){
  const pkg=readJSON(join(path,'package.json'));
  if(pkg.private)continue;
  const file=readdirSync(path).find(name=>/^licen[cs]e(\..+)?$/i.test(name));
  const license=file?join(path,file):'desktop/'+pkg.name.replace(/^@/,'').replaceAll('/','-')+'-LICENSE.txt';
  licenses.push(pkg.name+' '+pkg.version+' ('+pkg.license+')\n'+readFileSync(license,'utf8'));
}
writeFileSync(join(output,'THIRD-PARTY.txt'),licenses.join('\n\n'));
const png=join(app,'icon.png');
run('rsvg-convert',['desktop/icon.svg','-o',png]);
if(target==='win32-x64'){
  const original=join(output,'electron.exe');
  const exe=PE.NtExecutable.from(readFileSync(original),{ignoreCert:true});
  const res=PE.NtExecutableResource.from(exe);
  const ico=run('convert',[png,'-define','icon:auto-resize=256,64,48,32,24,16','ico:-']);
  const icons=PE.Data.IconFile.from(ico).icons.map(item=>item.data);
  for(const group of PE.Resource.IconGroupEntry.fromEntries(res.entries)){
    PE.Resource.IconGroupEntry.replaceIconsForResource(res.entries,group.id,group.lang,icons);
  }
  for(const info of PE.Resource.VersionInfo.fromEntries(res.entries)){
    const numeric=version.replace('-beta.','.');
    info.setProductVersion(numeric);
    info.setFileVersion(numeric);
    for(const language of info.getAllLanguagesForStringValues()){
      info.setStringValues(language,{CompanyName:'Mailuo',FileDescription:'脉络',ProductName:'脉络',
        InternalName:'Mailuo.exe',OriginalFilename:'Mailuo.exe',ProductVersion:version,FileVersion:version});
    }
    info.outputToResourceEntries(res.entries);
  }
  res.outputResource(exe);
  writeFileSync(join(output,'Mailuo.exe'),Buffer.from(exe.generate()));
  unlinkSync(original);
}else{
  renameSync(join(output,'electron'),join(output,'mailuo'));
}
console.log('Mailuo',version,target,output);
