// Rastro — servidor de produção em Node (cPanel/Passenger, VPS ou qualquer host com Node 20+).
// Entrega no mesmo endereço: /api/* (lib/api.mjs), o painel (public/) e o script t.js.
// Variáveis: DATABASE_URL (Postgres), HM_PASSWORD, HM_SECRET, HM_BLOB_DIR (pasta das gravações),
//            AUTH0_DOMAIN, AUTH0_CLIENT_ID, AUTH0_CLIENT_SECRET e RASTRO_PUBLIC_URL (login com Google, opcional),
//            RASTRO_READ_KEY e PAGESPEED_KEY (opcionais), PORT (o Passenger define sozinho), HOST (ex.: 127.0.0.1).
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.HM_DIRECT ??= '1'; // grava cada lote direto no banco (sem fila)
const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

const missing = ['DATABASE_URL', 'HM_BLOB_DIR'].filter((k) => !process.env[k]);
if (missing.length) console.error('[rastro] faltam variáveis:', missing.join(', '));
const { handle } = await import('../lib/api.mjs');

async function serveStatic(pathname, res) {
  // o painel chama a API no mesmo endereço: config.js vazio (o do repositório aponta para o Supabase)
  if (pathname === '/config.js') {
    res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' });
    return res.end('window.RASTRO_API = "";\n');
  }
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT) || file.split(sep).some((p) => p.startsWith('.'))) { res.writeHead(404); return res.end('not found'); }
  try {
    if (!(await stat(file)).isFile()) throw new Error('dir');
    const ext = extname(file);
    const headers = { 'content-type': MIME[ext] || 'application/octet-stream', 'x-content-type-options': 'nosniff' };
    // t.js roda nos sites dos clientes: cache curto e liberado para qualquer origem
    if (rel === 't.js') Object.assign(headers, { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' });
    else if (rel.startsWith('vendor/') || ext === '.png') headers['cache-control'] = 'public, max-age=86400';
    else headers['cache-control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('not found');
  }
}

const server = http.createServer(async (req, res) => {
  // Host e caminho vêm do cliente: URL inválida responde 400 em vez de derrubar o processo
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); }
  catch {
    try { url = new URL(req.url, 'http://localhost'); }
    catch { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('bad request'); }
  }
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const chunks = []; let size = 0;
      for await (const c of req) { size += c.length; if (size > 6e6) { res.writeHead(413); return res.end('payload too large'); } chunks.push(c); }
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const r = await handle(new Request(url, { method: req.method, headers, body: hasBody && chunks.length ? Buffer.concat(chunks) : undefined }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    await serveStatic(url.pathname, res);
  } catch (e) {
    console.error('[rastro]', req.method, url.pathname, e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'erro interno' }));
  }
});

const port = Number(process.env.PORT) || 3000;
// HOST=127.0.0.1 deixa o Rastro só para o próprio servidor (o Apache faz o proxy); sem HOST, escuta em todas as interfaces
const host = process.env.HOST || undefined;
server.listen(port, host, () => console.log(`[rastro] no ar em ${host || '*'}:${port}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
