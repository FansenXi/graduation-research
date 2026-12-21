import {isAbsolute, relative, resolve, sep} from 'node:path';
import {mkdir, realpath} from 'node:fs/promises';
import {once} from 'node:events';
import {defaultPort, serviceToken, sessionRoot} from './project-service-config.mjs';
import {createProjectServer} from './local-project-server.mjs';

export async function startProjectService(site) {
  const root = sessionRoot();
  const portText = process.env.MAILUO_SERVICE_PORT ?? String(defaultPort);
  const port = Number(portText);
  if (!/^(0|[1-9][0-9]*)$/.test(portText) || !Number.isInteger(port) || port > 65535)
    throw Error('MAILUO_SERVICE_PORT 需要 0 到 65535 之间的整数');
  await mkdir(root, {recursive:true, mode:0o700});
  const relativeData = relative(await realpath(site), await realpath(root));
  if (!isAbsolute(relativeData) && relativeData !== '..' && !relativeData.startsWith('..' + sep))
    throw Error('项目存储目录必须位于静态站点目录之外。');
  const server = await createProjectServer({root,site,token:await serviceToken(true)});
  server.listen(port, '127.0.0.1');
  await once(server,'listening');
  return {server,info:{address:`http://127.0.0.1:${server.address().port}`,pid:process.pid,root,site}};
}
