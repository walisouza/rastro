// Rastro — API (coleta pública + relatórios protegidos por senha)
import { createHmac, createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { q, one, backend } from './db.mjs';
import { replay, inbox, meta, getJSON, putJSON } from './store.mjs';
import { seoCheck } from './seo.mjs';
import { activeEmails, findUser, verifyPassword, normEmail, requestAccess, touchLogin, changeUser, listUsers, pendingCount } from './users.mjs';
import { auth0Config, startLogin, finishLogin, clearCookie, issueCode, redeemCode, LoginError } from './auth0.mjs';

const env = (k) => (globalThis.Netlify?.env?.get?.(k)) ?? (globalThis.Deno?.env?.get?.(k)) ?? globalThis.process?.env?.[k];
// DIRECT: grava cada lote direto no banco (Supabase, sempre ligado). Sem DIRECT: fila no Blobs (Netlify Database).
const DIRECT = () => !!globalThis.Deno || env('HM_DIRECT') === '1';

// ---------------------------------------------------------------- utils
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, x-rastro-key',
  'access-control-max-age': '86400',
};
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const err = (msg, status = 400, headers = {}) => json({ error: msg }, status, headers);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------------------------------------------------------- auth
// Login do painel: com admins cadastrados (hm_users), e-mail + senha de cada um (lib/users.mjs).
// Sem nenhum admin: senha única da variável HM_PASSWORD, ou (sem ela) o hash guardado no banco em hm_meta('auth_pw_sha256')
let auth = { pw: null, secret: '' }, authAt = 0;
const sha256 = (v) => createHash('sha256').update(String(v)).digest('hex');
async function loadAuth() {
  if (env('HM_PASSWORD')) { auth = { pw: sha256(env('HM_PASSWORD')), secret: env('HM_SECRET') || env('HM_PASSWORD') }; return auth; }
  if (Date.now() - authAt < 300e3) return auth;
  try {
    const rows = await q(`select k, v from hm_meta where k in ('auth_pw_sha256', 'auth_secret')`);
    const m = Object.fromEntries(rows.map((r) => [r.k, r.v]));
    auth = { pw: m.auth_pw_sha256 || null, secret: m.auth_secret || m.auth_pw_sha256 || '' };
    authAt = Date.now();
  } catch { /* banco indisponível: mantém o que tinha */ }
  return auth;
}
function secret() { return auth.secret || ''; }
function sign(payload) { return createHmac('sha256', secret()).update(payload).digest('base64url'); }
export function makeToken(days = 30, email = null) {
  const p = Buffer.from(JSON.stringify({ exp: Date.now() + days * 864e5, n: randomBytes(6).toString('hex'), ...(email ? { u: email } : {}) })).toString('base64url');
  return p + '.' + sign(p);
}
function verifyToken(t) {
  if (!t || !secret()) return false;
  const [p, s] = t.split('.');
  if (!p || !s) return false;
  const a = Buffer.from(sign(p)), b = Buffer.from(s);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try { const d = JSON.parse(Buffer.from(p, 'base64url').toString()); return d.exp > Date.now() ? d : false; } catch { return false; }
}
// com pessoas ativas cadastradas, só vale token de quem continua ativo (o token da senha única deixa de valer).
// Devolve { email, role } ou false. Sem ninguém cadastrado, o token da senha única vale como admin.
async function authed(req) {
  const h = req.headers.get('authorization') || '';
  const d = verifyToken(h.replace(/^Bearer\s+/i, ''));
  if (!d) return false;
  const users = await activeEmails();
  // sem ninguém ativo, só o token da senha única (sem e-mail) vale; token de quem foi bloqueado/removido não ressuscita
  if (users.size === 0) return d.u ? false : { email: null, role: 'admin' };
  return d.u && users.has(d.u) ? { email: d.u, role: users.get(d.u) } : false;
}

// trava por e-mail e por IP: 5 erros em 15 min bloqueiam por 15 min
const fails = new Map();
const LOCK_N = 5, LOCK_MS = 15 * 60e3;
function locked(keys) { const now = Date.now(); return keys.some((k) => { const f = fails.get(k); return f && f.n >= LOCK_N && now - f.at < LOCK_MS; }); }
function failed(keys) {
  const now = Date.now();
  for (const k of keys) { const f = fails.get(k); fails.set(k, !f || now - f.at >= LOCK_MS ? { n: 1, at: now } : { n: f.n + 1, at: f.at }); }
  if (fails.size > 5000) for (const [k, f] of fails) if (now - f.at >= LOCK_MS) fails.delete(k);
}
const clientIp = (req) => (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || '?';

async function login(req) {
  await loadAuth();
  const body = await req.json().catch(() => ({}));
  const password = String(body.password || '');
  const users = await activeEmails({ fresh: true });
  if (body.code) { // volta do login com Google (lib/auth0.mjs): código de uso único
    if (!secret()) return err('HM_SECRET não configurado no servidor', 503);
    const email = redeemCode(String(body.code));
    if (!email || !users.has(email)) return err('O login expirou. Tente de novo.', 401);
    return json({ token: makeToken(30, email), email, role: users.get(email) });
  }
  if (users.size > 0) {
    const email = normEmail(body.email);
    if (!email) return err('Informe o e-mail', 400);
    if (!secret()) return err('HM_SECRET não configurado no servidor', 503);
    const keys = ['u:' + email, 'ip:' + clientIp(req)];
    if (locked(keys)) return err('Muitas tentativas. Espere 15 minutos e tente de novo.', 429);
    failed(keys); // conta a tentativa antes de qualquer await: pedidos simultâneos não passam todos pela trava
    const user = users.has(email) ? await findUser(email) : null;
    const good = await verifyPassword(password, user?.pw_hash);
    if (!user || !good) {
      await new Promise((r) => setTimeout(r, 600));
      return err('E-mail ou senha incorretos', 401);
    }
    keys.forEach((k) => fails.delete(k));
    await touchLogin(email, null, null).catch(() => {});
    return json({ token: makeToken(30, email), email, role: users.get(email) });
  }
  if (!auth.pw) return err('Senha do painel não configurada no servidor', 503);
  const pkeys = ['pw:' + clientIp(req)];
  if (locked(pkeys)) return err('Muitas tentativas. Espere 15 minutos e tente de novo.', 429);
  failed(pkeys);
  const a = Buffer.from(sha256(password)), b = Buffer.from(auth.pw);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    await new Promise((r) => setTimeout(r, 600));
    return err('Senha incorreta', 401);
  }
  pkeys.forEach((k) => fails.delete(k));
  return json({ token: makeToken() });
}

