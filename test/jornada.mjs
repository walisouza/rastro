// Jornada entre domínios: o link para outro site do mesmo grupo leva o visitante e a sessão (_rs),
// o outro site continua de onde parou e o replay toca as duas sessões em sequência.
// localhost e 127.0.0.1 fazem o papel de dois domínios (cada um com o seu localStorage).
import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { startServer } from './server.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';

const LINUX_CHROME = '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const CHROME = process.env.CHROME || (existsSync(LINUX_CHROME) ? LINUX_CHROME : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const { server, url } = await startServer({ port: 8896 });
const urlB = url.replace('localhost', '127.0.0.1');
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const api = async (path, opts = {}, token) => {
  const r = await fetch(url + '/api/' + path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const j = await r.json(); if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + JSON.stringify(j)); return j;
};
const { token } = await api('login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
const A = await api('sites', { method: 'POST', body: JSON.stringify({ name: 'Movimento', domains: 'localhost', link_group: 'Grupo Teste' }) }, token);
const B = await api('sites', { method: 'POST', body: JSON.stringify({ name: 'Loja', domains: '127.0.0.1', link_group: 'Grupo Teste', replay_sample: 0.01 }) }, token);
const C = await api('sites', { method: 'POST', body: JSON.stringify({ name: 'Outro cliente', domains: 'outro.com' }) }, token);
globalThis.__TEST_KEY = A.site_key; globalThis.__TEST_KEY_B = B.site_key;
ok(A.link_group === 'Grupo Teste', 'site guarda o grupo');
const cfgA = await (await fetch(url + '/api/config?k=' + A.site_key)).json();
ok(JSON.stringify((cfgA.ld || []).sort()) === '["127.0.0.1","localhost"]', 'config entrega os domínios do grupo: ' + JSON.stringify(cfgA.ld));
const cfgC = await (await fetch(url + '/api/config?k=' + C.site_key)).json();
ok(!cfgC.ld, 'site sem grupo não recebe domínios ligados');

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: UA });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
await p.goto(url + '/site/index.html');
await p.waitForTimeout(1200);
await p.evaluate((h) => { const a = document.createElement('a'); a.id = 'parceiro'; a.href = h; a.textContent = 'Ir para a loja parceira'; a.style.cssText = 'display:block;padding:20px'; document.body.prepend(a); }, urlB + '/site/produto.html?utm_source=x');
await p.mouse.move(300, 300, { steps: 8 }); await p.waitForTimeout(3000);
const vidA = await p.evaluate(() => localStorage.getItem('rs_vid'));
await p.click('#parceiro'); await p.waitForURL(urlB + '/**'); await p.waitForLoadState();
await p.waitForTimeout(800);
ok(!p.url().includes('_rs='), 'o _rs sai da barra de endereço do outro site: ' + p.url());
ok(p.url().includes('utm_source=x'), 'os outros parâmetros do link ficam');
const vidB = await p.evaluate(() => localStorage.getItem('rs_vid'));
ok(vidA && vidA === vidB, 'o outro domínio adota o mesmo visitante');
await p.mouse.move(400, 300, { steps: 8 }); await p.waitForTimeout(3500);
await p.click('#cta'); await p.waitForLoadState(); await p.waitForTimeout(3500);
// link antigo (mais de 5 min) não junta pessoas: abre em outro navegador limpo
const ctx2 = await browser.newContext({ userAgent: UA });
const p2 = await ctx2.newPage();
const old = [vidA, '00000000-0000-4000-8000-000000000000', (Date.now() - 10 * 60e3).toString(36), 1].join('.');
await p2.goto(urlB + '/site/produto.html?_rs=' + old); await p2.waitForTimeout(800);
ok(await p2.evaluate(() => localStorage.getItem('rs_vid')) !== vidA, 'link vencido não adota o visitante');
await p2.close(); await ctx2.close();
await p.close(); await ctx.close(); await browser.close();
await new Promise((r) => setTimeout(r, 800));
let fr; do { fr = await api('flush', {}, token); } while (fr.remaining > 0);
ok(!errors.length, 'sem erros no site: ' + errors.join(' | '));

