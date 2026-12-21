import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {startProjectService} from './start-project-service.mjs';

const site = resolve(process.env.MAILUO_SERVICE_SITE || fileURLToPath(new URL('../apps/web-react/dist/', import.meta.url)));
const {info}=await startProjectService(site);
process.stdout.write(JSON.stringify(info)+'\n');