// Login pelo Auth0: /api/auth/google ou /api/auth/email (?signup=1 abre "criar conta") mandam para o Auth0;
// /api/auth/callback volta com o e-mail confirmado. Quem não está cadastrado vira pedido de acesso (um admin aprova).
const redirect = (location, headers = {}) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', ...headers } });
async function authRoute(req, url, step) {
  const cfg = auth0Config(env);
  if (!cfg) return err('login com Google não configurado no servidor', 404);
  const back = (q) => redirect(`${cfg.origin}/?${q}`, { 'set-cookie': clearCookie(cfg) });
  try {
    if (step === 'google' || step === 'email') {
      const { location, cookie } = startLogin(cfg, step, { signup: url.searchParams.get('signup') === '1' });
      return redirect(location, { 'set-cookie': cookie });
    }
    if (step !== 'callback') return err('rota não encontrada', 404);
    const { email, name, provider } = await finishLogin(cfg, url, req.headers.get('cookie'));
    await loadAuth();
    if (!secret()) return back('auth_error=falhou');
    const users = await activeEmails({ fresh: true });
    if (users.size === 0) return back('auth_error=sem-admins');
    if (users.has(email)) { await touchLogin(email, name, provider).catch(() => {}); return back('auth=' + issueCode(email)); }
    const st = await requestAccess(email, name, provider); // pedido | pending | blocked | cheio
    if (st === 'pedido') console.log('[auth0] novo pedido de acesso:', email, `(${provider})`);
    return back('auth_error=' + ({ pedido: 'pedido', pending: 'pendente', blocked: 'recusado', cheio: 'ocupado' }[st] || 'falhou'));
  } catch (e) {
    if (e instanceof LoginError) return back('auth_error=' + e.message);
    throw e;
  }
}

// tela Acessos (só admin): lista e ações (aprovar, recusar, tornar admin/membro, remover)
async function usersRoute(req, url, who) {
  if (who.role !== 'admin') return err('Só admins gerenciam acessos', 403);
  if (req.method === 'GET') return json({ rows: await listUsers(), me: who.email });
  if (req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    try { await changeUser(who.email, b.email, String(b.action || '')); }
    catch (e) { if (e.status) return err(e.message, e.status); throw e; }
    return json({ ok: true });
  }
  return err('método', 405);
}

// ---------------------------------------------------------------- config pública dos sites (no Blobs, para a coleta não acordar o banco)
// ld: domínios de todos os sites do mesmo grupo (jornada entre domínios); o script acrescenta _rs nos links para eles
const LINK_DOMAINS = `coalesce((select array_agg(distinct d) from hm_sites o, unnest(o.domains) d
              where hm_sites.link_group <> '' and o.link_group = hm_sites.link_group), '{}') as ld`;
let siteMap = null, siteMapAt = 0;
export async function syncSitesConfig() {
  if (DIRECT()) { siteMap = null; siteCache.clear(); return {}; }
  const rows = await q(`select id, site_key, domains, replay_sample, mask_text, ${LINK_DOMAINS} from hm_sites`);
  const map = Object.fromEntries(rows.map((r) => [r.site_key, { id: r.id, domains: r.domains, replay_sample: r.replay_sample, mask_text: r.mask_text, ld: r.ld }]));
  await putJSON(meta(), 'sites', map);
  siteMap = map; siteMapAt = Date.now();
  return map;
}
// só chaves curtas e simples chegam à consulta (o banco gera 20 hex); o cache guarda só sites que existem e tem teto
const siteCache = new Map();
const SITE_KEY = /^[A-Za-z0-9_-]{8,64}$/;
async function siteByKey(key) {
  if (typeof key !== 'string' || !SITE_KEY.test(key)) return null;
  if (DIRECT()) {
    const c = siteCache.get(key);
    if (c && Date.now() - c.t < 60e3) return c.site;
    if (c) siteCache.delete(key);
    const site = await one(`select id, domains, replay_sample, mask_text, ${LINK_DOMAINS} from hm_sites where site_key = $1`, [key]);
    if (site) {
      if (siteCache.size >= 500) siteCache.delete(siteCache.keys().next().value);
      siteCache.set(key, { site, t: Date.now() });
    }
    return site;
  }
  if (!siteMap || Date.now() - siteMapAt > 60e3) {
    siteMap = await getJSON(meta(), 'sites', null);
    siteMapAt = Date.now();
    if (!siteMap) siteMap = await syncSitesConfig().catch(() => ({}));
  }
  return Object.hasOwn(siteMap, key) ? siteMap[key] : null;
}
function originAllowed(site, req) {
  const domains = (site.domains || []).map((d) => d.trim().toLowerCase()).filter(Boolean);
  if (!domains.length) return true;
  const src = req.headers.get('origin') || req.headers.get('referer') || '';
  let host = '';
  try { host = new URL(src).hostname.toLowerCase(); } catch { return false; }
  return domains.some((d) => host === d || host.endsWith('.' + d));
}

// ---------------------------------------------------------------- coleta
async function collect(req) {
  const text = await req.text();
  if (text.length > 5_500_000) return err('payload too large', 413, CORS);
  let p;
  try { p = JSON.parse(text); } catch { return err('bad json', 400, CORS); }
  if (!p || typeof p.k !== 'string' || !p.s || !UUID.test(p.s.id || '')) return err('bad payload', 400, CORS);
  const site = await siteByKey(p.k);
  if (!site) return err('unknown site', 404, CORS);
  if (!originAllowed(site, req)) return err('origin not allowed', 403, CORS);

  // gravações de replay vão direto para o Blobs; o lote (com as chaves) entra na fila
  const chunks = Array.isArray(p.r) ? p.r.slice(0, 20) : [];
  p.r = [];
  for (const c of chunks) {
    if (!c || typeof c.d !== 'string' || !UUID.test(c.pv || '')) continue;
    const bytes = Buffer.from(c.d, 'base64');
    if (!bytes.length || bytes.length > 5_000_000) continue;
    const key = `${site.id}/${p.s.id}/${Date.now()}-${c.seq | 0}-${randomBytes(3).toString('hex')}`;
    await replay().set(key, bytes);
    p.r.push({ pv: c.pv, seq: c.seq | 0, ts: c.ts, snap: !!c.snap, enc: c.enc === 'raw' ? 'raw' : 'gz', size: bytes.length, key });
  }
  p.p = (Array.isArray(p.p) ? p.p : []).filter((x) => x && UUID.test(x.id || '')).slice(0, 5);
  p.e = (Array.isArray(p.e) ? p.e : []).filter((e) => e && (!e.pv || UUID.test(e.pv))).slice(0, 3000);
  if (!p.p.length && !p.e.length && !p.r.length) return json({ ok: true }, 200, CORS);
  if (DIRECT()) {
    // se o lote for recusado, apaga as gravações já salvas (sem linha em hm_replay, ninguém mais as acharia)
    const written = p.r.map((x) => x.key);
    let r;
    try { r = await one(`select hm_ingest($1::jsonb, $2::uuid) as r`, [JSON.stringify(p), site.id]); }
    catch (e) { await delKeys(written).catch(() => {}); console.error('collect', e.message); return err('bad payload', 400, CORS); }
    if (!r?.r?.ok) { await delKeys(written).catch(() => {}); return err('bad session', 409, CORS); }
    maybeCleanup();
    return json({ ok: true }, 202, CORS);
  }
  const key = `${String(Date.now()).padStart(15, '0')}-${randomBytes(4).toString('hex')}`;
  await inbox().set(key, JSON.stringify({ site: site.id, p }));
  return json({ ok: true }, 202, CORS);
}

