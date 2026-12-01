import {defaultPort, serviceToken} from '../project-service-config.mjs';

/** CLI and MCP share the same authenticated local transport. Bodies contain user intent only. */
export async function projectHttp() {
  const port = process.env.MAILUO_SERVICE_PORT || defaultPort;
  const url = new URL(process.env.MAILUO_SERVICE_URL || ('http://127.0.0.1:' + port));
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' ||
      url.username || url.password || url.search || url.hash) throw Error('需要本机项目服务的 127.0.0.1 地址');
  const token = await serviceToken();
  return async function request(path, {method = 'GET', clientId, body, bytes, exportRevision} = {}) {
    const headers = new Headers({Authorization: 'Bearer ' + token});
    if (clientId) headers.set('X-Mailuo-Client', clientId);
    if (bytes || body !== undefined) headers.set('Content-Type', bytes ? 'application/octet-stream' : 'application/json');
    const response = await fetch(new URL('/api/' + path, url), {
      method, headers, redirect: 'error', body: bytes ?? JSON.stringify(body),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw Error(error.error || ('项目服务返回 HTTP ' + response.status));
    }
    if (exportRevision !== undefined) {
      if (response.headers.get('X-Mailuo-Revision') !== String(exportRevision)) throw Error('导出的项目修订与请求不一致');
      return {revision: exportRevision, bytesBase64: Buffer.from(await response.arrayBuffer()).toString('base64')};
    }
    return response.json();
  };
}