const F = (site) => `site=${site}&from=${new Date(Date.now() - 864e5).toISOString()}&to=${new Date(Date.now() + 6e4).toISOString()}`;
const sa = (await api('sessions?' + F(A.id), {}, token)).rows;
const sb = (await api('sessions?' + F(B.id), {}, token)).rows.filter((r) => r.visitor_id === vidA);
ok(sa.length === 1 && sb.length === 1, `uma sessão em cada site (${sa.length} e ${sb.length})`);
ok(sa[0]?.linked && sb[0]?.linked, 'lista de sessões marca as duas como ligadas');
ok(sb[0]?.has_replay, 'a loja grava 1% das sessões, mas grava esta porque o primeiro site estava gravando');
const clickA = await api('session?id=' + sa[0].id, {}, token);
const out = clickA.events.find((e) => e.type === 'click' && e.meta?.href);
ok(out && !out.meta.href.includes('_rs'), 'clique registrado sem o _rs: ' + (out && out.meta.href));
const det = await api('session?id=' + sb[0].id, {}, token);
ok(det.session.prev_session_id === sa[0].id, 'sessão da loja sabe de qual sessão veio');
ok(det.chain.map((c) => c.site_name).join(' > ') === 'Movimento > Loja', 'cadeia em ordem: ' + det.chain.map((c) => c.site_name).join(' > '));
ok(new Set(det.chunks.map((c) => c.sid)).size === 2, 'gravações das duas sessões vêm juntas (' + det.chunks.length + ' pedaços)');
ok(det.pageviews.map((x) => new URL(x.url).hostname).join(',') === 'localhost,127.0.0.1,127.0.0.1', 'páginas das duas pontas: ' + det.pageviews.map((x) => x.url).join(' , '));
ok(det.pageviews.every((x) => !x.url.includes('_rs')), 'URL gravada sem o _rs');
const fromA = await api('session?id=' + sa[0].id, {}, token);
ok(fromA.chain.length === 2, 'abrindo pela primeira sessão também vem a cadeia inteira');