// ---------------------------------------------------------------- fila -> banco
const FLUSH_BATCH = 150;
export async function flush(budgetMs = 8000) {
  const t0 = Date.now();
  const ib = inbox();
  const keys = await ib.list();
  let processed = 0, failed = 0, i = 0;
  while (i < keys.length && Date.now() - t0 < budgetMs) {
    const slice = keys.slice(i, i + FLUSH_BATCH);
    i += slice.length;
    const items = [];
    for (let j = 0; j < slice.length; j += 25) {
      const part = await Promise.all(slice.slice(j, j + 25).map((k) => getJSON(ib, k, null)));
      items.push(...part);
    }
    const valid = items.filter((x) => x && x.site && x.p);
    if (valid.length) {
      const r = await one(`select hm_ingest_many($1::jsonb) as r`, [JSON.stringify(valid)]);
      processed += r?.r?.ok || 0; failed += r?.r?.failed || 0;
    }
    for (let j = 0; j < slice.length; j += 25) await Promise.all(slice.slice(j, j + 25).map((k) => ib.delete(k)));
  }
  const now = new Date().toISOString();
  await putJSON(meta(), 'last_flush', { at: now, processed, failed });
  return { processed, failed, remaining: keys.length - i, at: now };
}

async function config(url) {
  const site = await siteByKey(url.searchParams.get('k') || '');
  if (!site) return err('unknown site', 404, CORS);
  return json({ rs: site.replay_sample, mt: site.mask_text, ...(site.ld?.length ? { ld: site.ld } : {}) }, 200, { ...CORS, 'cache-control': 'public, max-age=300' });
}

// ---------------------------------------------------------------- filtros comuns
function filters(url) {
  const site = url.searchParams.get('site');
  if (!UUID.test(site || '')) throw new HttpError(400, 'site inválido');
  const to = url.searchParams.get('to') ? new Date(url.searchParams.get('to')) : new Date();
  const from = url.searchParams.get('from') ? new Date(url.searchParams.get('from')) : new Date(to - 30 * 864e5);
  if (isNaN(from) || isNaN(to)) throw new HttpError(400, 'datas inválidas');
  const device = ['desktop', 'tablet', 'mobile'].includes(url.searchParams.get('device')) ? url.searchParams.get('device') : null;
  const grouped = url.searchParams.get('grouped') === '1';
  const tz = url.searchParams.get('tz') || 'America/Sao_Paulo';
  return { site, from: from.toISOString(), to: to.toISOString(), device, grouped, tz, span: to - from };
}
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }

// $1 site, $2 from, $3 to, $4 device
// conv = a sessão clicou num link de conversão (ex.: botão da ticketeria) — não conta como rejeição/saída
const S_CTE = `s as (select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv
  from hm_sessions ss join hm_sites st on st.id = ss.site_id
  where ss.site_id = $1 and ss.started_at >= $2 and ss.started_at < $3 and ($4::text is null or ss.device = $4))`;
const LABEL = (g) => (g ? `hm_label($1, pv.path)` : `pv.path`);

// ---------------------------------------------------------------- relatórios
// KPIs da visão geral ($1 site, $2 from, $3 to, $4 device) — usados pelo painel e pela API de leitura
const KPI_SQL = `with ${S_CTE}
  select count(*)::int sessions, count(distinct visitor_id)::int visitors, coalesce(sum(pageviews),0)::int pageviews,
    avg((pageviews <= 1 and not conv)::int)::float bounce, avg(visible_ms)::float avg_duration, avg(pageviews)::float pps,
    avg(conv::int)::float as conversion, count(*) filter (where conv)::int conversions,
    avg((rage_clicks > 0)::int)::float rage, avg((dead_clicks > 0)::int)::float dead, avg((errors > 0)::int)::float errors,
    avg(is_new::int)::float new_visitors, count(*) filter (where has_replay)::int replays,
    (select avg(least(100, pv.max_scroll_px * 100.0 / nullif(pv.doc_h, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float as scroll,
    (select avg(least(1, pv.active_ms * 1.0 / nullif(pv.duration_ms, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float activity
  from s`;

async function overview(url) {
  const f = filters(url);
  const base = [f.site, f.from, f.to, f.device];
  const prevFrom = new Date(new Date(f.from) - f.span).toISOString();
  const bucket = f.span <= 2.1 * 864e5 ? 'hour' : 'day';
  const kpiSql = KPI_SQL;
  const [kpis, prev, series, devices, channels, refs, landings, errors, browsers] = await Promise.all([
    one(kpiSql, base),
    one(kpiSql, [f.site, prevFrom, f.from, f.device]),
    q(`with ${S_CTE}, b as (
        select generate_series(date_trunc('${bucket}', $2::timestamptz at time zone $5), date_trunc('${bucket}', $3::timestamptz at time zone $5), interval '1 ${bucket}') b)
       select to_char(b.b, 'YYYY-MM-DD"T"HH24:MI') b, count(s.id)::int sessions, coalesce(sum(s.pageviews),0)::int pageviews,
         count(s.id) filter (where s.conv)::int converted,
         count(s.id) filter (where s.rage_clicks > 0 or s.dead_clicks > 0 or s.errors > 0)::int frustrated
       from b left join s on date_trunc('${bucket}', s.started_at at time zone $5) = b.b group by b.b order by b.b`, [...base, f.tz]),
    q(`with ${S_CTE} select coalesce(device,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur from s group by 1 order by 2 desc`, base),
    q(`with ${S_CTE}, c as (select *, case
          when coalesce(utm_medium,'') ~* '(cpc|ppc|paid|ads)' then 'Mídia paga'
          when coalesce(utm_medium,'') ~* 'email' then 'E-mail'
          when coalesce(utm_source,'') <> '' and coalesce(utm_medium,'') ~* 'social' then 'Social'
          when coalesce(utm_source,'') <> '' then 'Campanha (UTM)'
          when coalesce(referrer,'') = '' then 'Direto'
          when referrer ~* '(google|bing|yahoo|duckduckgo|ecosia|yandex)\\.' then 'Busca orgânica'
          when referrer ~* '(facebook|instagram|t\\.co|twitter|x\\.com|linkedin|tiktok|youtube|pinterest|whatsapp|threads)' then 'Social'
          else 'Referência' end ch from s)
        select ch k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv from c group by 1 order by 2 desc`, base),
    q(`with ${S_CTE} select coalesce(nullif(substring(referrer from '^[a-z]+://([^/:]+)'),''), '(direto)') k, count(*)::int n
       from s group by 1 order by 2 desc limit 10`, base),
    q(`with ${S_CTE} select coalesce(landing_path,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur
       from s group by 1 order by 2 desc limit 10`, base),
    q(`with ${S_CTE} select e.txt k, count(*)::int n, count(distinct e.session_id)::int sessions, max(e.path) as path
       from hm_events e join s on s.id = e.session_id where e.site_id = $1 and e.type = 'error' group by 1 order by 3 desc limit 10`, base),
    q(`with ${S_CTE} select coalesce(browser,'?') || ' · ' || coalesce(os,'?') k, count(*)::int n from s group by 1 order by 2 desc limit 8`, base),
  ]);
  return json({ kpis, prev, bucket, series, devices, channels, refs, landings, errors, browsers });
}

