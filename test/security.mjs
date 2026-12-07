// Regressões da auditoria de segurança (dez/2026): cada bloco trava um achado corrigido. Tudo local, dados fictícios.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { startServer } from './server.mjs';

process.env.HM_DIRECT = '1'; // grava cada lote na hora, como o servidor de produção
process.env.HM_SECRET = 'segredo-de-teste-' + 'x'.repeat(24);
const { server, url, db } = await startServer({ port: 8893 });
const { setUser, removeUser } = await import('../lib/users.mjs');
const { seoCheck } = await import('../lib/seo.mjs');
const { startLogin } = await import('../lib/auth0.mjs');
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const call = async (path, body, token, ip = '10.0.0.1', extra = {}) => {
  const r = await fetch(url + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...(token ? { authorization: 'Bearer ' + token } : {}), ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, j: await r.json().catch(() => null) };
};
const uuid = () => crypto.randomUUID();
const q = (sql, p = []) => db.query(sql, p).then((r) => r.rows);

// 1) senha única: trava por IP depois de 5 erros
const legacy = await call('login', { password: 'teste123' });
ok(legacy.status === 200 && legacy.j.token, 'senha única entra');
for (let i = 0; i < 5; i++) await call('login', { password: 'errada' }, null, '10.0.0.66');
ok((await call('login', { password: 'teste123' }, null, '10.0.0.66')).status === 429, 'senha única: 5 erros travam o IP (nem a senha certa entra)');
ok((await call('login', { password: 'teste123' }, null, '10.0.0.67')).status === 200, 'senha única: outro IP segue entrando');

// 2) token de pessoa removida não volta a valer quando a lista de ativos fica vazia
await setUser('ex@exemplo.com', 'senha-do-ex-123');
const ex = await call('login', { email: 'ex@exemplo.com', password: 'senha-do-ex-123' });
ok(ex.status === 200 && ex.j.token, 'admin cadastrado entra');
await removeUser('ex@exemplo.com');
ok((await call('sites', null, ex.j.token)).status === 401, 'removido o único admin, o token dele não vira admin');
ok((await call('sites', null, legacy.j.token)).status === 200, 'sem ninguém cadastrado, o token da senha única vale');

// 3) rajada de senhas erradas ao mesmo tempo: no máximo 5 chegam a conferir a senha
await setUser('alvo@exemplo.com', 'senha-do-alvo-123');
const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => call('login', { email: 'alvo@exemplo.com', password: 'chute-' + i }, null, '10.1.0.' + i)));
const tried = burst.filter((r) => r.status === 401).length;
ok(tried <= 5 && burst.some((r) => r.status === 429), `rajada de 12 pedidos: ${tried} conferidos, o resto travado`);
ok((await call('login', { email: 'alvo@exemplo.com', password: 'senha-do-alvo-123' }, null, '10.1.1.1')).status === 429, 'depois da rajada, o e-mail fica travado');
const admin = (await (async () => { await setUser('adm@exemplo.com', 'senha-do-adm-123'); return call('login', { email: 'adm@exemplo.com', password: 'senha-do-adm-123' }, null, '10.2.0.1'); })()).j.token;
ok(!!admin, 'admin de teste entra');

// sites e sessões fictícios (dois sites do mesmo grupo e um fora)
const site = async (name, group = '') => (await q(`insert into hm_sites (name, link_group) values ($1, $2) returning id, site_key`, [name, group]))[0];
const A = await site('A', 'grupo'), B = await site('B', 'grupo'), X = await site('X');
const batch = (st, s, extra = {}) => ({ k: st.site_key, s: { vid: 'v-' + s.id.slice(0, 8), ts: Date.now() - 1000, now: Date.now(), dev: 'desktop', lp: '/', ...s },
  p: [{ id: uuid(), seq: 1, url: 'https://exemplo.com/', path: '/', title: 't', ts: Date.now() - 900 }], e: [], ...extra });

// 4) blobs de gravação não ficam órfãos quando o lote é recusado
const sA = uuid();
ok((await call('collect', batch(A, { id: sA }))).status === 202, 'sessão no site A');
const blobCount = () => [...globalThis.__HM_TEST_BLOBS.values()].reduce((n, m) => n + m.size, 0);
const before = blobCount();
const pv = uuid();
const rej = await call('collect', batch(X, { id: sA }, { p: [{ id: pv, seq: 1, url: 'https://x/', path: '/', title: 't', ts: Date.now() }], r: [{ d: Buffer.from('gravação').toString('base64'), pv, seq: 0, enc: 'raw' }] }));
ok(rej.status === 409, 'lote com sessão de outro site é recusado (409)');
ok(blobCount() === before, 'gravação do lote recusado foi apagada');

// 5) chave de site: formato inválido nem consulta o banco
ok((await call('collect', { k: 'x'.repeat(300), s: { id: uuid() } })).status === 404, 'site_key fora do formato = 404');

// 6) ligação entre sites (_rs) só dentro do grupo; link compartilhado congela a jornada
const sB = uuid();
await call('collect', batch(B, { id: sB, from: sA }));
const prev = async (id) => (await q(`select prev_session_id p from hm_sessions where id = $1`, [id]))[0]?.p;
ok((await prev(sB)) === sA, 'site do mesmo grupo liga a sessão de origem');
const sX = uuid();
await call('collect', batch(X, { id: sX, from: sA }));
ok((await prev(sX)) == null, 'site sem grupo não liga em sessão alheia');
const sh = await call('share?id=' + sB + '&days=1', null, admin, '10.2.0.1');
ok(sh.status === 200 && sh.j.token, 'admin cria link compartilhado');
const sC = uuid();
await call('collect', batch(A, { id: sC, from: sB })); // alguém liga uma sessão nova depois do link criado
const view = await call('shared?t=' + encodeURIComponent(sh.j.token));
const seen = new Set([...(view.j?.chain || []).map((c) => c.id), ...(view.j?.pageviews || []).map((p) => p.sid)]);
ok(view.status === 200 && seen.has(sA) && seen.has(sB) && !seen.has(sC), 'link compartilhado mostra só a jornada do momento em que foi criado');

