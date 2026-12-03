// Login pelo Auth0 (Google e e-mail), pedidos de acesso e tela Acessos, contra um Auth0 simulado rodando aqui mesmo
import http from 'node:http';
import { createHash } from 'node:crypto';
import { startServer } from './server.mjs';

const PANEL = 8897, IDP = 8896;
const ISSUER = `http://127.0.0.1:${IDP}/`;
Object.assign(process.env, {
  AUTH0_DOMAIN: `http://127.0.0.1:${IDP}`, AUTH0_CLIENT_ID: 'cliente-teste', AUTH0_CLIENT_SECRET: 'segredo-teste',
  RASTRO_PUBLIC_URL: `http://127.0.0.1:${PANEL}`,
});
const CONNS = { 'google-oauth2': 'google-oauth2|', 'Username-Password-Authentication': 'auth0|' };

// ---- Auth0 simulado: o que a conta devolve em cada cenário
let who = {}; // { email, name, email_verified, sub, nonce, iss, deny }
let lastAuthorize = null;
const issued = new Map(); // code -> { challenge, nonce, redirect_uri, connection }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idp = http.createServer(async (req, res) => {
  const u = new URL(req.url, ISSUER);
  if (u.pathname === '/authorize') {
    const p = u.searchParams; lastAuthorize = p;
    const ok = p.get('client_id') === 'cliente-teste' && CONNS[p.get('connection')] && p.get('code_challenge_method') === 'S256' && p.get('scope').includes('email');
    const back = new URL(p.get('redirect_uri'));
    if (!ok) back.searchParams.set('error', 'invalid_request');
    else if (who.deny) back.searchParams.set('error', 'access_denied');
    else { const code = 'c' + Math.random().toString(36).slice(2); issued.set(code, { challenge: p.get('code_challenge'), nonce: p.get('nonce'), redirect_uri: p.get('redirect_uri'), connection: p.get('connection') }); back.searchParams.set('code', code); }
    back.searchParams.set('state', p.get('state'));
    res.writeHead(302, { location: back.href }); return res.end();
  }
  if (u.pathname === '/oauth/token' && req.method === 'POST') {
    let raw = ''; for await (const c of req) raw += c;
    const b = JSON.parse(raw), g = issued.get(b.code); issued.delete(b.code);
    const good = g && b.client_secret === 'segredo-teste' && b.redirect_uri === g.redirect_uri
      && createHash('sha256').update(b.code_verifier).digest('base64url') === g.challenge;
    if (!good) { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":"invalid_grant"}'); }
    const claims = { iss: who.iss || ISSUER, aud: 'cliente-teste', exp: Math.floor(Date.now() / 1000) + 3600, nonce: who.nonce || g.nonce,
      sub: who.sub || CONNS[g.connection] + '123', email: who.email, name: who.name, email_verified: who.email_verified ?? true };
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ id_token: `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`, access_token: 'x' }));
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => idp.listen(IDP, '127.0.0.1', r));

const { server, url } = await startServer({ port: PANEL });
const { setUser, findUser } = await import('../lib/users.mjs');
const ok = (c, m) => { if (!c) { console.error('FALHOU:', m); process.exitCode = 1; } else console.log('ok -', m); };

// percorre o fluxo como o navegador: /api/auth/<via> -> Auth0 -> /api/auth/callback -> painel
async function flow(scene, { via = 'google', signup = false, cookie = true, tamperState = false } = {}) {
  who = scene;
  const s = await fetch(url + '/api/auth/' + via + (signup ? '?signup=1' : ''), { redirect: 'manual' });
  const setCookie = s.headers.get('set-cookie') || '';
  const a = await fetch(s.headers.get('location'), { redirect: 'manual' });
  const cb = new URL(a.headers.get('location'));
  if (tamperState) cb.searchParams.set('state', 'outro');
  const c = await fetch(cb, { redirect: 'manual', headers: cookie ? { cookie: setCookie.split(';')[0] } : {} });
  const back = new URL(c.headers.get('location'));
  return { start: s, setCookie, back, clear: c.headers.get('set-cookie') || '', code: back.searchParams.get('auth'), error: back.searchParams.get('auth_error') };
}
const call = async (path, body, token, method) => {
  const r = await fetch(url + '/api/' + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, j: await r.json().catch(() => null) };
};
const enter = async (scene, opts) => { const f = await flow(scene, opts); return f.code ? (await call('login', { code: f.code })).j : f; };

