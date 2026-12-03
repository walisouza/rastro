// Pessoas com acesso ao painel (tabela hm_users).
// - admin criado no servidor (npm run users -- add <email>): entra com e-mail + senha local (scrypt) ou pelo Auth0.
// - cadastro pelo Auth0 (Google ou e-mail + senha do Auth0): vira um PEDIDO (status pending) até um admin aprovar.
// status: pending | active | blocked. role: admin (gerencia acessos e altera configurações) | member (só vê os relatórios).
// Enquanto não houver nenhuma pessoa ativa, o painel aceita a senha única (HM_PASSWORD).
import { scrypt as _scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';
import { q, one } from './db.mjs';

const scrypt = promisify(_scrypt);
const N = 16384, R = 8, P = 1, LEN = 32;
export const MIN_PASSWORD = 10;
export const MAX_PENDING = 200; // teto de pedidos na fila (evita encher a tabela)

export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(String(pw), salt, LEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// hash de uma senha aleatória, usado quando o e-mail não existe ou não tem senha local (o tempo de resposta fica igual)
let dummy = null;
export async function verifyPassword(pw, stored) {
  if (!stored) { dummy ||= await hashPassword(randomBytes(12).toString('hex')); stored = dummy; pw = ''; }
  const [alg, n, r, p, salt, key] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64url');
  const got = await scrypt(String(pw), Buffer.from(salt, 'base64url'), want.length, { N: +n, r: +r, p: +p });
  return got.length === want.length && timingSafeEqual(got, want) && pw !== '';
}

// pessoas ativas (e-mail -> papel), com cache curto: remover, recusar ou rebaixar alguém vale em até 30 s
let cache = null, cacheAt = 0;
export async function activeEmails({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 30e3) return cache;
  try {
    cache = new Map((await q(`select email, role from hm_users where status = 'active'`)).map((r) => [r.email, r.role]));
    cacheAt = Date.now();
  } catch (e) {
    if (!cache) throw e; // primeira leitura falhou: não dá para decidir com segurança
  }
  return cache;
}
const dirty = () => { cache = null; };

export async function findUser(email) {
  return one(`select email, pw_hash, status, role, name, provider from hm_users where email = $1`, [normEmail(email)]);
}

// admin pelo servidor: cria, troca a senha e (re)ativa como admin
export async function setUser(email, password) {
  email = normEmail(email);
  if (!validEmail(email)) throw new Error('E-mail inválido: ' + email);
  if (String(password).length < MIN_PASSWORD) throw new Error(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  const h = await hashPassword(password);
  const r = await one(`insert into hm_users (email, pw_hash, status, role) values ($1, $2, 'active', 'admin')
    on conflict (email) do update set pw_hash = excluded.pw_hash, status = 'active', role = 'admin', updated_at = now()
    returning (xmax = 0) as created`, [email, h]);
  dirty();
  return { email, created: !!r?.created };
}

// cadastro pelo Auth0: entra na fila. Devolve 'pedido' (novo), 'cheio' (fila lotada) ou o status de quem já existe.
export async function requestAccess(email, name, provider) {
  email = normEmail(email);
  const cur = await findUser(email);
  if (cur) return cur.status;
  const { n } = await one(`select count(*)::int as n from hm_users where status = 'pending'`);
  if (n >= MAX_PENDING) return 'cheio';
  await q(`insert into hm_users (email, status, role, name, provider) values ($1, 'pending', 'member', $2, $3)
    on conflict (email) do nothing`, [email, String(name || '').slice(0, 120) || null, provider]);
  return 'pedido';
}

export async function touchLogin(email, name, provider) {
  await q(`update hm_users set last_login = now(), name = coalesce(name, $2), provider = coalesce(provider, $3) where email = $1`,
    [normEmail(email), String(name || '').slice(0, 120) || null, provider || null]);
}

// ações da tela Acessos. Regras: ninguém mexe em si mesmo; sempre sobra pelo menos um admin ativo.
const ACTIONS = {
  approve: `status = 'active'`,
  block: `status = 'blocked'`,
  admin: `role = 'admin'`,
  member: `role = 'member'`,
};
export async function changeUser(actor, email, action) {
  email = normEmail(email);
  const u = await findUser(email);
  if (!u) throw Object.assign(new Error('Pessoa não encontrada'), { status: 404 });
  if (email === normEmail(actor)) throw Object.assign(new Error('Você não pode alterar o seu próprio acesso'), { status: 400 });
  if (action !== 'remove' && !ACTIONS[action]) throw Object.assign(new Error('Ação inválida'), { status: 400 });
  const losesAdmin = u.status === 'active' && u.role === 'admin' && ['block', 'member', 'remove'].includes(action);
  if (losesAdmin) {
    const { n } = await one(`select count(*)::int as n from hm_users where status = 'active' and role = 'admin'`);
    if (n <= 1) throw Object.assign(new Error('Precisa sobrar pelo menos um admin'), { status: 400 });
  }
  if (action === 'remove') await q(`delete from hm_users where email = $1`, [email]);
  else await q(`update hm_users set ${ACTIONS[action]}, updated_at = now() where email = $1`, [email]);
  dirty();
  return true;
}

export async function removeUser(email) {
  const rows = await q(`delete from hm_users where email = $1 returning email`, [normEmail(email)]);
  dirty();
  return rows.length > 0;
}

export async function listUsers() {
  return q(`select email, name, provider, status, role, created_at, updated_at, last_login, (pw_hash is not null) as has_password
    from hm_users order by case status when 'pending' then 0 when 'active' then 1 else 2 end, email`);
}

export async function pendingCount() {
  return (await one(`select count(*)::int as n from hm_users where status = 'pending'`)).n;
}
