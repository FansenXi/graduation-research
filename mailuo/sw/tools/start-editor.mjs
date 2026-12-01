import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const build = spawnSync(process.execPath, ['--run', 'build:project'], {cwd, stdio: 'inherit'});
if (build.error) throw build.error;
if (build.status !== 0) process.exit(build.status ?? 1);
await import('./run-project-server.mjs');
