import {defineConfig} from 'vite';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const dir=path.dirname(fileURLToPath(import.meta.url));
const store=process.env.MAILUO_SHARED_WORKSPACE;
// Research files remain on disk but are not product routes or public assets.
function productRoutes(){
  const guard=(req:import('node:http').IncomingMessage,res:import('node:http').ServerResponse,next:()=>void)=>{
    let pathname:string;
    try{
      pathname=new URL(req.url??'/', 'http://localhost').pathname;
      for(let i=0;i<5;i++){
        const decoded=decodeURIComponent(pathname);
        if(decoded===pathname)break;
        pathname=decoded;
        if(i===4)throw Error('invalid path encoding');
      }
      pathname=path.posix.normalize(pathname.replace(/\\/g,'/')).toLowerCase();
    }
    catch{res.statusCode=400;res.end();return;}
    const segments=pathname.split('/').filter(Boolean);
    const privateResearch=segments.includes('public')||segments.includes('domain-packs')||segments[0]==='packs';
    const prototypePage=pathname.endsWith('.html')&&pathname!=='/index.html';
    const prototypeModule=/\/src\/spatial\/(preview\.tsx|motion-lab\.ts)$/.test(pathname);
    if(privateResearch||prototypePage||prototypeModule){res.statusCode=404;res.end('Not found');return;}
    next();
  };
  return {name:'product-routes',configureServer(server:import('vite').ViteDevServer){server.middlewares.use(guard);},
    configurePreviewServer(server:import('vite').PreviewServer){server.middlewares.use(guard);}};
}
export default defineConfig(async()=>({
  publicDir:false,
  plugins:[productRoutes(),...(store?[(await import(new URL('../../tools/workspace-store-http.mjs',import.meta.url).href)).workspaceStorePlugin(path.resolve(store))]:[])],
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
      input:path.resolve(dir,'index.html'),
    },
  },
}));
