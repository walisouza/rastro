// Teste de loja (Nuvemshop): clique em botão de formulário vira conversão
// Uso: node test/ecommerce.mjs  (CHROME=/caminho/do/chrome para outro navegador)
import { chromium } from 'playwright-core';
import { startServer } from './server.mjs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { server, url } = await startServer({ port: 8898 });
const api = async (path, opts = {}, token) => {
  const r = await fetch(url + '/api/' + path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const t = await r.text(); if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + t.slice(0, 300)); return JSON.parse(t);
};
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };

const { token } = await api('login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
const site = await api('sites', { method: 'POST', body: JSON.stringify({ name: 'Loja', domains: 'localhost', goal: 'Iniciar compra', goal_label: 'Iniciou a compra' }) }, token);
globalThis.__TEST_KEY = site.site_key;

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
async function visit(fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' }) // sem "Headless": o script ignora robôs;
  const page = await ctx.newPage();
  await page.goto(url + '/site/loja.html'); await page.waitForTimeout(900);
  await fn(page);
  await page.close(); await ctx.close();
}
// 1) adiciona ao carrinho e inicia a compra
await visit(async (p) => { await p.click('#buy'); await p.waitForTimeout(400); await p.click('#go'); await p.waitForLoadState(); await p.waitForTimeout(1200); });
// 2) só adiciona ao carrinho
await visit(async (p) => { await p.click('#buy'); await p.waitForTimeout(1200); });
// 3) só olha
await visit(async (p) => { await p.mouse.wheel(0, 300); await p.waitForTimeout(1200); });
await browser.close();
await new Promise((r) => setTimeout(r, 800));
// no servidor de teste os lotes ficam numa fila: processa antes de ler os relatórios
let fr; do { fr = await api('flush', {}, token); } while (fr.remaining > 0);

const F = `site=${site.id}&from=${new Date(Date.now() - 864e5).toISOString()}&to=${new Date(Date.now() + 6e4).toISOString()}`;
const ov = await api('overview?' + F, {}, token);
ok(ov.kpis.sessions === 3, `3 sessões (veio ${ov.kpis.sessions})`);
ok(ov.kpis.conversions === 1, `1 conversão "Iniciar compra" (veio ${ov.kpis.conversions})`);
const ss = await api('sessions?' + F, {}, token);
const conv = (ss.rows || ss.sessions || []).filter((s) => s.conv).length;
ok(conv === 1, `1 sessão marcada como convertida (veio ${conv})`);
// troca a meta para "adicionou ao carrinho" pelo componente do botão
await api('sites/' + site.id, { method: 'PUT', body: JSON.stringify({ ...site, domains: 'localhost', goal: 'add-to-cart', goal_label: 'Adicionou ao carrinho' }) }, token);
const ov2 = await api('overview?' + F, {}, token);
ok(ov2.kpis.conversions === 2, `meta "add-to-cart": 2 conversões (veio ${ov2.kpis.conversions})`);
server.close();
console.log(fails ? `\n${fails} FALHA(S)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