async function pages(url) {
  const f = filters(url);
  const rows = await q(`with ${S_CTE},
    pv as (
      select pv.*, s.conv, ${LABEL(f.grouped)} as label,
        row_number() over w rn, count(*) over (partition by pv.session_id) cnt,
        lag(pv.path) over w prev_path, lead(pv.path) over w next_path
      from hm_pageviews pv join s on s.id = pv.session_id
      window w as (partition by pv.session_id order by pv.seq)
    ),
    ev as (
      select e.pageview_id,
        count(*) filter (where type = 'rage') rage, count(*) filter (where type = 'dead') dead, count(*) filter (where type = 'error') err,
        count(*) filter (where type = 'click' and hm_is_goal(e.meta, (select goal from hm_sites where id = $1))) goal
      from hm_events e join s on s.id = e.session_id
      where e.site_id = $1 and e.type in ('rage','dead','error','click') group by 1
    )
    select label, count(*)::int as views, count(distinct session_id)::int sessions,
      count(*) filter (where rn = 1)::int landings,
      count(*) filter (where rn = cnt and not pv.conv)::int exits,
      count(*) filter (where rn = 1 and cnt = 1 and not pv.conv)::int bounces,
      count(*) filter (where coalesce(ev.goal,0) > 0)::int goal_pv,
      avg(duration_ms)::float avg_time,
      avg(least(100, max_scroll_px * 100.0 / nullif(doc_h, 0)))::float as scroll,
      avg(least(1, active_ms * 1.0 / nullif(duration_ms, 0)))::float activity,
      avg(pv.clicks)::float clicks,
      count(*) filter (where coalesce(ev.rage,0) > 0)::int rage_pv,
      count(*) filter (where coalesce(ev.dead,0) > 0)::int dead_pv,
      count(*) filter (where coalesce(ev.err,0) > 0)::int err_pv,
      count(*) filter (where prev_path is not null and prev_path = next_path and duration_ms < 10000)::int uturns,
      avg(doc_h)::float doc_h
    from pv left join ev on ev.pageview_id = pv.id
    group by label order by views desc limit 500`, [f.site, f.from, f.to, f.device]);
  return json({ rows });
}

async function heatmap(url) {
  const f = filters(url);
  const page = url.searchParams.get('page') || '/';
  const device = f.device || 'desktop';
  const args = [f.site, f.from, f.to, device, page];
  const PVS = `${S_CTE}, pvs as (
      select pv.* from hm_pageviews pv join s on s.id = pv.session_id
      where pv.site_id = $1 and ${f.grouped ? 'hm_label($1, pv.path)' : 'pv.path'} = $5)`;
  const [summary, reach, clicks, frust, moves, zones, hovers, snaps] = await Promise.all([
    one(`with ${PVS} select count(*)::int pageviews, count(distinct session_id)::int sessions,
          percentile_disc(0.5) within group (order by vw) vw, avg(vh)::int vh, avg(doc_h)::int doc_h,
          avg(duration_ms)::float avg_time, avg(clicks)::float clicks
         from pvs`, args),
    q(`with ${PVS} select least(100, round(greatest(max_scroll_px, vh) * 100.0 / nullif(doc_h, 0)))::int r from pvs where doc_h > 0 limit 20000`, args),
    q(`with ${PVS} select e.sel, e.ox, e.oy, e.x, e.y, e.w from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' order by e.id desc limit 40000`, args),
    q(`with ${PVS} select e.type, e.sel, e.ox, e.oy, e.x, e.y, e.w, e.txt from hm_events e join pvs on pvs.id = e.pageview_id where e.type in ('rage','dead') order by e.id desc limit 10000`, args),
    q(`with ${PVS} select e.x, e.y, e.w, sum(e.val)::int v from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'move' group by 1,2,3 order by 4 desc limit 40000`, args),
    q(`with ${PVS} select e.sel, count(*)::int clicks, count(distinct e.pageview_id)::int pv, max(e.txt) txt,
          min(e.y) y
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' group by 1 order by 2 desc limit 2000`, args),
    q(`with ${PVS} select e.sel, sum(e.val)::bigint ms, count(distinct e.pageview_id)::int pv, max(e.txt) txt
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'hover' group by 1 order by 2 desc limit 2000`, args),
    q(`with ${PVS} select r.pageview_id pv, pvs.vw, pvs.vh, pvs.doc_h, pvs.url, r.ts
         from hm_replay r join pvs on pvs.id = r.pageview_id where r.has_snapshot order by r.ts desc limit 8`, args),
  ]);
  return json({ device, page, summary, reach: reach.map((r) => r.r), clicks, frust, moves, zones, hovers, snaps });
}

async function snapshot(url) {
  const pv = url.searchParams.get('pv');
  if (!UUID.test(pv || '')) return err('pv inválido');
  const rows = await q(`select blob_key as key, enc, seq, ts from hm_replay where pageview_id = $1 order by seq, ts limit 12`, [pv]);
  return json({ chunks: rows });
}

async function sessions(url) {
  const f = filters(url);
  const p = url.searchParams;
  const args = [f.site, f.from, f.to, f.device];
  const where = [];
  const add = (cond, v) => { args.push(v); where.push(cond.replaceAll('$?', '$' + args.length)); };
  if (p.get('replay') === '1') where.push('s.has_replay');
  if (p.get('frustration') === '1') where.push('(s.rage_clicks > 0 or s.dead_clicks > 0)');
  if (p.get('rage') === '1') where.push('s.rage_clicks > 0');
  if (p.get('errors') === '1') where.push('s.errors > 0');
  if (p.get('bounce') === '1') where.push('(s.pageviews <= 1 and not s.conv)');
  if (p.get('converted') === '1') where.push('s.conv');
  if (p.get('notconverted') === '1') where.push('not s.conv');
  if (p.get('new') === '1') where.push('s.is_new');
  if (+p.get('min_dur') > 0) add('s.visible_ms >= $?', +p.get('min_dur') * 1000);
  if (p.get('page')) add(`exists (select 1 from hm_pageviews x where x.session_id = s.id and x.path ilike $?)`, '%' + p.get('page') + '%');
  if (p.get('landing')) add('s.landing_path ilike $?', '%' + p.get('landing') + '%');
  if (p.get('source')) add(`(s.utm_source ilike $? or s.referrer ilike $?)`, '%' + p.get('source') + '%');
  if (p.get('visitor')) add('s.visitor_id = $?', p.get('visitor'));
  if (p.get('ids')) add('s.id = any($?::uuid[])', p.get('ids').split(',').filter((x) => UUID.test(x)));
  const lim = Math.min(200, Math.max(1, Math.trunc(+p.get('limit')) || 50)), off = Math.min(1e6, Math.max(0, Math.trunc(+p.get('offset')) || 0));
  const W = where.length ? ' and ' + where.join(' and ') : '';
  const [rows, total] = await Promise.all([
    q(`with ${S_CTE} select s.id, s.visitor_id, s.started_at, s.visible_ms duration_ms, s.pageviews, s.device, s.browser, s.os,
          s.referrer, s.utm_source, s.utm_campaign, s.landing_path, s.exit_path, s.clicks, s.rage_clicks, s.dead_clicks,
          s.errors, s.is_new, s.has_replay, s.screen_w, s.screen_h, s.lang, s.conv,
          (s.prev_session_id is not null or exists (select 1 from hm_sessions n where n.prev_session_id = s.id)) as linked,
          (select array_agg(path order by seq) from (select path, seq from hm_pageviews x where x.session_id = s.id order by seq limit 10) t) paths
        from s where true ${W} order by s.started_at desc limit ${lim} offset ${off}`, args),
    one(`with ${S_CTE} select count(*)::int n from s where true ${W}`, args),
  ]);
  return json({ rows, total: total.n });
}

