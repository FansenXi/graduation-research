import {defineConfig} from 'vite';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const dir=path.dirname(fileURLToPath(import.meta.url));
const store=process.env.MAILUO_SHARED_WORKSPACE;
export default defineConfig(async()=>({
  plugins:store?[(await import(new URL('../../tools/workspace-store-http.mjs',import.meta.url).href)).workspaceStorePlugin(path.resolve(store))]:[],
  server:{
    fs:{allow:[path.resolve(dir,'../..')]},
    port:5173,
    watch:{
      // Windows file watching of atomic editor temp files can crash the dev server with EBUSY.
      // Polling avoids the native watcher entirely at this small project size.
      usePolling:true,
      interval:400,
      ignored:[
        '**/.*.tmpdir/**',
        '**/*.tmpdir/**',
        '**/*.tmp',
        '**/*.swp',
        '**/.vite/**',
      ],
    },
  },
  build:{
    target:'es2022',
    rollupOptions:{
      input:{
        main:path.resolve(dir,'index.html'),
        spatial:path.resolve(dir,'spatial.html'),
        bench:path.resolve(dir,'spatial-bench.html'),
        motionLab:path.resolve(dir,'motion-lab.html'),
      },
    },
  },
}));
