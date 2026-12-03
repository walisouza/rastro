// Login com Google pelo Auth0 (OpenID Connect: authorization code + PKCE, trocado no servidor).
// Liga sozinho quando existem AUTH0_DOMAIN, AUTH0_CLIENT_ID, AUTH0_CLIENT_SECRET e RASTRO_PUBLIC_URL.
// O Google só confirma QUEM é a pessoa; quem entra continua sendo decidido pela lista de admins (hm_users).
import { createHash, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';

export function auth0Config(env) {
  const domain = env('AUTH0_DOMAIN'), clientId = env('AUTH0_CLIENT_ID'), clientSecret = env('AUTH0_CLIENT_SECRET'), pub = env('RASTRO_PUBLIC_URL');
  if (!domain || !clientId || !clientSecret || !pub) return null;
  const base = (/^https?:\/\//.test(domain) ? domain : 'https://' + domain).replace(/\/+$/, '');
  const origin = pub.replace(/\/+$/, '');
  return {
    base, issuer: base + '/', clientId, clientSecret, origin,
    connection: env('AUTH0_CONNECTION') || 'google-oauth2',
    redirectUri: origin + '/api/auth/callback',
    secure: origin.startsWith('https:'),
  };
}

export class LoginError extends Error {}
const COOKIE = 'rastro_oauth';
const PENDING_MS = 10 * 60e3, CODE_MS = 60e3;
const pending = new Map(); // state -> { nonce, verifier, at }
const codes = new Map(); //   código de uso único (volta para o painel) -> { email, at }
const rnd = (n = 32) => randomBytes(n).toString('base64url');
const sweep = (map, ttl) => { const now = Date.now(); for (const [k, v] of map) if (now - v.at > ttl) map.delete(k); };

// 1) manda a pessoa para o Auth0 (já direto no Google)
export function startLogin(cfg) {
  sweep(pending, PENDING_MS);
  if (pending.size > 2000) throw new LoginError('ocupado');
  const state = rnd(), nonce = rnd(), verifier = rnd();
  pending.set(state, { nonce, verifier, at: Date.now() });
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: cfg.redirectUri, scope: 'openid email profile',
    connection: cfg.connection, state, nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { location: `${cfg.base}/authorize?${q}`, cookie: cookie(cfg, state, 600) };
}
// o cookie amarra a volta do Auth0 ao mesmo navegador que começou o login
export const clearCookie = (cfg) => cookie(cfg, '', 0);
function cookie(cfg, v, age) { return `${COOKIE}=${v}; Path=/api/auth; Max-Age=${age}; HttpOnly; SameSite=Lax${cfg.secure ? '; Secure' : ''}`; }
function readCookie(header, name) {
  for (const part of String(header || '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return '';
}

// 2) volta do Auth0: confere state + cookie, troca o code pelo id_token e devolve o e-mail confirmado
export async function finishLogin(cfg, url, cookieHeader) {
  const state = url.searchParams.get('state') || '';
  const p = state ? pending.get(state) : null;
  if (p) pending.delete(state);
  if (url.searchParams.get('error')) throw new LoginError('negado'); // a pessoa cancelou ou o Auth0 recusou
  const code = url.searchParams.get('code');
  if (!p || !code || readCookie(cookieHeader, COOKIE) !== state || Date.now() - p.at > PENDING_MS) throw new LoginError('expirado');

  let r, j;
  try {
    r = await fetch(cfg.base + '/oauth/token', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10e3),
      body: JSON.stringify({ grant_type: 'authorization_code', client_id: cfg.clientId, client_secret: cfg.clientSecret, code, code_verifier: p.verifier, redirect_uri: cfg.redirectUri }),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) { console.error('[auth0] sem resposta do /oauth/token:', e.message); throw new LoginError('falhou'); }
  if (!r.ok || !j.id_token) { console.error('[auth0] /oauth/token recusou:', r.status, j.error || '', j.error_description || ''); throw new LoginError('falhou'); }

  // O id_token veio direto do Auth0, por HTTPS e autenticado com o client secret: pela OIDC Core (3.1.3.7, item 6)
  // a validação do TLS substitui a da assinatura. Conferimos emissor, público, validade e nonce.
  let c;
  try { c = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()); } catch { throw new LoginError('falhou'); }
  const aud = [].concat(c.aud);
  const ok = c.iss === cfg.issuer && aud.includes(cfg.clientId) && c.exp * 1000 > Date.now() - 60e3 && c.nonce === p.nonce
    && (cfg.connection !== 'google-oauth2' || String(c.sub || '').startsWith('google-oauth2|'));
  if (!ok) { console.error('[auth0] id_token não confere (iss/aud/exp/nonce/sub)'); throw new LoginError('falhou'); }
  if (!c.email || c.email_verified !== true) throw new LoginError('sem-email');
  return String(c.email).trim().toLowerCase();
}

// 3) o painel recebe um código curto (60 s, uso único) e troca pelo token em POST /api/login
export function issueCode(email) {
  sweep(codes, CODE_MS);
  const c = rnd();
  codes.set(c, { email, at: Date.now() });
  return c;
}
export function redeemCode(c) {
  const v = c ? codes.get(c) : null;
  if (v) codes.delete(c);
  return v && Date.now() - v.at <= CODE_MS ? v.email : null;
}
