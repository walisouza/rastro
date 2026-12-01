// Admins do painel: login por e-mail + senha (tabela hm_users, senha guardada com scrypt).
// Enquanto não houver nenhum admin cadastrado, o painel aceita a senha única (HM_PASSWORD).
// Cadastro só pelo servidor: npm run users -- add <email>
import { scrypt as _scrypt, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Buffer } from 'node:buffer';
import { q, one } from './db.mjs';

const scrypt = promisify(_scrypt);
const N = 16384, R = 8, P = 1, LEN = 32;
export const MIN_PASSWORD = 10;

export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = await scrypt(String(pw), salt, LEN, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// hash de uma senha aleatória, usado quando o e-mail não existe (o tempo de resposta fica igual)
let dummy = null;
export async function verifyPassword(pw, stored) {
  if (!stored) { dummy ||= await hashPassword(randomBytes(12).toString('hex')); stored = dummy; pw = ''; }
  const [alg, n, r, p, salt, key] = String(stored).split('$');
  if (alg !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64url');
  const got = await scrypt(String(pw), Buffer.from(salt, 'base64url'), want.length, { N: +n, r: +r, p: +p });
  return got.length === want.length && timingSafeEqual(got, want) && pw !== '';
}

// e-mails ativos, com cache curto (remover um admin derruba as sessões dele em até 30 s)
let cache = null, cacheAt = 0;
export async function activeEmails({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 30e3) return cache;
  try {
    cache = new Set((await q(`select email from hm_users`)).map((r) => r.email));
    cacheAt = Date.now();
  } catch (e) {
    if (!cache) throw e; // primeira leitura falhou: não dá para decidir com segurança
  }
  return cache;
}

export async function findUser(email) {
  return one(`select email, pw_hash from hm_users where email = $1`, [normEmail(email)]);
}

export async function setUser(email, password) {
  email = normEmail(email);
  if (!validEmail(email)) throw new Error('E-mail inválido: ' + email);
  if (String(password).length < MIN_PASSWORD) throw new Error(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  const h = await hashPassword(password);
  const r = await one(`insert into hm_users (email, pw_hash) values ($1, $2)
    on conflict (email) do update set pw_hash = excluded.pw_hash, updated_at = now()
    returning (xmax = 0) as created`, [email, h]);
  cache = null;
  return { email, created: !!r?.created };
}

export async function removeUser(email) {
  const rows = await q(`delete from hm_users where email = $1 returning email`, [normEmail(email)]);
  cache = null;
  return rows.length > 0;
}

export async function listUsers() {
  return q(`select email, created_at, updated_at from hm_users order by email`);
}
