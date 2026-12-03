// Login com Google pelo Auth0, contra um Auth0 simulado (authorize + oauth/token) rodando aqui mesmo
import http from 'node:http';
import { createHash } from 'node:crypto';
import { startServer } from './server.mjs';

const PANEL = 8897, IDP = 8896;
const ISSUER = `http://127.0.0.1:${IDP}/`;
Object.assign(process.env, {
  AUTH0_DOMAIN: `http://127.0.0.1:${IDP}`, AUTH0_CLIENT_ID: 'cliente-teste', AUTH0_CLIENT_SECRET: 'segredo-teste',
  RASTRO_PUBLIC_URL: `http://127.0.0.1:${PANEL}`,
});

// ---- Auth0 simulado: o que a "conta Google" devolve em cada cenário
let who = {}; // { email, email_verified, sub, nonce?, iss? }
const issued = new Map(); // code -> { challenge, nonce, redirect_uri }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idp = http.createServer(async (req, res) => {
  const u = new URL(req.url, ISSUER);
  if (u.pathname === '/authorize') {
    const p = u.searchParams;
    const ok = p.get('client_id') === 'cliente-teste' && p.get('connection') === 'google-oauth2' && p.get('code_challenge_method') === 'S256' && p.get('scope').includes('email');
    const back = new URL(p.get('redirect_uri'));
    if (!ok) back.searchParams.set('error', 'invalid_request');
    else if (who.deny) back.searchParams.set('error', 'access_denied');
    else { const code = 'c' + Math.random().toString(36).slice(2); issued.set(code, { challenge: p.get('code_challenge'), nonce: p.get('nonce'), redirect_uri: p.get('redirect_uri') }); back.searchParams.set('code', code); }
    back.searchParams.set('state', p.get('state'));
    res.writeHead(302, { location: back.href }); return res.end();
  }
  if (u.pathname === '/oauth/token' && req.method === 'POST') {
    let raw = ''; for await (const c of req) raw += c;
    const b = JSON.parse(raw), g = issued.get(b.code); issued.delete(b.code);
    const good = g && b.client_secret === 'segredo-teste' && b.redirect_uri === g.redirect_uri
      && createHash('sha256').update(b.code_verifier).digest('base64url') === g.challenge;
    if (!good) { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":"invalid_grant"}'); }
    const claims = { iss: who.iss || ISSUER, aud: 'cliente-teste', exp: Math.floor(Date.now() / 1000) + 3600, nonce: who.nonce || g.nonce, sub: who.sub || 'google-oauth2|123', email: who.email, email_verified: who.email_verified ?? true };
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`, access_token: 'x' }));
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => idp.listen(IDP, '127.0.0.1', r));

const { server, url } = await startServer({ port: PANEL });
const { setUser } = await import('../lib/users.mjs');
const ok = (c, m) => { if (!c) { console.error('FALHOU:', m); process.exitCode = 1; } else console.log('ok -', m); };

// percorre o fluxo como o navegador: /api/auth/google -> Auth0 -> /api/auth/callback -> painel
async function flow(scene, { cookie = true, tamperState = false } = {}) {
  who = scene;
  const s = await fetch(url + '/api/auth/google', { redirect: 'manual' });
  const setCookie = s.headers.get('set-cookie') || '';
  let a = await fetch(s.headers.get('location'), { redirect: 'manual' });
  let cb = new URL(a.headers.get('location'));
  if (tamperState) cb.searchParams.set('state', 'outro');
  const c = await fetch(cb, { redirect: 'manual', headers: cookie ? { cookie: setCookie.split(';')[0] } : {} });
  const back = new URL(c.headers.get('location'));
  return { start: s, setCookie, back, clear: c.headers.get('set-cookie') || '' };
}
const call = async (path, body, token) => {
  const r = await fetch(url + '/api/' + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
};

ok((await call('health')).j.google === true, 'health avisa que o Google está ligado');

let f = await flow({ email: 'dev@exemplo.com' });
ok(f.start.status === 302 && f.start.headers.get('location').startsWith(ISSUER + 'authorize?'), 'botão leva para o Auth0');
ok(/HttpOnly/.test(f.setCookie) && /SameSite=Lax/.test(f.setCookie) && /Path=\/api\/auth/.test(f.setCookie), 'cookie do login é HttpOnly, SameSite=Lax, só em /api/auth');
ok(f.back.searchParams.get('auth_error') === 'sem-admins', 'sem nenhum admin cadastrado, o Google não entra');

await setUser('dev@exemplo.com', 'senha-do-dev-1');
f = await flow({ email: 'Dev@Exemplo.com' });
const code = f.back.searchParams.get('auth');
ok(f.back.origin === process.env.RASTRO_PUBLIC_URL && f.back.pathname === '/' && !!code, 'admin volta para o painel com código de uso único');
ok(/Max-Age=0/.test(f.clear), 'cookie do login é apagado na volta');
const lg = await call('login', { code });
ok(lg.status === 200 && lg.j.email === 'dev@exemplo.com', 'código vira token do admin (e-mail normalizado)');
ok((await call('sites', null, lg.j.token)).status === 200, 'token do Google abre os relatórios');
ok((await call('login', { code })).status === 401, 'o mesmo código não serve duas vezes');
ok((await call('login', { code: 'inventado' })).status === 401, 'código inventado não entra');

ok((await flow({ email: 'estranho@exemplo.com' })).back.searchParams.get('auth_error') === 'nao-admin', 'conta Google que não é admin é recusada');
ok((await flow({ email: 'dev@exemplo.com', email_verified: false })).back.searchParams.get('auth_error') === 'sem-email', 'e-mail não confirmado pelo Google é recusado');
ok((await flow({ email: 'dev@exemplo.com', sub: 'auth0|999' })).back.searchParams.get('auth_error') === 'falhou', 'identidade que não é do Google é recusada');
ok((await flow({ email: 'dev@exemplo.com', nonce: 'outro' })).back.searchParams.get('auth_error') === 'falhou', 'nonce trocado é recusado');
ok((await flow({ email: 'dev@exemplo.com', iss: 'https://outro.auth0.com/' })).back.searchParams.get('auth_error') === 'falhou', 'emissor diferente é recusado');
ok((await flow({ email: 'dev@exemplo.com' }, { cookie: false })).back.searchParams.get('auth_error') === 'expirado', 'volta sem o cookie do navegador é recusada');
ok((await flow({ email: 'dev@exemplo.com' }, { tamperState: true })).back.searchParams.get('auth_error') === 'expirado', 'state trocado é recusado');
ok((await flow({ deny: true })).back.searchParams.get('auth_error') === 'negado', 'cancelar no Google volta com aviso');

ok((await call('login', { email: 'dev@exemplo.com', password: 'senha-do-dev-1' })).status === 200, 'e-mail + senha continua funcionando');
delete process.env.AUTH0_CLIENT_SECRET;
ok((await call('health')).j.google === false && (await fetch(url + '/api/auth/google', { redirect: 'manual' })).status === 404, 'sem as variáveis do Auth0, o Google fica desligado');

server.close(); idp.close();
process.exit(process.exitCode || 0);
