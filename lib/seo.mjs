// Checklist pós-lançamento: as 10 coisas para fazer depois que o site vai ao ar (SEO e Google).
// O que dá para conferir de fora é automático; o resto é marcado à mão e fica em hm_meta('seo:<site>').
const UA = 'Mozilla/5.0 (compatible; RastroCheck/1.0)';
const PLATFORM = /\.(vercel\.app|netlify\.app|github\.io|pages\.dev|wixsite\.com|webflow\.io|framer\.(website|app)|lovable\.app|squarespace\.com|wordpress\.com|blogspot\.com|nuvemshop\.com\.br|lojavirtualnuvem\.com\.br|myshopify\.com|carrd\.co|snappages\.site|onrender\.com|herokuapp\.com|replit\.app|web\.app|firebaseapp\.com)$/i;

export const ITEMS = [
  ['gbp', 'Perfil da empresa no Google', 'manual'],
  ['gsc', 'Site no Google Search Console', 'manual'],
  ['robots', 'Arquivo robots.txt', 'auto'],
  ['speed', 'Velocidade (PageSpeed)', 'auto'],
  ['meta', 'Título e descrição em cada página', 'auto'],
  ['analytics', 'Google Analytics instalado', 'auto'],
  ['sitemap', 'Arquivo sitemap.xml', 'auto'],
  ['keyword', 'Palavra-chave principal', 'manual'],
  ['domain', 'Domínio próprio (com HTTPS)', 'auto'],
  ['mobile', 'Site testado no celular', 'auto'],
];

const cp = (n, m) => { try { return String.fromCodePoint(n); } catch { return m; } }; // &#99999999; não derruba o checklist
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const decode = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? cp(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1), m) : ENT[e.toLowerCase()] ?? m).replace(/\s+/g, ' ').trim();
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')); return m ? decode(m[2] ?? m[3] ?? m[4]) : null; };
const metaTags = (html) => html.match(/<meta\b[^>]*>/gi) || [];
const metaBy = (html, key, val) => metaTags(html).find((t) => (attr(t, key) || '').toLowerCase() === val);

export function parseHtml(html) {
  html = String(html || '');
  const head = html.slice(0, 300000);
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1 = head.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  const desc = metaBy(head, 'name', 'description');
  const robots = metaBy(head, 'name', 'robots');
  const canon = (head.match(/<link\b[^>]*>/gi) || []).find((l) => (attr(l, 'rel') || '').toLowerCase() === 'canonical');
  const ga = head.match(/\bG-[A-Z0-9]{6,12}\b/) || head.match(/\bGTM-[A-Z0-9]{4,10}\b/) || head.match(/\bUA-\d{4,10}-\d+\b/);
  return {
    title: t ? decode(t[1]) : null,
    description: desc ? attr(desc, 'content') : null,
    h1: h1 ? decode(h1[1].replace(/<[^>]+>/g, ' ')) : null,
    viewport: !!metaBy(head, 'name', 'viewport'),
    noindex: robots ? /noindex/i.test(attr(robots, 'content') || '') : false,
    canonical: canon ? attr(canon, 'href') : null,
    gsc: !!metaBy(head, 'name', 'google-site-verification'),
    analytics: ga ? ga[0] : (/googletagmanager\.com\/gtag\/js|google-analytics\.com\/analytics\.js/i.test(head) ? 'gtag' : null),
  };
}

// robots.txt: tem a linha Sitemap? bloqueia tudo para "User-agent: *"?
export function parseRobots(txt) {
  const lines = String(txt || '').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  const sitemaps = lines.filter((l) => /^sitemap\s*:/i.test(l)).map((l) => l.replace(/^sitemap\s*:\s*/i, ''));
  let star = false, blocksAll = false, inGroup = false;
  for (const l of lines) {
    const [k, ...rest] = l.split(':'); const v = rest.join(':').trim(); const key = k.trim().toLowerCase();
    if (key === 'user-agent') { if (!inGroup) star = false; star = star || v === '*'; inGroup = true; continue; }
    inGroup = false;
    if (star && key === 'disallow' && v === '/') blocksAll = true;
  }
  return { sitemaps, blocksAll };
}

