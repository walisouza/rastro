// Login por e-mail + senha (admins) e a transição a partir da senha única
import { startServer } from './server.mjs';

const { server, url } = await startServer({ port: 8898 });
const { setUser, removeUser, listUsers, hashPassword, verifyPassword } = await import('../lib/users.mjs');
const ok = (c, m) => { if (!c) { console.error('FALHOU:', m); process.exitCode = 1; } else console.log('ok -', m); };
const call = async (path, body, token, headers = {}) => {
  const r = await fetch(url + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, j: await r.json().catch(() => null) };
};

const h = await hashPassword('senha-boa-123');
ok(await verifyPassword('senha-boa-123', h), 'scrypt confere a senha certa');
ok(!(await verifyPassword('senha-ruim-123', h)), 'scrypt recusa a errada');
ok(!(await verifyPassword('', null)), 'usuário inexistente nunca confere');

// sem admins: senha única
const legacy = await call('login', { password: 'teste123' });
ok(legacy.status === 200 && legacy.j.token, 'sem admins, a senha única entra');
ok((await call('sites', null, legacy.j.token)).status === 200, 'token da senha única abre os relatórios');

let threw = false; try { await setUser('dev@exemplo.com', 'curta'); } catch { threw = true; }
ok(threw, 'senha curta é recusada');
ok((await setUser('Dev@Exemplo.com', 'senha-do-dev-1')).created, 'admin criado (e-mail normalizado)');
ok(!(await setUser('dev@exemplo.com', 'senha-do-dev-2')).created, 'mesmo e-mail troca a senha');
await setUser('outro@exemplo.com', 'senha-do-outro');
ok((await listUsers()).length === 2, 'lista os 2 admins');

ok((await call('sites', null, legacy.j.token)).status === 401, 'com admins, o token antigo da senha única cai');
ok((await call('login', { password: 'teste123' })).status === 400, 'com admins, só senha (sem e-mail) não entra');
ok((await call('login', { email: 'dev@exemplo.com', password: 'teste123' })).status === 401, 'HM_PASSWORD não serve como senha de admin');
ok((await call('login', { email: 'dev@exemplo.com', password: 'senha-do-dev-1' })).status === 401, 'senha antiga do admin não entra');
ok((await call('login', { email: 'ninguem@exemplo.com', password: 'senha-do-dev-2' })).status === 401, 'e-mail não cadastrado não entra');

const dev = await call('login', { email: ' DEV@exemplo.com ', password: 'senha-do-dev-2' });
ok(dev.status === 200 && dev.j.email === 'dev@exemplo.com', 'admin entra com e-mail + senha');
ok((await call('sites', null, dev.j.token)).status === 200, 'token do admin abre os relatórios');

await removeUser('dev@exemplo.com');
ok((await call('sites', null, dev.j.token)).status === 401, 'admin removido perde o acesso');

const ip = { 'x-forwarded-for': '203.0.113.9' };
for (let i = 0; i < 5; i++) await call('login', { email: 'outro@exemplo.com', password: 'errada-' + i }, null, ip);
ok((await call('login', { email: 'outro@exemplo.com', password: 'senha-do-outro' }, null, ip)).status === 429, '5 erros travam o e-mail por 15 min');

server.close();
process.exit(process.exitCode || 0);
