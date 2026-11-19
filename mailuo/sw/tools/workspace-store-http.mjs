import {commitWorkspaceStore,createWorkspaceCheckpoint,previewWorkspaceRestore,readWorkspaceStore,restoreWorkspaceCheckpoint,StaleWorkspaceError} from './workspace-store.mjs';

const endpoint='/__mailuo/workspace-store';
const maxBody=4*1024*1024;

function send(res,status,body){
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
  });
  res.end(JSON.stringify(body));
}

async function requestBody(req){
  const chunks=[];
  let length=0;
  for await(const chunk of req){
    length+=chunk.length;
    if(length<=maxBody)chunks.push(chunk);
  }
  if(length>maxBody)throw Object.assign(Error('edit request exceeds 4 MiB'),{status:413});
  const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!body||typeof body!=='object'||Array.isArray(body))throw Error('request must be an object');
  return body;
}

/** Expose only an explicitly configured local store. Other paths stay with the web server. */
export function workspaceStoreMiddleware(directory){
  return async(req,res,next)=>{
    if(req.url!==endpoint)return next();
    const socket=req.socket,host=`127.0.0.1:${socket.localPort}`;
    const site=req.headers['sec-fetch-site'];
    if(socket.remoteAddress!=='127.0.0.1'||req.headers.host!==host||site&&site!=='same-origin'&&site!=='none'){
      send(res,403,{ok:false,error:'workspace store requires a same-origin loopback request'});
      return;
    }
    try{
      if(req.method==='GET'){
        send(res,200,{ok:true,...await readWorkspaceStore(directory)});
        return;
      }
      if(req.method!=='POST'){
        res.setHeader('Allow','GET, POST');
        send(res,405,{ok:false,error:'method is not supported'});
        return;
      }
      if(req.headers.origin!=='http://'+host||req.headers['content-type']?.split(';')[0].trim()!=='application/json'){
        send(res,403,{ok:false,error:'JSON commit requires the local web application origin'});
        return;
      }
      const body=await requestBody(req);
      let result;
      switch(body.action){
        case undefined:result=await commitWorkspaceStore(directory,body);break;
        case 'checkpoint':result=await createWorkspaceCheckpoint(directory,body);break;
        case 'preview-restore':result=await previewWorkspaceRestore(directory,body);break;
        case 'restore':result=await restoreWorkspaceCheckpoint(directory,body);break;
        default:throw Error('unknown shared workspace action');
      }
      send(res,200,{ok:true,...result});
    }catch(error){
      if(error instanceof StaleWorkspaceError){
        send(res,409,{ok:false,error:error.message,actualRevision:error.actual,expectedRevision:error.expected});
      }else{
        send(res,error.status===413?413:400,{ok:false,error:error.message});
      }
    }
  };
}

export function workspaceStorePlugin(directory){
  return {
    name:'mailuo-workspace-store',
    configureServer(server){server.middlewares.use(workspaceStoreMiddleware(directory));},
    configurePreviewServer(server){server.middlewares.use(workspaceStoreMiddleware(directory));},
  };
}