export function parseSitemap(xml) {
  xml = String(xml || '');
  return { isIndex: /<sitemapindex\b/i.test(xml), urls: (xml.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi) || []).map((m) => decode(m.replace(/<\/?loc>/gi, ''))) };
}

// Só busca páginas do próprio domínio do site (ou subdomínios), sem porta estranha, seguindo no máximo 4 redirecionamentos,
// cada um conferido de novo. Endereços gravados pelo tracker e linhas do robots.txt vêm de fora e não podem apontar o
// servidor para a rede interna.
export function sameSite(u, root) {
  try {
    const x = new URL(u); const h = x.hostname.toLowerCase();
    return (x.protocol === 'https:' || x.protocol === 'http:') && !x.port && !x.username && !x.password && (h === root || h.endsWith('.' + root));
  } catch { return false; }
}
async function readText(r, max = 2_000_000) {
  if (!r.body?.getReader) return String(await r.text()).slice(0, max);
  const rd = r.body.getReader(); const dec = new TextDecoder(); let s = '';
  while (s.length < max) { const { done, value } = await rd.read(); if (done) break; s += dec.decode(value, { stream: true }); }
  rd.cancel().catch(() => {});
  return s.slice(0, max);
}
async function get(url, fetchImpl, root, ms = 8000) {
  const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), ms);
  let u = url;
  try {
    for (let hop = 0; ; hop++) {
      if (!sameSite(u, root)) return { ok: false, status: 0, url: u, text: '', error: 'endereço fora do domínio do site' };
      const r = await fetchImpl(u, { redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': UA, accept: 'text/html,application/xml,text/plain,*/*' } });
      const loc = r.status >= 300 && r.status < 400 ? r.headers.get('location') : null;
      if (loc) {
        r.body?.cancel?.().catch(() => {});
        if (hop >= 4) return { ok: false, status: r.status, url: u, text: '', error: 'redirecionamentos demais' };
        u = new URL(loc, u).href; continue;
      }
      const text = await readText(r);
      return { ok: r.ok, status: r.status, url: u, text, type: r.headers.get('content-type') || '' };
    }
  } catch (e) {
    return { ok: false, status: 0, url: u, text: '', error: e.name === 'AbortError' ? 'tempo esgotado' : String(e.message || e) };
  } finally { clearTimeout(tm); }
}
const pool = async (list, n, fn) => { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } })); return out; };
const st = (ok, warn) => (ok ? 'good' : warn ? 'warn' : 'bad');

// q: função de consulta ao banco; fetchImpl: fetch (trocável no teste)
export async function seoCheck({ site, q, fetchImpl = fetch, manual = {} }) {
  const domain = (site.domains || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean)[0];
  const res = {};
  if (!domain) return { domain: null, error: 'Cadastre o domínio do site em "Sites e instalação" para rodar o checklist.', items: [] };
  const base = 'https://' + domain;
  const root = domain.replace(/^www\./, '');
  const fetchSite = (u, ms) => get(u, fetchImpl, root, ms);

  // páginas mais vistas nos últimos 30 dias (o Rastro já sabe quais são)
  const top = await q(`select path, (array_agg(url order by ts desc))[1] url, count(*)::int as views from hm_pageviews
                       where site_id = $1 and ts > now() - interval '30 days' group by path order by views desc limit 12`, [site.id]);
  const [home, robotsR] = await Promise.all([fetchSite(base + '/'), fetchSite(base + '/robots.txt')]);
  const homeP = parseHtml(home.text);

  // 03 robots.txt
  const robotsOk = robotsR.ok && !/<html/i.test(robotsR.text.slice(0, 500));
  const rob = robotsOk ? parseRobots(robotsR.text) : { sitemaps: [], blocksAll: false };
  res.robots = {
    status: robotsOk ? (rob.blocksAll ? 'bad' : rob.sitemaps.length ? 'good' : 'warn') : 'bad',
    detail: !robotsOk ? `Não encontrado em ${domain}/robots.txt (${robotsR.status || robotsR.error}).`
      : rob.blocksAll ? 'O robots.txt bloqueia o site inteiro (Disallow: /). O Google não vai indexar nada.'
      : rob.sitemaps.length ? 'Encontrado, com o endereço do sitemap.' : 'Encontrado, mas sem a linha "Sitemap:" apontando para o sitemap.xml.',
    url: base + '/robots.txt',
  };

  // 07 sitemap.xml
  const smCandidates = [...rob.sitemaps, base + '/sitemap.xml', base + '/sitemap_index.xml'].filter((u, i, a) => a.indexOf(u) === i);
  let sm = null, smUrl = null;
  for (const u of smCandidates.slice(0, 3)) {
    const r = await fetchSite(u);
    if (r.ok && /<(urlset|sitemapindex)\b/i.test(r.text)) { sm = parseSitemap(r.text); smUrl = r.url; break; }
  }
  const missing = sm && !sm.isIndex ? top.filter((p) => !sm.urls.some((u) => { try { return new URL(u).pathname.replace(/\/$/, '') === p.path.replace(/\/$/, ''); } catch { return false; } })).map((p) => p.path) : [];
  res.sitemap = {
    status: !sm ? 'bad' : missing.length ? 'warn' : 'good',
    detail: !sm ? 'Nenhum sitemap.xml encontrado.'
      : sm.isIndex ? `Índice de sitemaps com ${sm.urls.length} arquivo(s).`
      : `${sm.urls.length} página(s) no sitemap.` + (missing.length ? ` Faltam páginas visitadas: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}.` : ''),
    url: smUrl,
  };

  // 05 título e descrição: home + páginas mais vistas
  const urls = [{ path: '/', url: base + '/' }, ...top.filter((p) => p.path !== '/').map((p) => ({ path: p.path, url: p.url && sameSite(p.url, root) ? p.url.split('#')[0] : base + (String(p.path).startsWith('/') ? '' : '/') + p.path }))].slice(0, 10);
  const pages = await pool(urls, 4, async (p) => {
    const r = p.path === '/' ? home : await fetchSite(p.url, 6000);
    const m = parseHtml(r.text);
    const issues = [];
    if (!r.ok) issues.push('não abriu (' + (r.status || r.error) + ')');
    else {
      if (!m.title) issues.push('sem título'); else if (m.title.length > 65) issues.push('título longo (' + m.title.length + ')'); else if (m.title.length < 15) issues.push('título curto');
      if (!m.description) issues.push('sem descrição'); else if (m.description.length > 165) issues.push('descrição longa (' + m.description.length + ')'); else if (m.description.length < 50) issues.push('descrição curta');
      if (m.noindex) issues.push('marcada como noindex');
    }
    return { path: p.path, title: m.title, description: m.description, issues };
  });
  const titles = pages.filter((p) => p.title).map((p) => p.title);
  pages.forEach((p) => { if (p.title && titles.filter((t) => t === p.title).length > 1) p.issues.push('título repetido'); });
  const bad = pages.filter((p) => p.issues.some((i) => /sem |não abriu|noindex/.test(i))).length;
  const warn = pages.filter((p) => p.issues.length).length;
  res.meta = { status: bad ? 'bad' : warn ? 'warn' : 'good', detail: `${pages.length - warn} de ${pages.length} página(s) sem problema.`, pages };

  // 06 Google Analytics
  res.analytics = {
    status: homeP.analytics ? 'good' : 'warn',
    detail: homeP.analytics ? `Tag encontrada na home (${homeP.analytics}).` : 'Nenhuma tag do Google Analytics ou Tag Manager na home. O Rastro já mede as visitas, mas o GA liga o site ao Search Console e ao Google Ads.',
  };

  // 09 domínio próprio + HTTPS
  let finalHost = domain, https = false;
  try { const u = new URL(home.url); finalHost = u.hostname; https = u.protocol === 'https:'; } catch {}
  const own = !PLATFORM.test(finalHost);
  res.domain = {
    status: !home.ok ? 'bad' : st(own && https, own || https),
    detail: !home.ok ? `A home não abriu (${home.status || home.error}).` : `${finalHost}${own ? '' : ' é um endereço da plataforma, não um domínio próprio'}${https ? ', com HTTPS.' : ', sem HTTPS.'}`,
  };

  // 10 celular: dados reais do Rastro (últimos 30 dias)
  const dv = await q(`select coalesce(device, 'desktop') device, count(*)::int n,
                        avg(case when rage_clicks + dead_clicks > 0 then 1 else 0 end)::float frustr,
                        avg(case when errors > 0 then 1 else 0 end)::float err
                      from hm_sessions where site_id = $1 and started_at > now() - interval '30 days' group by 1`, [site.id]);
  const total = dv.reduce((a, r) => a + r.n, 0);
  const mob = dv.find((r) => r.device === 'mobile'), desk = dv.find((r) => r.device === 'desktop');
  const share = total ? (mob?.n || 0) / total : null;
  const worse = mob && desk && mob.n >= 30 && mob.frustr > desk.frustr * 1.5 && mob.frustr > 0.05;
  res.mobile = {
    status: !homeP.viewport ? 'bad' : !total ? 'warn' : worse ? 'warn' : 'good',
    detail: (!homeP.viewport ? 'A home não tem a meta tag viewport: no celular ela abre como versão de computador. ' : '')
      + (total ? `${Math.round(share * 100)}% das sessões dos últimos 30 dias vieram do celular. `
        + (mob ? `Frustração no celular: ${Math.round(mob.frustr * 100)}% das sessões` + (desk ? ` (computador: ${Math.round(desk.frustr * 100)}%).` : '.') : '')
        + (worse ? ' O celular tem bem mais cliques sem resposta: vale testar os botões no aparelho.' : '')
        : 'Ainda sem sessões nos últimos 30 dias para comparar celular e computador.'),
    stats: { share, mobile: mob || null, desktop: desk || null },
  };

  // 04 velocidade: o painel roda o PageSpeed (pode levar ~30 s) e guarda o resultado em manual.speed
  const sp = manual.speed;
  res.speed = sp && sp.mobile != null
    ? { status: sp.mobile >= 90 ? 'good' : sp.mobile >= 50 ? 'warn' : 'bad', detail: `PageSpeed no celular: ${sp.mobile}` + (sp.desktop != null ? `, no computador: ${sp.desktop}` : '') + ` (testado em ${new Date(sp.at).toLocaleDateString('pt-BR')}).`, speed: sp }
    : { status: 'todo', detail: 'Ainda não testado. Clique em "Testar velocidade".' };

  // manuais (com uma pista automática quando dá)
  const kw = String(manual.keyword || '').trim();
  const inHome = kw && [homeP.title, homeP.description, homeP.h1].some((t) => t && t.toLowerCase().includes(kw.toLowerCase()));
  res.gbp = { status: manual.gbp ? 'good' : 'todo', detail: manual.gbp ? 'Marcado como feito.' : 'Cadastre ou reivindique o perfil em business.google.com. É ele que aparece no Maps e nas buscas "perto de mim".' };
  res.gsc = { status: manual.gsc ? 'good' : 'todo', detail: (manual.gsc ? 'Marcado como feito.' : 'Cadastre o domínio em search.google.com/search-console e envie o sitemap.') + (homeP.gsc ? ' A home tem a meta tag de verificação do Google.' : '') };
  res.keyword = {
    status: !kw ? 'todo' : inHome ? 'good' : 'warn', keyword: kw,
    detail: !kw ? 'Escolha o termo que as pessoas mais buscam (Planejador de palavras-chave do Google Ads) e anote aqui.'
      : inHome ? `"${kw}" aparece no título, na descrição ou no H1 da home.` : `"${kw}" não aparece no título, na descrição nem no H1 da home.`,
  };

  const items = ITEMS.map(([k, label, kind], i) => ({ n: i + 1, key: k, label, kind, ...res[k] }));
  return { domain, checked_at: new Date().toISOString(), score: items.filter((i) => i.status === 'good').length, items };
}