// painel: o replay toca as duas sessões, com a troca de site marcada
const pb = await chromium.launch({ executablePath: CHROME, headless: true });
const page = await (await pb.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
const perr = []; page.on('pageerror', (e) => perr.push(e.message));
await page.route('**/config.js', (r) => r.fulfill({ body: 'window.RASTRO_API="";', contentType: 'text/javascript' }));
await page.goto(url + '/');
await page.fill('#pw', 'teste123'); await page.click('button[type=submit]');
await page.waitForSelector('.kpis', { timeout: 15000 });
await page.goto(url + '/#/session/' + sb[0].id);
await page.waitForSelector('.rr-player', { timeout: 20000 });
await page.waitForTimeout(800);
const marks = await page.$$eval('.rr-progress div[title]', (xs) => xs.map((x) => x.title));
ok(marks.length === 3, 'três marcas de página na barra de progresso: ' + marks.join(' | '));
ok(marks.some((m) => m.includes('(127.0.0.1')), 'troca de site aparece na marca');
const frameTitle = () => page.evaluate(() => document.querySelector('.replayer-wrapper iframe')?.contentDocument?.title || '');
await page.click('.pg-next'); await page.waitForTimeout(600);
const bar = await page.$eval('.pg-bar', (b) => b.innerText.replace(/\s+/g, ' '));
ok(/Página 2 de 3/.test(bar) && bar.includes('127.0.0.1'), 'barra do player na página da loja: ' + bar);
ok(/Produto/.test(await frameTitle()), 'player mostra a página da loja');
ok(await page.$eval('.chain', (x) => x.innerText.includes('Movimento') && x.innerText.includes('Loja')).catch(() => false), 'painel mostra a jornada entre sites');
if (process.env.OUT) { await page.click("#share-btn"); await page.screenshot({ path: process.env.OUT }); await page.click("#share-btn"); }

// baixar: arquivo .html que toca sozinho
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dl')]);
const file = join(tmpdir(), 'rastro-teste-' + Date.now() + '.html');
await dl.saveAs(file);
ok(/^rastro-sessao-\d{4}-\d{2}-\d{2}-\d{4}\.html$/.test(dl.suggestedFilename()), 'nome do arquivo baixado: ' + dl.suggestedFilename());
const off = await (await pb.newContext({ viewport: { width: 1280, height: 900 }, offline: true })).newPage();
const oerr = []; off.on('pageerror', (e) => oerr.push(e.message));
await off.goto('file://' + file);
await off.waitForSelector('.rr-player', { timeout: 15000 }).catch(() => {});
await off.waitForTimeout(600);
ok(await off.$$eval('.rr-progress div[title]', (xs) => xs.length) === 3, 'arquivo baixado toca sem internet, com as 3 páginas marcadas');
ok(!oerr.length, 'arquivo baixado sem erros: ' + oerr.join(' | '));
await rm(file, { force: true });

// compartilhar: link sem login, com prazo
await page.click('#share-btn'); await page.selectOption('#share-days', '1'); await page.click('#share-make');
await page.waitForSelector('#share-out:not([hidden])');
const link = await page.$eval('#share-url', (x) => x.value);
ok(link.startsWith(url + '/share.html#'), 'painel gera o link: ' + link.slice(0, 60) + '…');
const tok = decodeURIComponent(link.split('#')[1]);
const sh = await (await fetch(url + '/api/shared?t=' + encodeURIComponent(tok))).json();
ok(sh.chain?.length === 2 && sh.chunks.length === det.chunks.length, 'link abre a jornada inteira sem login');
ok(!JSON.stringify(sh).includes(vidA) && !('referrer' in sh.session) && !('utm_source' in sh.session), 'link não mostra visitante nem origem');
ok(Math.abs(new Date(sh.exp) - Date.now() - 864e5) < 6e4, 'link de 1 dia vence em 1 dia');
const bad = await fetch(url + '/api/shared?t=' + encodeURIComponent(tok.slice(0, -2) + (tok.endsWith('A') ? 'BB' : 'AA')));
ok(bad.status === 410, 'link adulterado é recusado');
const asLogin = await fetch(url + '/api/sites', { headers: { authorization: 'Bearer ' + tok } });
ok(asLogin.status === 401, 'token do link não entra no painel');
const otherKey = `${A.id}/00000000-0000-4000-8000-000000000000/1-0-aaaaaa`;
const foreign = await fetch(url + '/api/shared/chunk?t=' + encodeURIComponent(tok) + '&key=' + encodeURIComponent(otherKey));
ok(foreign.status === 404, 'link não baixa gravação de outra sessão');
const mine = await fetch(url + '/api/shared/chunk?t=' + encodeURIComponent(tok) + '&key=' + encodeURIComponent(sh.chunks[0].key));
ok(mine.ok, 'link baixa as gravações da própria sessão');
const pub = await (await pb.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const serr = []; pub.on('pageerror', (e) => serr.push(e.message));
await pub.route('**/config.js', (r) => r.fulfill({ body: 'window.RASTRO_API="";', contentType: 'text/javascript' }));
await pub.goto(link);
await pub.waitForSelector('.rr-player', { timeout: 15000 }).catch(() => {});
await pub.waitForTimeout(600);
ok(await pub.$$eval('.pages li', (xs) => xs.length) === 3, 'página do link lista as 3 páginas');
await pub.click('.pages li:nth-child(2)'); await pub.waitForTimeout(500);
ok((await pub.$eval('.pg-bar', (b) => b.innerText)).includes('Página 2 de 3'), 'clicar na página da lista pula o player');
if (process.env.OUT) await pub.screenshot({ path: process.env.OUT.replace(/\.png$/, '-link.png') });
ok(!serr.length, 'página do link sem erros: ' + serr.join(' | '));
await pub.goto(url + '/share.html#' + 'x' + tok.slice(1)); await pub.reload(); await pub.waitForTimeout(800);
ok((await pub.innerText('#app')).includes('vencido ou inválido'), 'link inválido mostra aviso');

ok(!perr.length, 'painel sem erros: ' + perr.join(' | '));
await pb.close();
server.close();
console.log(fails ? `\n${fails} falha(s)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