// Jornada entre domínios: sessões ligadas pelo parâmetro _rs (prev_session_id), da primeira à última,
// até 12 h de distância entre uma e outra. Sem ligação, a cadeia é só a própria sessão.
const CHAIN_SQL = `with recursive up as (
    select id, prev_session_id, started_at, 0 as d from hm_sessions where id = $1
    union all
    select p.id, p.prev_session_id, p.started_at, up.d + 1 from hm_sessions p join up on p.id = up.prev_session_id
     where up.d < 6 and p.started_at > up.started_at - interval '12 hours'
  ), root as (select id from up order by d desc limit 1),
  down as (
    select ss.id, ss.started_at, 0 as d from hm_sessions ss join root on ss.id = root.id
    union all
    select n.id, n.started_at, down.d + 1 from hm_sessions n join down on n.prev_session_id = down.id
     where down.d < 10 and n.started_at < down.started_at + interval '12 hours'
  )
  select ss.id, ss.site_id, st.name as site_name, st.domains, ss.started_at, ss.landing_path, ss.exit_path,
         ss.has_replay, ss.pageviews, ss.prev_session_id
    from hm_sessions ss join hm_sites st on st.id = ss.site_id
   where ss.id in (select id from down) or ss.id = $1
   order by ss.started_at limit 12`;

async function sessionData(id) {
  const s = await one(`select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv,
           st.goal, st.goal_label, st.name as site_name from hm_sessions ss join hm_sites st on st.id = ss.site_id where ss.id = $1`, [id]);
  if (!s) return null;
  const chain = await q(CHAIN_SQL, [id]);
  const ids = chain.length ? chain.map((c) => c.id) : [id];
  const [pvs, events, chunks] = await Promise.all([
    q(`select id, session_id as sid, seq, url, path, title, ts, vw, vh, doc_h, max_scroll_px, duration_ms, active_ms, clicks
         from hm_pageviews where session_id = any($1::uuid[]) order by ts, seq`, [ids]),
    q(`select type, ts, session_id as sid, pageview_id pv, path, sel, txt, x, y, meta from hm_events
        where session_id = any($1::uuid[]) and type in ('click','rage','dead','error') order by ts limit 3000`, [ids]),
    q(`select blob_key as key, enc, seq, ts, session_id as sid, pageview_id as pv, has_snapshot as snap, size
         from hm_replay where session_id = any($1::uuid[]) order by ts, seq, id`, [ids]),
  ]);
  // duração = tempo com a aba visível (soma das páginas); o intervalo bruto início→último sinal fica em wall_ms
  s.wall_ms = s.duration_ms; s.duration_ms = s.visible_ms;
  return { session: s, chain: chain.length > 1 ? chain : [], pageviews: pvs, events, chunks };
}

async function session(url) {
  const id = url.searchParams.get('id');
  if (!UUID.test(id || '')) return err('id inválido');
  const d = await sessionData(id);
  return d ? json(d) : err('sessão não encontrada', 404);
}

// ---------------------------------------------------------------- replay compartilhado (link sem login, com prazo)
// O token leva o id da sessão, a lista das sessões da jornada NO MOMENTO em que o link foi criado (c) e a
// validade, assinado com o HM_SECRET num domínio separado do login ("share:"), então não serve como token do
// painel. Quem abre vê só essas sessões: o que for ligado depois (por qualquer um que envie dados) não entra.
// Sem visitante, origem nem UTM. Para cortar um link antes do prazo: excluir a sessão ou trocar o HM_SECRET.
const shareSig = (p) => createHmac('sha256', secret()).update('share:' + p).digest('base64url');
function shareToken(id, days, ids) {
  const p = Buffer.from(JSON.stringify({ s: id, c: ids, exp: Date.now() + days * 864e5 })).toString('base64url');
  return p + '.' + shareSig(p);
}
function readShare(t) {
  const [p, sig] = String(t || '').split('.');
  if (!p || !sig || !secret()) return null;
  const a = Buffer.from(shareSig(p)), b = Buffer.from(sig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const d = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (!UUID.test(d.s || '') || !(d.exp > Date.now())) return null;
    // links antigos (sem c) mostram só a própria sessão
    d.c = Array.isArray(d.c) && d.c.length <= 12 && d.c.every((x) => UUID.test(x)) && d.c.includes(d.s) ? d.c : [d.s];
    return d;
  } catch { return null; }
}
async function shareCreate(url, who) {
  if (who.role !== 'admin') return err('Só admins compartilham gravações', 403);
  const id = url.searchParams.get('id');
  if (!UUID.test(id || '')) return err('id inválido');
  if (!secret()) return err('HM_SECRET não configurado no servidor', 503);
  const days = [1, 7, 30].includes(+url.searchParams.get('days')) ? +url.searchParams.get('days') : 7;
  const d0 = await sessionData(id);
  if (!d0) return err('sessão não encontrada', 404);
  const ids = d0.chain.length ? d0.chain.map((c) => c.id) : [id];
  return json({ token: shareToken(id, days, ids), exp: new Date(Date.now() + days * 864e5).toISOString() });
}
async function shared(url, part) {
  await loadAuth();
  const sh = readShare(url.searchParams.get('t'));
  if (!sh) { await new Promise((r) => setTimeout(r, 300)); return err('Link inválido ou vencido', 410); }
  const d = await sessionData(sh.s);
  if (!d) return err('Esta gravação não existe mais', 410);
  const allow = new Set(sh.c); // só as sessões que existiam na jornada quando o link foi criado
  d.chain = d.chain.filter((c) => allow.has(c.id));
  if (d.chain.length < 2) d.chain = [];
  d.pageviews = d.pageviews.filter((x) => allow.has(x.sid));
  d.events = d.events.filter((x) => allow.has(x.sid));
  d.chunks = d.chunks.filter((x) => allow.has(x.sid));
  if (part === 'chunk') {
    const key = url.searchParams.get('key') || '';
    if (!d.chunks.some((c) => c.key === key)) return err('não encontrado', 404);
    return chunk(url);
  }
  const s = d.session;
  return json({
    exp: new Date(sh.exp).toISOString(),
    session: { id: s.id, site_name: s.site_name, started_at: s.started_at, duration_ms: s.duration_ms, pageviews: s.pageviews, device: s.device,
      browser: s.browser, os: s.os, screen_w: s.screen_w, screen_h: s.screen_h, landing_path: s.landing_path, exit_path: s.exit_path, conv: s.conv, goal_label: s.goal_label },
    chain: d.chain.map((c) => ({ id: c.id, site_name: c.site_name, started_at: c.started_at, landing_path: c.landing_path })),
    pageviews: d.pageviews, events: d.events.map(({ type, ts, sid, txt }) => ({ type, ts, sid, txt })),
    chunks: d.chunks.map(({ key, enc, ts, sid }) => ({ key, enc, ts, sid })),
  });
}

