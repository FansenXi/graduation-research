const {app,BrowserWindow,Menu,dialog,session,shell,utilityProcess}=require('electron');
const {join}=require('node:path');

let service,origin,stopping=false;
app.setAppUserModelId('Mailuo.Desktop');
if(!app.requestSingleInstanceLock()){
  app.quit();
}else{
  app.on('second-instance',()=>{
    const win=BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0];
    if(win?.isMinimized())win.restore();
    win?.show();
    win?.focus();
  });
  app.on('window-all-closed',()=>service?shutdown():app.quit());
  // An explicit Quit skips window-all-closed. Drain active writes in either path.
  app.on('will-quit',event=>{
    if(service){event.preventDefault();shutdown();}
  });
  app.whenReady().then(launch).catch(error=>fail(error.message));
}

function fail(message){
  if(stopping)return;
  dialog.showErrorBox('脉络',message);
  stopping=true;
  app.exit(1);
}
function shutdown(){
  if(!service||stopping)return;
  stopping=true;
  service.postMessage('stop');
}
function launch(){
  Menu.setApplicationMenu(null);
  const web=session.defaultSession;
  web.setPermissionRequestHandler((_contents,_name,reply)=>reply(false));
  web.setPermissionCheckHandler(()=>false);
  web.on('will-download',(_event,item)=>item.setSaveDialogOptions({title:'保存到本机'}));
  service=utilityProcess.fork(join(__dirname,'service.mjs'),[],{serviceName:'脉络项目服务'});
  service.once('exit',()=>{
    service=null;
    if(stopping)return app.quit();
    if(!origin||!BrowserWindow.getAllWindows().length)return fail('本机项目服务未能启动。');
    web.webRequest.onBeforeRequest({urls:[origin+'/*']},(_details,reply)=>reply({cancel:true}));
    dialog.showErrorBox('脉络','本机项目服务意外停止。请先复制未保存的文字，再重启脉络并检查最近项目。');
  });
  service.once('message',({address,error})=>{
    if(error)return fail(error);
    origin=address;
    openWindow(origin);
  });
}
function openWindow(url){
  const win=new BrowserWindow({
    title:'脉络',width:1360,height:880,minWidth:860,minHeight:600,
    backgroundColor:'#f8f8f7',show:false,
    icon:join(__dirname,'icon.png'),
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}
  });
  const contents=win.webContents;
  const guard=(event,url)=>{if(!URL.canParse(url)||new URL(url).origin!==origin)event.preventDefault();};
  contents.on('will-navigate',guard);
  contents.on('will-redirect',guard);
  contents.setWindowOpenHandler(({url})=>{
    if(URL.canParse(url)){
      const target=new URL(url);
      if(target.origin===origin&&target.protocol==='http:')openWindow(url);
      else if(['https:','http:'].includes(target.protocol))void shell.openExternal(url).catch(()=>{});
    }
    return {action:'deny'};
  });
  contents.on('will-prevent-unload',event=>{
    const choice=dialog.showMessageBoxSync(win,{type:'warning',title:'脉络',
      message:'仍有未保存的内容，关闭后可能丢失。',
      buttons:['继续编辑','放弃并关闭'],defaultId:0,cancelId:0});
    if(choice===1)event.preventDefault();
  });
  contents.on('render-process-gone',()=>{
    if(win.isDestroyed()||stopping)return;
    const choice=dialog.showMessageBoxSync(win,{type:'warning',message:'编辑窗口意外停止。',
      buttons:['返回最近项目','关闭窗口'],defaultId:0,cancelId:1});
    if(choice===0)void win.loadURL(origin);
    else win.destroy();
  });
  win.once('ready-to-show',()=>win.show());
  win.loadURL(url).catch(error=>{if(!win.isDestroyed())fail('无法打开项目窗口。\n'+error.message);});
}
