import http from 'node:http';
import catalog from './api/catalog.js';
import quote from './api/quote.js';
import supply from './api/b2b-quote.js';

const endpoints=new Map([['/api/catalog',catalog],['/api/quote',quote],['/api/b2b-quote',supply]]);
const pages=new Map([['/','/index.html'],['/app','/index.html'],['/product','/product.html'],['/operator','/operator.html']]);
async function handleApi(endpoint,req,res,url){
  res.status=code=>{res.statusCode=code;return res;};
  res.json=value=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));};
  req.query=Object.fromEntries(url.searchParams);
  if(req.method==='POST'){
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return res.status(415).json({ok:false,error:'JSON_REQUIRED'});
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      size+=chunk.length;
      if(size>65536)return res.status(413).json({ok:false,error:'BODY_TOO_LARGE'});
      chunks.push(chunk);
    }
    try{req.body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
    catch{return res.status(400).json({ok:false,error:'INVALID_JSON'});}
  }
  return endpoint(req,res);
}
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./dist/', import.meta.url));
const port = Number(process.env.PORT || 3000);

const types = {
  '.html':'text/html; charset=utf-8',
  '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.webmanifest':'application/manifest+json; charset=utf-8',
  '.svg':'image/svg+xml',
  '.png':'image/png',
  '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg',
  '.webp':'image/webp',
  '.ico':'image/x-icon',
  '.woff2':'font/woff2'
};

function securePath(pathname) {
  const decoded=decodeURIComponent(pathname);
  if(decoded.includes('\0')||decoded.includes('\\'))throw Error('INVALID_PATH');
  const path=resolve(root,'.'+decoded);
  if(!path.startsWith(resolve(root)+sep))throw Error('INVALID_PATH');
  return path;
}

async function sendFile(res, path, cache = false) {
  const data = await readFile(path);
  res.writeHead(200, {
    'Content-Type': types[extname(path)] || 'application/octet-stream',
    'Cache-Control': cache ? 'public, max-age=31536000, immutable' : 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://dtmmjkikyfgkeimhevso.supabase.co; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    ...(cache?{}:{'Pragma':'no-cache','Expires':'0'})
  });
  res.end(data);
}

const handler = async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');

    if (url.pathname === '/healthz') {
      // A running listener is not healthy if the built application is missing.
      const ready = await stat(join(root, 'index.html'))
        .then(info => info.isFile() && info.size > 0)
        .catch(() => false);
      res.writeHead(ready ? 200 : 503, {
        'Content-Type':'application/json; charset=utf-8',
        'Cache-Control':'no-store'
      });
      return res.end(JSON.stringify({ok:ready,app:'korual-beta',runtime:'railway'}));
    }

    if (url.pathname === '/__boot') {
      const stage = String(url.searchParams.get('stage') || 'unknown')
        .replace(/[^a-z0-9_-]/gi, '')
        .slice(0, 40);
      const build = String(url.searchParams.get('build') || '')
        .replace(/[^a-z0-9._-]/gi, '')
        .slice(0, 40);
      const kind = String(url.searchParams.get('kind') || '')
        .replace(/[^a-z0-9._-]/gi, '')
        .slice(0, 40);
      const file = String(url.searchParams.get('file') || '')
        .replace(/[^a-z0-9._-]/gi, '')
        .slice(0, 80);
      const line = String(url.searchParams.get('line') || '')
        .replace(/[^0-9]/g, '')
        .slice(0, 12);
      const col = String(url.searchParams.get('col') || '')
        .replace(/[^0-9]/g, '')
        .slice(0, 12);
      console.log(
        `KORUAL_BOOT stage=${stage || 'unknown'} build=${build || 'unknown'}` +
        (kind ? ` kind=${kind}` : '') +
        (file ? ` file=${file}` : '') +
        (line ? ` line=${line}` : '') +
        (col ? ` col=${col}` : '')
      );
      res.writeHead(204, {'Cache-Control':'no-store'});
      return res.end();
    }

    if(endpoints.has(url.pathname))return await handleApi(endpoints.get(url.pathname),req,res,url);
    if(url.pathname.startsWith('/operator/api/')||url.pathname.startsWith('/api/')){
      res.writeHead(503,{'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({ok:false,error:'SERVICE_NOT_CONFIGURED'}));
    }
    let path = securePath(pages.get(url.pathname)||url.pathname);
    try {
      const info = await stat(path);
      if (info.isDirectory()) path = join(path, 'index.html');
      const isAsset = url.pathname.includes('/assets/');
      return await sendFile(res, path, isAsset);
    } catch {
      if(extname(url.pathname)){
        res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
        return res.end('Not found');
      }
      return await sendFile(res, join(root, 'index.html'), false);
    }
  } catch {
    res.writeHead(500, {'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({ok:false,error:'STATIC_SERVER_ERROR'}));
  }
};

http.createServer(handler).listen(port, '0.0.0.0', () => {
  console.log(`KORUAL Beta listening on :${port}`);
});

if (port !== 3000) {
  http.createServer(handler).listen(3000, '0.0.0.0', () => {
    console.log('KORUAL Beta compatibility listener on :3000');
  });
}
