// Checklist pós-lançamento: verificações com um site falso (sem rede)
import { PGlite } from '@electric-sql/pglite';
import { SCHEMA } from '../lib/schema.mjs';
import { seoCheck, parseRobots, parseHtml, parseSitemap } from '../lib/seo.mjs';
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };

// parsers
ok(parseRobots('User-agent: *\nAllow: /\n\nSitemap: https://x.com/sitemap.xml').sitemaps[0] === 'https://x.com/sitemap.xml', 'robots: acha a linha Sitemap');
ok(parseRobots('User-agent: *\nDisallow: /').blocksAll, 'robots: Disallow: / para * bloqueia tudo');
ok(!parseRobots('User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin').blocksAll, 'robots: bloqueio só do Googlebot ou de /admin não conta como bloquear tudo');
ok(parseRobots('User-agent: Bingbot\nUser-agent: *\nDisallow: /').blocksAll, 'robots: grupo com vários user-agents');
const h = parseHtml(`<html><head><title>Estúdio &amp; Cia | Fotografia</title><meta content="Aluguel de estúdio" name='description'><meta name="viewport" content="width=device-width"><script src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234XY"></script></head><body><h1>Estúdio <b>fotográfico</b></h1></body></html>`);
ok(h.title === 'Estúdio & Cia | Fotografia', 'html: título com entidade decodificada');
ok(h.description === 'Aluguel de estúdio', 'html: descrição com atributos em qualquer ordem');
ok(h.viewport && h.analytics === 'G-ABC1234XY' && h.h1 === 'Estúdio fotográfico', 'html: viewport, GA e H1') ;
ok(parseSitemap('<sitemapindex><sitemap><loc>https://x.com/a.xml</loc></sitemap></sitemapindex>').isIndex, 'sitemap: reconhece índice');

// site falso
const db = new PGlite();
await db.exec('create extension if not exists pgcrypto').catch(() => {});
for (const s of SCHEMA) await db.exec(s);
const q = (sql, p = []) => db.query(sql, p).then((r) => r.rows);
const site = (await q(`insert into hm_sites (name, domains) values ('Blanc', '{blanc.com.br}') returning id, name, domains`))[0];
const sess = async (device, frustr) => (await q(`insert into hm_sessions (id, site_id, started_at, ended_at, device, rage_clicks) values (gen_random_uuid(), $1, now() - interval '1 day', now(), $2, $3) returning id`, [site.id, device, frustr ? 2 : 0]))[0].id;
for (let i = 0; i < 40; i++) await sess('mobile', i < 12);      // 30% de frustração no celular
for (let i = 0; i < 20; i++) await sess('desktop', i < 1);      // 5% no computador
const s1 = await sess('mobile', false);
for (const [path, n] of [['/', 30], ['/servicos', 20], ['/sobre', 10], ['/contato', 5]]) for (let i = 0; i < n; i++)
  await q(`insert into hm_pageviews (id, session_id, site_id, seq, url, path, title, ts) values (gen_random_uuid(), $1, $2, 1, $3, $4, 't', now())`, [s1, site.id, 'https://blanc.com.br' + path, path]);

const PAGES = {
  'https://blanc.com.br/': [200, '<title>Blanc Room | Estúdio fotográfico em Barueri</title><meta name="description" content="Aluguel de estúdio fotográfico em Alphaville, com equipamento completo e direção criativa."><meta name="viewport" content="width=device-width"><h1>Estúdio fotográfico</h1>'],
  'https://blanc.com.br/robots.txt': [200, 'User-agent: *\nAllow: /\nSitemap: https://blanc.com.br/sitemap.xml'],
  'https://blanc.com.br/sitemap.xml': [200, '<urlset><url><loc>https://blanc.com.br/</loc></url><url><loc>https://blanc.com.br/servicos</loc></url><url><loc>https://blanc.com.br/sobre</loc></url></urlset>'],
  'https://blanc.com.br/servicos': [200, '<title>Blanc Room | Estúdio fotográfico em Barueri</title>'],
  'https://blanc.com.br/sobre': [200, '<title>Sobre o Blanc Room, estúdio em Alphaville</title><meta name="description" content="Conheça o espaço e a equipe do Blanc Room, estúdio fotográfico modular em Alphaville."><meta name="robots" content="noindex">'],
  'https://blanc.com.br/contato': [404, 'não achei'],
};
const fakeFetch = async (url) => {
  const [status, body] = PAGES[url] || [404, ''];
  return { ok: status < 400, status, url, text: async () => body, headers: { get: () => 'text/html' } };
};

