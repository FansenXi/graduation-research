import {fileURLToPath} from 'node:url';
import {startProjectService} from './tools/start-project-service.mjs';

const parent=process.parentPort;
try {
  const site=fileURLToPath(new URL('./site/',import.meta.url));
  const {server,info}=await startProjectService(site);
  parent.on('message',event=>{
    if(event.data==='stop')server.close(()=>process.exit(0));
  });
  parent.postMessage({address:info.address});
} catch(error){
  const message=error.code==='EADDRINUSE'
    ? '本机项目端口已被占用。请先关闭正在运行的项目服务，再启动脉络。'
    : '无法启动本机项目服务。请检查个人目录的写入权限和剩余空间。\n'+error.message;
  parent.postMessage({error:message});
}
