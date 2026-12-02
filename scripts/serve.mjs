import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const types={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.mjs':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.svg':'image/svg+xml','.ttf':'font/ttf','.json':'application/json;charset=utf-8','.txt':'text/plain;charset=utf-8','.png':'image/png'};
export async function startServer({port=0,root=process.cwd()}={}) {
  const directory=resolve(root);
  const server=http.createServer(async(req,res)=>{
    try {const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const path=resolve(directory,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
      if(!path.startsWith(directory+sep)) {res.writeHead(403);res.end();return;}
      const bytes=await readFile(path);res.writeHead(200,{'content-type':types[extname(path)] || 'application/octet-stream'});res.end(bytes);
    }catch{res.writeHead(404);res.end('Not found');}
  });
  await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  return {url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {const server=await startServer({port:Number(process.env.PORT)||4173});console.log(server.url);}