const r = await seoCheck({ site, q, fetchImpl: fakeFetch, manual: { gbp: true, keyword: 'estúdio fotográfico', speed: { mobile: 72, desktop: 96, at: new Date().toISOString() } } });
const it = Object.fromEntries(r.items.map((i) => [i.key, i]));
ok(r.items.length === 10 && r.items.map((i) => i.n).join() === '1,2,3,4,5,6,7,8,9,10', '10 itens na ordem do carrossel');
ok(it.robots.status === 'good', 'robots ok: ' + it.robots.detail);
ok(it.sitemap.status === 'warn' && /contato/.test(it.sitemap.detail), 'sitemap avisa página visitada que falta: ' + it.sitemap.detail);
ok(it.meta.status === 'bad', 'meta: problemas encontrados: ' + it.meta.detail);
const pg = Object.fromEntries(it.meta.pages.map((p) => [p.path, p.issues]));
ok(pg['/servicos'].includes('sem descrição') && pg['/servicos'].includes('título repetido'), '/servicos: sem descrição e título repetido');
ok(pg['/sobre'].includes('marcada como noindex'), '/sobre: noindex detectado');
ok(pg['/contato'].some((i) => /não abriu/.test(i)), '/contato: 404 detectado');
ok(pg['/'].length === 1 && pg['/'][0] === 'título repetido', 'home: só o título repetido');
ok(it.analytics.status === 'warn', 'analytics: sem tag = atenção');
ok(it.domain.status === 'good', 'domínio próprio com HTTPS: ' + it.domain.detail);
ok(it.mobile.status === 'warn' && /bem mais cliques sem resposta/.test(it.mobile.detail), 'celular: frustração bem maior que no computador: ' + it.mobile.detail);
ok(it.speed.status === 'warn' && /72/.test(it.speed.detail), 'velocidade guardada aparece: ' + it.speed.detail);
ok(it.gbp.status === 'good' && it.gsc.status === 'todo', 'manuais: perfil marcado, Search Console pendente');
ok(it.keyword.status === 'good', 'palavra-chave encontrada na home');
ok(r.score === 4, 'pontuação ' + r.score + '/10');

// domínio de plataforma, sem robots e sem sitemap
const site2 = (await q(`insert into hm_sites (name, domains) values ('Loja', '{minhaloja.vercel.app}') returning id, name, domains`))[0];
const r2 = await seoCheck({ site: site2, q, fetchImpl: async (url) => ({ ok: url.endsWith('.app/'), status: url.endsWith('.app/') ? 200 : 404, url, text: async () => '<title>Loja</title>', headers: { get: () => '' } }) });
const it2 = Object.fromEntries(r2.items.map((i) => [i.key, i]));
ok(it2.domain.status === 'warn' && /plataforma/.test(it2.domain.detail), 'vercel.app não é domínio próprio');
ok(it2.robots.status === 'bad' && it2.sitemap.status === 'bad', 'sem robots e sem sitemap = crítico');
ok(it2.mobile.status === 'bad', 'sem viewport = crítico no celular');
ok(it2.speed.status === 'todo' && it2.keyword.status === 'todo', 'velocidade e palavra-chave pendentes');

const r3 = await seoCheck({ site: { id: site.id, domains: [] }, q, fetchImpl: fakeFetch });
ok(r3.error && !r3.items.length, 'sem domínio cadastrado: pede o domínio');

console.log(fails ? `\n${fails} falha(s)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