async function chunk(url) {
  const key = url.searchParams.get('key') || '';
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[\w-]+$/i.test(key)) return err('key inválida');
  const bytes = await replay().get(key);
  if (!bytes) return err('não encontrado', 404);
  return new Response(bytes, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, max-age=86400' } });
}

// ---------------------------------------------------------------- backup (exporta as tabelas de um site, em páginas)
const EXPORT_PARTS = {
  sessions:  { t: 'hm_sessions',  uuid: true },
  pageviews: { t: 'hm_pageviews', uuid: true },
  events:    { t: 'hm_events',    uuid: false },
  replays:   { t: 'hm_replay',    uuid: false },
};
async function exportRoute(url) {
  const site = url.searchParams.get('site');
  if (!UUID.test(site || '')) return err('site inválido');
  const part = url.searchParams.get('part');
  if (part === 'site') {
    const [s, groups] = await Promise.all([
      one(`select id, name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label, created_at from hm_sites where id = $1`, [site]),
      q(`select name, match_type, pattern, position from hm_page_groups where site_id = $1 order by position, id`, [site]),
    ]);
    if (!s) return err('site não encontrado', 404);
    const counts = await one(`select (select count(*) from hm_sessions where site_id = $1)::int sessions, (select count(*) from hm_pageviews where site_id = $1)::int pageviews,
      (select count(*) from hm_events where site_id = $1)::int events, (select count(*) from hm_replay where site_id = $1)::int replays,
      (select coalesce(sum(size), 0) from hm_replay where site_id = $1)::bigint replay_bytes`, [site]);
    return json({ site: s, groups, counts });
  }
  const P = Object.hasOwn(EXPORT_PARTS, part) ? EXPORT_PARTS[part] : null;
  if (!P) return err('part inválido (site, sessions, pageviews, events, replays)');
  const limit = Math.max(1, Math.min(10000, +url.searchParams.get('limit') || 5000));
  const after = url.searchParams.get('after');
  let cursor;
  if (P.uuid) cursor = UUID.test(after || '') ? after : '00000000-0000-0000-0000-000000000000';
  else cursor = /^\d{1,19}$/.test(after || '') ? after : '0';
  const rows = await q(`select * from ${P.t} where site_id = $1 and id > $2::${P.uuid ? 'uuid' : 'bigint'} order by id limit $3`, [site, cursor, limit]);
  const next = rows.length === limit ? String(rows[rows.length - 1].id) : null;
  return json({ rows, next });
}

const LABELED = (g) => `${S_CTE}, seqs as (
    select session_id, bool_or(conv) conv, array_agg(label order by seq) labels from (
      select pv.session_id, s.conv, pv.seq, l.label, lag(l.label) over (partition by pv.session_id order by pv.seq) prev
      from hm_pageviews pv join s on s.id = pv.session_id
      cross join lateral (select ${LABEL(g)} as label) l
    ) t where prev is distinct from label group by session_id)`;

async function journey(url) {
  const f = filters(url);
  const depth = Math.min(8, Math.max(2, Math.trunc(+url.searchParams.get('depth')) || 5));
  const start = url.searchParams.get('start') || null;
  const rows = await q(`with ${LABELED(f.grouped)},
    trimmed as (
      select conv, case when $5::text is null then labels else labels[array_position(labels, $5::text):] end labels
      from seqs where $5::text is null or array_position(labels, $5::text) is not null)
    select labels[1:${depth}] as path, (cardinality(labels) > ${depth}) more, conv, count(*)::int n
    from trimmed group by 1, 2, 3 order by 4 desc limit 5000`, [f.site, f.from, f.to, f.device, start]);
  return json({ depth, rows });
}

async function funnel(url) {
  const f = filters(url);
  let steps = [];
  try { steps = JSON.parse(url.searchParams.get('steps') || '[]').map(String).slice(0, 12); } catch {}
  if (steps.length < 2) return err('informe pelo menos 2 etapas');
  if (steps.slice(0, -1).includes('__goal__')) return err('a conversão precisa ser a última etapa');
  const goalLast = steps[steps.length - 1] === '__goal__';
  const pageSteps = goalLast ? steps.slice(0, -1) : steps;
  const [lv, tot] = await Promise.all([
    q(`with ${LABELED(f.grouped)} select hm_funnel_level(labels, $5::text[]) lvl, conv, count(*)::int n from seqs group by 1, 2`,
      [f.site, f.from, f.to, f.device, pageSteps]),
    one(`with ${S_CTE} select count(*)::int n from s`, [f.site, f.from, f.to, f.device]),
  ]);
  const counts = pageSteps.map((_, i) => lv.filter((r) => r.lvl >= i + 1).reduce((a, r) => a + r.n, 0));
  if (goalLast) counts.push(lv.filter((r) => r.lvl >= pageSteps.length && r.conv).reduce((a, r) => a + r.n, 0));
  return json({ steps, counts, total: tot.n });
}

async function labels(url) {
  const f = filters(url);
  const rows = await q(`with ${S_CTE} select ${LABEL(f.grouped)} as label, count(*)::int n
    from hm_pageviews pv join s on s.id = pv.session_id group by 1 order by 2 desc limit 400`, [f.site, f.from, f.to, f.device]);
  return json({ rows });
}

// ---------------------------------------------------------------- configurações
const SITE_COLS = `id, name, domains, site_key, replay_sample, mask_text, replay_days, data_days, goal, goal_label, link_group, created_at`;
function siteInput(b) {
  const domains = (Array.isArray(b.domains) ? b.domains : String(b.domains || '').split(/[\s,]+/))
    .map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, ''))
    .filter(Boolean).slice(0, 20);
  return [
    String(b.name || 'Novo site').slice(0, 80), domains,
    Math.min(1, Math.max(0, Number(b.replay_sample ?? 1))), !!b.mask_text,
    Math.min(365, Math.max(1, parseInt(b.replay_days ?? 30))), Math.min(730, Math.max(7, parseInt(b.data_days ?? 180))),
    String(b.goal ?? '').slice(0, 300), String(b.goal_label || 'Clicou no link de conversão').slice(0, 60),
    String(b.link_group ?? '').trim().replace(/\s+/g, ' ').slice(0, 40),
  ];
}
async function sitesRoute(req, url, id) {
  if (req.method === 'GET') return json({ rows: await q(`select ${SITE_COLS},
      (select max(started_at) from hm_sessions x where x.site_id = hm_sites.id) last_seen
      from hm_sites order by created_at`) });
  if (req.method === 'POST') {
    const b = await req.json();
    const row = await one(`insert into hm_sites (name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label, link_group)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning ${SITE_COLS}`, siteInput(b));
    await syncSitesConfig();
    return json(row);
  }
  if (!UUID.test(id || '')) return err('id inválido');
  if (req.method === 'PUT') {
    const b = await req.json();
    const row = await one(`update hm_sites set name=$2, domains=$3, replay_sample=$4, mask_text=$5, replay_days=$6, data_days=$7, goal=$8, goal_label=$9, link_group=$10
      where id=$1 returning ${SITE_COLS}`, [id, ...siteInput(b)]);
    await syncSitesConfig();
    return json(row);
  }
  if (req.method === 'DELETE') {
    const keys = await q(`select blob_key from hm_replay where site_id = $1`, [id]);
    await delKeys(keys.map((k) => k.blob_key));
    await q(`delete from hm_sites where id = $1`, [id]);
    await syncSitesConfig();
    return json({ ok: true });
  }
  return err('método', 405);
}
async function groupsRoute(req, url, id) {
  if (req.method === 'GET') {
    const site = url.searchParams.get('site');
    if (!UUID.test(site || '')) return err('site inválido');
    return json({ rows: await q(`select * from hm_page_groups where site_id = $1 order by position, id`, [site]) });
  }
  if (req.method === 'POST') {
    const b = await req.json();
    if (!UUID.test(b.site_id || '') || !b.name || !b.pattern) return err('campos obrigatórios');
    const mt = ['exact', 'prefix', 'contains', 'regex'].includes(b.match_type) ? b.match_type : 'prefix';
    return json(await one(`insert into hm_page_groups (site_id, name, match_type, pattern, position)
      values ($1,$2,$3,$4, coalesce((select max(position)+1 from hm_page_groups where site_id=$1),0)) returning *`,
      [b.site_id, String(b.name).slice(0, 80), mt, String(b.pattern).slice(0, 300)]));
  }
  if (req.method === 'DELETE' && /^\d+$/.test(id || '')) {
    await q(`delete from hm_page_groups where id = $1`, [id]);
    return json({ ok: true });
  }
  return err('método', 405);
}