// 7) dispositivo fora da lista não é gravado como veio
const sD = uuid();
await call('collect', batch(X, { id: sD, dev: '<img src=x onerror=alert(1)>' }));
ok((await q(`select device from hm_sessions where id = $1`, [sD]))[0]?.device == null, 'dispositivo desconhecido vira nulo no banco');

// 8) erros internos não vazam mensagem em rotas abertas
ok(!/erro interno:/.test(JSON.stringify((await call('shared?t=a.b')).j || {})), 'rota aberta não mostra detalhe de erro');

// 9) painel: devName e medidas da gravação escapadas antes do HTML
const appSrc = await (await import('node:fs/promises')).readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const hmSrc = await (await import('node:fs/promises')).readFile(new URL('../public/heatmap.js', import.meta.url), 'utf8');
const pick = (src, re) => { const m = src.match(re); if (!m) throw new Error('trecho não encontrado: ' + re); return m[0].replace(/^export /, ''); };
const devName = new Function(pick(appSrc, /export const esc = .*\n/) + pick(appSrc, /export const devName = .*\n/) + 'return devName;')();
ok(devName('mobile') === 'Mobile' && !/</.test(devName('<img src=x onerror=alert(1)>')), 'devName escapa dispositivo desconhecido');
const px = new Function(pick(hmSrc, /const px = .*\n/) + 'return px;')();
ok(px('100" onload="x', 800) === 800 && px(1e9) === 20000 && px(undefined, null) === null, 'largura/altura da gravação: só número, com teto');

// 10) checklist de SEO não busca endereços fora do domínio do site
const asked = [];
const fakeFetch = async (u) => {
  asked.push(u);
  if (u === 'https://loja.com.br/') return { ok: false, status: 302, url: u, text: async () => '', headers: { get: (h) => (h === 'location' ? 'http://169.254.169.254/latest/meta-data/' : '') } };
  if (u === 'https://loja.com.br/robots.txt') return { ok: true, status: 200, url: u, text: async () => 'User-agent: *\nSitemap: http://127.0.0.1:5432/sitemap.xml', headers: { get: () => 'text/plain' } };
  return { ok: true, status: 200, url: u, text: async () => '<title>ok</title>', headers: { get: () => 'text/html' } };
};
const seoQ = async (sql) => (/hm_pageviews/.test(sql) ? [{ path: '/interna', url: 'http://10.0.0.5:8080/admin', views: 9 }, { path: '@evil.com/x', url: null, views: 3 }] : []);
await seoCheck({ site: { id: uuid(), domains: ['loja.com.br'] }, q: seoQ, fetchImpl: fakeFetch });
const off = asked.filter((u) => { const h = new URL(u).hostname; return h !== 'loja.com.br' && !h.endsWith('.loja.com.br'); });
ok(asked.length > 0 && off.length === 0, 'SEO: redirecionamento, robots e URL gravada não saem do domínio' + (off.length ? ' (pediu ' + off.join(', ') + ')' : ''));

// 11) Auth0: fila de logins cheia descarta o mais antigo em vez de recusar todo mundo
const cfg = { domain: 'https://idp.invalid', clientId: 'c', redirectUri: 'https://painel.invalid/api/auth/callback', google: 'google-oauth2', database: 'db', email: true };
let refused = false;
try { for (let i = 0; i < 2100; i++) startLogin(cfg, 'google'); } catch { refused = true; }
ok(!refused, 'Auth0: 2100 inícios de login seguidos não travam o login');

server.close();

// 12) servidor de produção: URL ou Host malformado responde 400/normal, sem derrubar o processo
const PORT = 8892;
const child = spawn(process.execPath, ['server/index.mjs'], { env: { PATH: process.env.PATH, PORT: String(PORT), HOST: '127.0.0.1', HM_PASSWORD: 'teste123' }, stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((res, rej) => { child.stdout.on('data', (d) => /no ar/.test(d) && res()); child.on('exit', rej); setTimeout(res, 4000); });
const raw = (lines) => new Promise((res) => {
  const s = net.connect(PORT, '127.0.0.1', () => s.write(lines.join('\r\n') + '\r\n\r\n'));
  let out = ''; s.on('data', (d) => (out += d)); s.on('end', () => res(out)); s.on('error', () => res(out)); setTimeout(() => { s.destroy(); res(out); }, 2000);
});
const r1 = await raw(['GET //[ HTTP/1.1', 'Host: localhost', 'Connection: close']);
const r2 = await raw(['GET /config.js HTTP/1.1', 'Host: [', 'Connection: close']);
const r3 = await raw(['GET /config.js HTTP/1.1', 'Host: localhost', 'Connection: close']);
ok(/^HTTP\/1\.1 4\d\d/.test(r1), 'caminho malformado responde 4xx: ' + r1.split('\r\n')[0]);
ok(/^HTTP\/1\.1 200/.test(r2), 'Host malformado não derruba: ' + r2.split('\r\n')[0]);
ok(child.exitCode == null && /^HTTP\/1\.1 200/.test(r3), 'servidor segue no ar depois dos pedidos malformados');
child.kill();

console.log(fails ? `\n${fails} falha(s)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