// ---- ligado / desligado, sem ninguém cadastrado
const h = (await call('health')).j;
ok(h.google === true && h.email === true, 'health avisa que Google e e-mail estão ligados');
let f = await flow({ email: 'dev@exemplo.com' });
ok(f.start.status === 302 && f.start.headers.get('location').startsWith(ISSUER + 'authorize?'), 'botão leva para o Auth0');
ok(/HttpOnly/.test(f.setCookie) && /SameSite=Lax/.test(f.setCookie) && /Path=\/api\/auth/.test(f.setCookie), 'cookie do login é HttpOnly, SameSite=Lax, só em /api/auth');
ok(f.error === 'sem-admins', 'sem nenhum admin, o Auth0 não entra nem cria pedido');

// ---- admin entra pelo Google
await setUser('dev@exemplo.com', 'senha-do-dev-1');
f = await flow({ email: 'Dev@Exemplo.com', name: 'Dev' });
ok(f.back.origin === process.env.RASTRO_PUBLIC_URL && f.back.pathname === '/' && !!f.code, 'admin volta para o painel com código de uso único');
ok(/Max-Age=0/.test(f.clear), 'cookie do login é apagado na volta');
const dev = await call('login', { code: f.code });
ok(dev.status === 200 && dev.j.email === 'dev@exemplo.com' && dev.j.role === 'admin', 'código vira token de admin (e-mail normalizado)');
ok((await call('login', { code: f.code })).status === 401, 'o mesmo código não serve duas vezes');
ok((await call('login', { code: 'inventado' })).status === 401, 'código inventado não entra');
const me = (await call('me', null, dev.j.token)).j;
ok(me.role === 'admin' && me.email === 'dev@exemplo.com', '/api/me diz quem é e o papel');

// ---- cadastro pelo Google vira pedido
f = await flow({ email: 'ana@exemplo.com', name: 'Ana Souza' });
ok(f.error === 'pedido' && !f.code, 'conta nova pelo Google vira pedido de acesso, sem entrar');
ok((await findUser('ana@exemplo.com'))?.status === 'pending', 'pedido fica como pending');
ok((await flow({ email: 'ana@exemplo.com' })).error === 'pendente', 'tentar de novo avisa que ainda aguarda aprovação');
ok((await call('me', null, dev.j.token)).j.pending === 1, 'admin vê 1 pedido pendente');

// ---- cadastro por e-mail (Auth0) com confirmação
f = await flow({ email: 'bia@exemplo.com', email_verified: false }, { via: 'email', signup: true });
ok(lastAuthorize.get('connection') === 'Username-Password-Authentication' && lastAuthorize.get('screen_hint') === 'signup', '"Crie uma conta" abre o cadastro por e-mail do Auth0');
ok(f.error === 'confirme-email' && !(await findUser('bia@exemplo.com')), 'e-mail ainda não confirmado não cria pedido e pede a confirmação');
ok((await flow({ email: 'bia@exemplo.com' }, { via: 'email' })).error === 'pedido', 'depois de confirmar o e-mail, vira pedido');
ok(!lastAuthorize.get('screen_hint'), '"Entrar com e-mail" abre a tela de login (sem screen_hint)');

// ---- tela Acessos
const list = await call('users', null, dev.j.token);
ok(list.status === 200 && list.j.rows.length === 3 && list.j.rows[0].status === 'pending', 'Acessos lista pedidos primeiro');
ok(list.j.rows.find((r) => r.email === 'ana@exemplo.com').name === 'Ana Souza', 'pedido guarda o nome vindo do Google');
ok((await call('users', { email: 'ana@exemplo.com', action: 'approve' }, dev.j.token)).status === 200, 'admin aprova o pedido');
const ana = await enter({ email: 'ana@exemplo.com' });
ok(ana.role === 'member' && !!ana.token, 'aprovada entra como membro');
ok((await call('sites', null, ana.token)).status === 200, 'membro vê os relatórios');
ok((await call('sites', { name: 'X' }, ana.token)).status === 403, 'membro não cria site');
ok((await call('cleanup', null, ana.token)).status === 403, 'membro não roda limpeza');
ok((await call('users', null, ana.token)).status === 403, 'membro não abre Acessos');
ok((await call('me', null, ana.token)).j.pending === 0, 'membro não vê contagem de pedidos');
ok((await call('login', { email: 'ana@exemplo.com', password: 'qualquer-coisa' })).status === 401, 'quem veio do Google não tem senha local');

