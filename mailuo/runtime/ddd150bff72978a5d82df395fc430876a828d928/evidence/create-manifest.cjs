const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root='D:/Grad/mailuo/runtime/ddd150bff72978a5d82df395fc430876a828d928',site=path.join(root,'site');
const walk=(dir,rel='')=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(dir,e.name),path.posix.join(rel,e.name)):[path.posix.join(rel,e.name)]);
const files=walk(site).sort().map(name=>{const bytes=fs.readFileSync(path.join(site,name));return {path:name,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}});
fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify({commit:'ddd150bff72978a5d82df395fc430876a828d928',swTree:'9eed46cacb447946c0ee2f666f641e308be0bb08',node:process.version,files},null,2)+'\n');console.log(JSON.stringify({count:files.length,files},null,2));
