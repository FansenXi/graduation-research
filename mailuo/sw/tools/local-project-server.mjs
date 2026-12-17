import {createServer} from 'node:http';
import {readFile, realpath} from 'node:fs/promises';
import {extname, join, relative, resolve, sep} from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {createProjectCatalog} from './project-catalog.mjs';
import {LocalProjectAuthority, ProjectOutcomeUnknown, ProjectHistoryAdvanced, httpWorkspaceReply, httpWorkspaceDeltaReply} from './local-project-authority.mjs';
import {projectPostOperations} from './project-operation-routes.mjs';

const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'};
async function body(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function json(response, status, value) {
  response.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  response.end(JSON.stringify(value));
}
function authorized(request, token) {
  const actual = Buffer.from(request.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Bind only to loopback. The capability is held by the local browser and CLI. */
export async function createProjectServer({root, site, token}) {
  if (typeof token !== 'string' || !/^[a-zA-Z0-9_-]{32,}$/.test(token)) throw Error('服务令牌无效');
  const authority = new LocalProjectAuthority(root);
  const catalog=createProjectCatalog(resolve(root));
  const siteRoot = site ? await realpath(site) : undefined;
  const server = createServer(async (request, response) => {
    try {
      const address = server.address();
      const host = `127.0.0.1:${address.port}`;
      if (request.headers.host !== host || request.headers.origin && request.headers.origin !== `http://${host}`)
        return json(response, 403, {error:'不允许的来源'});
      const url = new URL(request.url, `http://${host}`);
      const path = url.pathname;
      if (path.startsWith('/api/')) {
        if (!authorized(request, token)) return json(response, 401, {error:'需要本机服务授权'});
        const segments = path.split('/').filter(Boolean);
        if(request.method==='GET'&&path==='/api/sessions')return json(response,200,await authority.list(catalog));
        if(request.method==='POST'&&path==='/api/import'){
          if(request.headers['content-type']!=='application/octet-stream')return json(response,400,{error:'导入文件类型无效'});
          const sourceName=request.headers['x-mailuo-filename'];if(typeof sourceName!=='string')return json(response,400,{error:'缺少文件名称'});
          return json(response,200,await authority.importWorkspace(await body(request),decodeURIComponent(sourceName)));
        }
        if (request.method === 'POST' && path === '/api/sessions') {
          const data = await body(request);
          const result = request.headers['content-type'] === 'application/octet-stream' ?
            await authority.open(data,decodeURIComponent(request.headers['x-mailuo-filename']??'')) : await authority.create(JSON.parse(data.toString('utf8')).name);
          return json(response, 200, result);
        }
        if (segments[1] !== 'sessions' || !segments[2]) return json(response, 404, {error:'接口不存在'});
        const sessionId = segments[2];
        if (request.method === 'POST' && segments.length === 4 && segments[3] === 'clients')
          return json(response, 200, await authority.connect(sessionId));
        const clientId = request.headers['x-mailuo-client'];
        if (typeof clientId !== 'string') return json(response, 400, {error:'缺少项目客户端'});
        if (request.method === 'GET' && segments.length === 4 && segments[3] === 'snapshot')
          return json(response, 200, await authority.snapshot(sessionId, clientId));
        if (request.method === 'GET' && segments.length === 4 && segments[3] === 'layer-targets')
          return json(response, 200, await authority.layerTargets(sessionId, clientId, url.searchParams.get('viewId') ?? undefined));
        if (request.method === 'GET' && segments.length === 4 && segments[3] === 'revision')
          return json(response, 200, await authority.revision(sessionId, clientId));
        if(request.method==='GET'&&segments.length===4&&segments[3]==='checkpoints')
          return json(response,200,await authority.listCheckpoints(sessionId,clientId));
        const checkpointPosts={'checkpoint-create':'createCheckpoint','checkpoint-preview':'previewCheckpoint','checkpoint-restore':'restoreCheckpoint'};
        if(request.method==='POST'&&segments.length===4&&Object.hasOwn(checkpointPosts,segments[3])){
          const input=JSON.parse((await body(request)).toString('utf8'));
          return json(response,200,await authority[checkpointPosts[segments[3]]](sessionId,clientId,input));
        }
        if(request.method==='POST'&&segments.length===4&&segments[3]==='rename-project'){
          const input=JSON.parse((await body(request)).toString('utf8'));
          return json(response,200,await authority.renameProject(sessionId,clientId,input));
        }
        if(request.method==='POST'&&segments.length===4&&segments[3]==='checkpoint-export'){
          const input=JSON.parse((await body(request)).toString('utf8'));
          const bytes=await authority.exportCheckpoint(sessionId,clientId,input);
          response.writeHead(200,{'content-type':'application/octet-stream','cache-control':'no-store','x-content-type-options':'nosniff'});
          return response.end(bytes);
        }
        if(request.method==='POST'&&segments.length===4&&Object.hasOwn(projectPostOperations,segments[3])){
          const input=JSON.parse((await body(request)).toString('utf8'));
          const replyFormat=request.headers['x-mailuo-workspace']==='delta-v1'?httpWorkspaceDeltaReply:httpWorkspaceReply;
          return json(response,200,await authority[projectPostOperations[segments[3]]](sessionId,clientId,input,replyFormat));
        }
        if(request.method==='POST'&&segments.length===4&&(segments[3]==='cancel-cut'||segments[3]==='cancel-cut-preview'))
          return json(response,200,await authority.cancelCut(sessionId,clientId,segments[3]==='cancel-cut-preview'));
        if (request.method === 'POST' && segments.length === 4 && segments[3] === 'export') {
          const input = JSON.parse((await body(request)).toString('utf8'));
          const result = await authority.export(sessionId, clientId, input.expectedRevision);
          response.writeHead(200, {'content-type':'application/octet-stream','cache-control':'no-store',
            'x-mailuo-revision':String(result.revision),'x-content-type-options':'nosniff'});
          return response.end(result.bytes);
        }
        return json(response, 404, {error:'接口不存在'});
      }
      if (request.method !== 'GET' || !siteRoot) return json(response, 404, {error:'页面不存在'});
      const requested = decodeURIComponent(path === '/' ? '/index.html' : path);
      const candidate = resolve(siteRoot, `.${requested}`);
      const rel = relative(siteRoot, candidate);
      if (rel === '..' || rel.startsWith(`..${sep}`) || resolve(candidate) === siteRoot) return json(response, 404, {error:'页面不存在'});
      const actual = await realpath(candidate);
      const actualRel = relative(siteRoot, actual);
      if (actualRel === '..' || actualRel.startsWith(`..${sep}`)) return json(response, 404, {error:'页面不存在'});
      let bytes = await readFile(actual);
      if (rel === 'index.html') bytes = Buffer.from(bytes.toString('utf8').replace('</head>', `<meta name="mailuo-service-token" content="${token}"></head>`));
      response.writeHead(200, {'content-type':mime[extname(actual)] ?? 'application/octet-stream',
        'cache-control':'no-store','x-content-type-options':'nosniff'});
      return response.end(bytes);
    } catch (error) {
      if (error?.code === 'ENOENT') return json(response, 404, {error:'内容不存在'});
      if (error instanceof ProjectHistoryAdvanced)
        return json(response,409,{code:'history-not-committed',...error.proof,error:'项目版本已变化，本次操作未提交。'});
      if (error instanceof ProjectOutcomeUnknown) return json(response, 503, {code:'result-unknown',error:error.message});
      return json(response, 400, {error:error instanceof Error ? error.message : '操作失败'});
    }
  });
  return server;
}