ok((await call('users', { email: 'bia@exemplo.com', action: 'block' }, dev.j.token)).status === 200, 'admin recusa o pedido');
ok((await flow({ email: 'bia@exemplo.com' }, { via: 'email' })).error === 'recusado', 'recusado vê aviso e não cria novo pedido');

ok((await call('users', { email: 'dev@exemplo.com', action: 'member' }, dev.j.token)).status === 400, 'admin não mexe no próprio acesso');
ok((await call('users', { email: 'ana@exemplo.com', action: 'admin' }, dev.j.token)).status === 200, 'admin promove membro a admin');
const ana2 = await enter({ email: 'ana@exemplo.com' });
ok(ana2.role === 'admin', 'promovida entra como admin');
ok((await call('users', { email: 'dev@exemplo.com', action: 'block' }, ana2.token)).status === 200, 'um admin tira o acesso de outro (sobra 1)');
ok((await call('sites', null, dev.j.token)).status === 401, 'quem perdeu o acesso cai');
ok((await call('users', { email: 'dev@exemplo.com', action: 'approve' }, ana2.token)).status === 200, 'acesso devolvido');
await call('users', { email: 'ana@exemplo.com', action: 'member' }, dev.j.token);
ok((await call('users', { email: 'ana@exemplo.com', action: 'admin' }, ana.token)).status === 403, 'membro rebaixado não consegue se promover');
ok((await call('users', { email: 'ninguem@exemplo.com', action: 'approve' }, dev.j.token)).status === 404, 'ação em e-mail inexistente dá 404');
ok((await call('users', { email: 'ana@exemplo.com', action: 'apagar-tudo' }, dev.j.token)).status === 400, 'ação desconhecida é recusada');
ok((await call('users', { email: 'bia@exemplo.com', action: 'remove' }, dev.j.token)).status === 200 && !(await findUser('bia@exemplo.com')), 'apagar da lista remove o recusado');

// ---- defesas do fluxo
ok((await flow({ email: 'dev@exemplo.com', email_verified: false })).error === 'sem-email', 'e-mail não confirmado pelo Google é recusado');
ok((await flow({ email: 'dev@exemplo.com', sub: 'auth0|999' })).error === 'falhou', 'botão Google com identidade de e-mail é recusado');
ok((await flow({ email: 'dev@exemplo.com', sub: 'google-oauth2|1' }, { via: 'email' })).error === 'falhou', 'botão e-mail com identidade do Google é recusado');
ok((await flow({ email: 'dev@exemplo.com', nonce: 'outro' })).error === 'falhou', 'nonce trocado é recusado');
ok((await flow({ email: 'dev@exemplo.com', iss: 'https://outro.auth0.com/' })).error === 'falhou', 'emissor diferente é recusado');
ok((await flow({ email: 'dev@exemplo.com' }, { cookie: false })).error === 'expirado', 'volta sem o cookie do navegador é recusada');
ok((await flow({ email: 'dev@exemplo.com' }, { tamperState: true })).error === 'expirado', 'state trocado é recusado');
ok((await flow({ deny: true })).error === 'negado', 'cancelar no Auth0 volta com aviso');
ok((await fetch(url + '/api/auth/outra', { redirect: 'manual' })).status === 404, 'rota de auth desconhecida dá 404');

ok((await call('login', { email: 'dev@exemplo.com', password: 'senha-do-dev-1' })).status === 200, 'senha do Rastro continua funcionando para o admin');
process.env.AUTH0_EMAIL = '0';
ok((await call('health')).j.email === false && (await fetch(url + '/api/auth/email', { redirect: 'manual' })).headers.get('location').includes('auth_error=falhou'), 'AUTH0_EMAIL=0 desliga o botão de e-mail');
delete process.env.AUTH0_CLIENT_SECRET;
ok((await call('health')).j.google === false && (await fetch(url + '/api/auth/google', { redirect: 'manual' })).status === 404, 'sem as variáveis do Auth0, tudo fica desligado');

server.close(); idp.close();
process.exit(process.exitCode || 0);