async function deleteSession(id) {
  if (!UUID.test(id || '')) return err('id inválido');
  const keys = await q(`select blob_key from hm_replay where session_id = $1`, [id]);
  await delKeys(keys.map((k) => k.blob_key));
  await q(`delete from hm_sessions where id = $1`, [id]);
  return json({ ok: true });
}

// ---------------------------------------------------------------- retenção
// Roda no máximo uma vez a cada ~20 h. Se a rodada não der conta de tudo (tempo esgotado), volta em ~1 h.
const CLEANUP_EVERY = 20 * 3600e3, CLEANUP_RETRY = 3600e3;
let cleanupCheckedAt = 0;
function maybeCleanup() {
  if (Date.now() - cleanupCheckedAt < CLEANUP_RETRY) return;
  cleanupCheckedAt = Date.now();
  const mark = (t) => q(`insert into hm_meta (k, v) values ('last_cleanup', $1) on conflict (k) do update set v = excluded.v`, [new Date(t).toISOString()]);
  const job = (async () => {
    const r = await one(`select v from hm_meta where k = 'last_cleanup'`);
    if (r && Date.now() - new Date(r.v).getTime() < CLEANUP_EVERY) return;
    await mark(Date.now());
    const res = await cleanup();
    if (!res.done) await mark(Date.now() - CLEANUP_EVERY + CLEANUP_RETRY);
  })().catch((e) => console.error('cleanup', e));
  globalThis.EdgeRuntime?.waitUntil?.(job);
}
// Apaga os arquivos e só depois as linhas: se o Storage recusar, o erro sobe e as linhas ficam para a próxima rodada
// (antes o erro era engolido e o arquivo ficava órfão, ocupando cota sem aparecer em hm_replay).
const delKeys = async (keys) => {
  if (!keys.length) return;
  const st = replay();
  if (st.deleteMany) return st.deleteMany(keys);
  for (const k of keys) await st.delete(k);
};
// Repete em lotes até zerar o que venceu (antes parava em 5 mil por dia e o volume acumulava).
export async function cleanup({ batch = 1000, budgetMs = 25000 } = {}) {
  const t0 = Date.now(), timeLeft = () => Date.now() - t0 < budgetMs;
  const drain = async (sql) => {
    let n = 0;
    while (timeLeft()) {
      const rows = await q(sql, [batch]);
      if (!rows.length) return { n, done: true };
      await delKeys(rows.map((r) => r.blob_key));
      await q(`delete from hm_replay where id = any($1::bigint[])`, [rows.map((r) => r.id)]);
      n += rows.length;
      if (rows.length < batch) return { n, done: true };
    }
    return { n, done: false };
  };
  // 1) gravações mais velhas que replay_days
  const rep = await drain(`select r.id, r.blob_key from hm_replay r join hm_sites s on s.id = r.site_id
                           where r.ts < now() - make_interval(days => s.replay_days) order by r.id limit $1`);
  await q(`update hm_sessions ss set has_replay = false where has_replay and not exists (select 1 from hm_replay r where r.session_id = ss.id)`);
  // 2) gravações de sessões mais velhas que data_days (o cascade apagaria as linhas e deixaria os arquivos órfãos)
  const dead = rep.done ? await drain(`select r.id, r.blob_key from hm_replay r join hm_sessions ss on ss.id = r.session_id join hm_sites s on s.id = ss.site_id
                           where ss.started_at < now() - make_interval(days => s.data_days) order by r.id limit $1`) : { n: 0, done: false };
  // 3) sessões vencidas, só as que já não têm gravação
  if (dead.done) await q(`delete from hm_sessions ss using hm_sites s where ss.site_id = s.id and ss.started_at < now() - make_interval(days => s.data_days)
                          and not exists (select 1 from hm_replay r where r.session_id = ss.id)`);
  return { replays: rep.n + dead.n, done: rep.done && dead.done };
}

// ---------------------------------------------------------------- checklist pós-lançamento (SEO)
// GET roda as verificações (busca o site de fora, como o Google faria); PUT guarda o que é marcado à mão.
async function seoRoute(req, url) {
  const id = url.searchParams.get('site');
  if (!UUID.test(id || '')) return err('site inválido');
  const s = await one(`select id, name, domains from hm_sites where id = $1`, [id]);
  if (!s) return err('site não encontrado', 404);
  const k = 'seo:' + id;
  const cur = await one(`select v from hm_meta where k = $1`, [k]);
  let manual = {}; try { manual = cur ? JSON.parse(cur.v) : {}; } catch {}
  if (req.method === 'PUT') {
    const b = await req.json().catch(() => ({}));
    if ('gbp' in b) manual.gbp = !!b.gbp;
    if ('gsc' in b) manual.gsc = !!b.gsc;
    if ('keyword' in b) manual.keyword = String(b.keyword || '').slice(0, 80);
    if (b.speed && typeof b.speed === 'object') {
      const n = (v) => (v == null || isNaN(+v) ? null : Math.max(0, Math.min(100, Math.round(+v))));
      manual.speed = { mobile: n(b.speed.mobile), desktop: n(b.speed.desktop), at: new Date().toISOString() };
    }
    await q(`insert into hm_meta (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v`, [k, JSON.stringify(manual)]);
    return json({ ok: true, manual });
  }
  if (req.method === 'POST' && url.searchParams.get('speed') === '1') {
    // PageSpeed pelo servidor: só com chave (a cota sem chave é compartilhada por todo mundo e vive esgotada)
    const key = env('PAGESPEED_KEY');
    if (!key) return err('sem chave do PageSpeed no servidor', 503);
    const domain = (s.domains || [])[0];
    if (!domain) return err('site sem domínio');
    const run = async (strategy) => {
      const r = await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent('https://' + domain + '/')}&strategy=${strategy}&category=performance&key=${encodeURIComponent(key)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new HttpError(502, 'PageSpeed: ' + (j.error?.message || 'erro ' + r.status));
      return Math.round((j.lighthouseResult?.categories?.performance?.score ?? 0) * 100);
    };
    const [mobile, desktop] = await Promise.all([run('mobile'), run('desktop')]);
    manual.speed = { mobile, desktop, at: new Date().toISOString() };
    await q(`insert into hm_meta (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v`, [k, JSON.stringify(manual)]);
    return json({ ok: true, speed: manual.speed });
  }
  if (req.method !== 'GET') return err('método', 405);
  return json({ ...(await seoCheck({ site: s, q, manual })), manual });
}

