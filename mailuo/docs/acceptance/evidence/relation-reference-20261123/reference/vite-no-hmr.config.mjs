import { defineConfig } from 'vite';
import path from 'node:path';
export default defineConfig({server:{hmr:false,fs:{allow:[path.resolve('../..')]}}});
