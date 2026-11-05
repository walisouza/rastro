// Teste do backup: gera sessões com gravação, roda scripts/backup.mjs e confere os arquivos
import { chromium } from 'playwright-core';
import { execFile } from 'node:child_process';
import { readFile, readdir, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './server.mjs';

const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { server, url } = await startServer({ port: 8897 });
const api = async (path, opts = {}, token) => {
  const r = await fetch(url + '/api/' + path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const t = await r.text(); if (!r.ok) throw new Error(path + ' ' + r.status + ' ' + t.slice(0, 300)); return JSON.parse(t);
};
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const { token } = await api('login', { method: 'POST', body: JSON.stringify({ password: 'teste123' }) });
const site = await api('sites', { method: 'POST', body: JSON.stringify({ name: 'Loja Ação', domains: 'localhost' }) }, token);
globalThis.__TEST_KEY = site.site_key;
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
for (let k = 0; k < 3; k++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36' });
  const p = await ctx.newPage();
  await p.goto(url + '/site/loja.html'); await p.waitForTimeout(3800); // gravação manda o início depois de 3 s
  await p.click('#buy'); await p.mouse.move(300, 300, { steps: 8 }); await p.waitForTimeout(600);
  await p.close(); await ctx.close();
}
await browser.close();
await new Promise((r) => setTimeout(r, 800));
let fr; do { fr = await api('flush', {}, token); } while (fr.remaining > 0);

const info = await api(`export?site=${site.id}&part=site`, {}, token);
ok(info.counts.sessions === 3 && info.counts.replays > 0, `dados no servidor: ${info.counts.sessions} sessões, ${info.counts.replays} trechos de gravação`);
// paginação: limite 1 precisa trazer tudo, um por vez
let after = '', n = 0;
do { const pg = await api(`export?site=${site.id}&part=events&limit=1${after ? '&after=' + after : ''}`, {}, token); n += pg.rows.length; after = pg.next; } while (after);
ok(n === info.counts.events, `paginação de eventos: ${n} de ${info.counts.events}`);

const dir = await mkdtemp(join(tmpdir(), 'rastro-bk-'));
const run = () => new Promise((res, rej) => execFile('node', ['scripts/backup.mjs', '--site', 'Loja Ação', '--pasta', dir],
  { env: { ...process.env, RASTRO_API: url + '/api', RASTRO_PASSWORD: 'teste123' } }, (e, out, er) => (e ? rej(new Error(er || e.message)) : res(out))));
const out1 = await run();
const day = (await readdir(dir))[0];
const base = join(dir, day, 'loja-acao');
const lines = async (f) => (await readFile(join(base, f), 'utf8')).trim().split('\n').filter(Boolean).length;
ok(await lines('sessions.ndjson') === 3, 'sessions.ndjson com 3 linhas');
ok(await lines('events.ndjson') === info.counts.events, 'events.ndjson completo');
ok(await lines('replays.ndjson') === info.counts.replays, 'replays.ndjson completo');
const files = [];
const walk = async (d) => { for (const e of await readdir(d, { withFileTypes: true })) e.isDirectory() ? await walk(join(d, e.name)) : files.push(e.name); };
await walk(join(base, 'replay'));
ok(files.length === info.counts.replays, `arquivos de gravação: ${files.length} de ${info.counts.replays}`);
const out2 = await run();
ok(/já existiam/.test(out2) && new RegExp(`${info.counts.replays} já existiam`).test(out2), 'segunda rodada pula o que já baixou');
await rm(dir, { recursive: true, force: true });
server.close();
console.log(fails ? `\n${fails} FALHA(S)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