// ---------------------------------------------------------------- API de leitura (dashboards internos)
// Só números agregados (nada de replay, clique ou dado de pessoa). Chave em RASTRO_READ_KEY (aceita várias,
// separadas por vírgula, para trocar sem derrubar ninguém). Enviar no header x-rastro-key, de um servidor.
function readKeyOk(req) {
  const keys = String(env('RASTRO_READ_KEY') || '').split(',').map((k) => k.trim()).filter((k) => k.length >= 24);
  if (!keys.length) throw new HttpError(503, 'API de leitura desativada (defina RASTRO_READ_KEY)');
  const got = Buffer.from(sha256(req.headers.get('x-rastro-key') || ''));
  return keys.some((k) => { const want = Buffer.from(sha256(k)); return timingSafeEqual(got, want); });
}
async function findSite(ref) {
  if (!ref) throw new HttpError(400, 'informe ?site= (id ou nome do site)');
  const row = UUID.test(ref) ? await one(`select id, name, domains from hm_sites where id = $1`, [ref])
    : await one(`select id, name, domains from hm_sites where lower(name) = lower($1)`, [ref]);
  if (!row) throw new HttpError(404, 'site não encontrado');
  return row;
}
const KPI_OUT = (k) => k && ({
  sessions: k.sessions, visitors: k.visitors, pageviews: k.pageviews,
  conversion: k.conversion, conversions: k.conversions, avg_duration_ms: k.avg_duration == null ? null : Math.round(k.avg_duration),
  bounce: k.bounce, scroll_pct: k.scroll, activity: k.activity, rage_sessions: k.rage, error_sessions: k.errors,
  new_visitors: k.new_visitors, pages_per_session: k.pps,
});
async function statsRoute(req, url, id) {
  if (req.method !== 'GET') return err('use GET', 405);
  if (!readKeyOk(req)) { await new Promise((r) => setTimeout(r, 400)); return err('chave inválida', 401); }
  if (id === 'sites') return json({ sites: await q(`select id, name, domains from hm_sites order by name`) });
  if (id === 'overview') {
    const st = await findSite(url.searchParams.get('site'));
    url.searchParams.set('site', st.id);
    const f = filters(url);
    const prevFrom = new Date(new Date(f.from) - f.span).toISOString();
    const [cur, prev] = await Promise.all([one(KPI_SQL, [f.site, f.from, f.to, f.device]), one(KPI_SQL, [f.site, prevFrom, f.from, f.device])]);
    const site = await one(`select goal, goal_label from hm_sites where id = $1`, [st.id]);
    return json({
      site: { id: st.id, name: st.name, domains: st.domains, goal: site?.goal || null, goal_label: site?.goal_label || null },
      period: { from: f.from, to: f.to, device: f.device || 'all' },
      previous_period: { from: prevFrom, to: f.from },
      kpis: KPI_OUT(cur), previous: KPI_OUT(prev),
      generated_at: new Date().toISOString(),
    });
  }
  return err('rota não encontrada: use /stats/sites ou /stats/overview', 404);
}

// ---------------------------------------------------------------- roteador
export async function handle(req) {
  const res = await route(req);
  // CORS em todas as respostas (o painel pode estar em outro domínio)
  for (const [k, v] of Object.entries(CORS)) if (!res.headers.has(k)) res.headers.set(k, v);
  return res;
}

async function route(req) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/(\.netlify\/functions\/api|api|functions\/v1\/rastro|rastro)/, '').replace(/\/+$/, '') || '/';
  const [, head, id] = path.split('/');
  try {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (head === 'collect' && req.method === 'POST') return await collect(req);
    if (head === 'config') return await config(url);
    if (head === 'stats') return await statsRoute(req, url, id);
    if (head === 'health') { await loadAuth(); const a0 = auth0Config(env); return json({ ok: true, auth: !!secret(), google: !!a0, email: !!a0?.email }); }
    if (head === 'login' && req.method === 'POST') return await login(req);
    if (head === 'auth' && req.method === 'GET') return await authRoute(req, url, id);
    if (head === 'shared' && req.method === 'GET') return await shared(url, id);
    await loadAuth();
    const who = await authed(req);
    if (!who) return err('não autenticado', 401);
    // membros só leem: nada de criar/editar/apagar, nem limpeza
    if (who.role !== 'admin' && (req.method !== 'GET' || head === 'cleanup')) return err('Só admins podem fazer alterações', 403);
    switch (head) {
      case 'me': return json({ email: who.email, role: who.role, pending: who.role === 'admin' ? await pendingCount().catch(() => 0) : 0 });
      case 'users': return await usersRoute(req, url, who);
      case 'sites': return await sitesRoute(req, url, id);
      case 'groups': return await groupsRoute(req, url, id);
      case 'overview': return await overview(url);
      case 'pages': return await pages(url);
      case 'heatmap': return await heatmap(url);
      case 'snapshot': return await snapshot(url);
      case 'sessions': return await sessions(url);
      case 'session': return req.method === 'DELETE' ? await deleteSession(id) : await session(url);
      case 'chunk': return await chunk(url);
      case 'share': return await shareCreate(url, who);
      case 'export': return await exportRoute(url);
      case 'journey': return await journey(url);
      case 'funnel': return await funnel(url);
      case 'labels': return await labels(url);
      case 'seo': return await seoRoute(req, url);
      case 'cleanup': return json(await cleanup());
      case 'flush': return json(DIRECT() ? { processed: 0, failed: 0, remaining: 0, at: new Date().toISOString() } : await flush(Math.min(20000, +url.searchParams.get('budget') || 7000)));
      case 'status': {
        if (DIRECT()) return json({ pending: 0, oldest: null, last: { at: new Date().toISOString() }, backend: 'direto' });
        const [pending, last] = await Promise.all([inbox().list(), getJSON(meta(), 'last_flush', null)]);
        return json({ pending: pending.length, oldest: pending[0] ? new Date(+pending[0].split('-')[0]).toISOString() : null, last, backend });
      }
    }
    return err('rota não encontrada', 404);
  } catch (e) {
    if (e instanceof HttpError) return err(e.message, e.status);
    console.error(e);
    const pub = head === 'collect' || head === 'config';
    // rotas abertas não mostram o detalhe do erro (fica no log); no painel logado o detalhe ajuda a diagnosticar
    const open = pub || ['shared', 'login', 'auth', 'stats', 'health'].includes(head);
    return err(open ? 'erro interno' : 'erro interno: ' + (e.message || e), 500, pub ? CORS : {});
  }
}
