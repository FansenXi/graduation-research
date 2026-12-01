import {randomBytes} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

export const defaultPort = 5180;
export const sessionRoot = () => resolve(process.env.MAILUO_SERVICE_ROOT || join(homedir(), '.mailuo', 'projects'));

export async function serviceToken(create = false) {
  if (process.env.MAILUO_SERVICE_TOKEN) return process.env.MAILUO_SERVICE_TOKEN;
  const root = sessionRoot();
  const file = join(root, 'service-token');
  if (create) {
    await mkdir(root, {recursive: true, mode: 0o700});
    try {
      await writeFile(file, randomBytes(32).toString('base64url'), {flag: 'wx', mode: 0o600});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  try {
    return (await readFile(file, 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw Error('未找到服务凭据，请先启动项目服务，或设置 MAILUO_SERVICE_ROOT 和 MAILUO_SERVICE_URL。');
  }
}
