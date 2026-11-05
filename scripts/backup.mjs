// Backup do Rastro: baixa os dados e as gravações de sessão para uma pasta no computador.
// Uso:
//   npm run backup                       (todos os sites, tudo)
//   npm run backup -- --site Fabric      (um site, pelo nome)
//   npm run backup -- --so-antigas       (gravações: só as com mais de 7 dias, as que a limpeza vai apagar)
//   npm run backup -- --pasta ~/Backups/Rastro
// Pede a senha do painel (não fica salva). Se cair no meio, rode de novo: o que já baixou é pulado.
// Variáveis opcionais: RASTRO_API (endereço da API), RASTRO_PASSWORD (para rodar sem perguntar).
import { mkdir, writeFile, stat, readFile, appendFile, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import readline from 'node:readline';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i > -1 ? args[i + 1] : null; };
const flag = (name) => args.includes(name);
const OLD_DAYS = 7;
const CONC = 8;

async function apiBase() {
  if (process.env.RASTRO_API) return process.env.RASTRO_API.replace(/\/$/, '');
  const fromArg = opt('--api');
  if (fromArg) return fromArg.replace(/\/$/, '');
  try {
    const cfg = await readFile(new URL('../public/config.js', import.meta.url), 'utf8');
    const m = cfg.match(/RASTRO_API\s*=\s*"([^"]+)"/);
    if (m && m[1]) return m[1].replace(/\/$/, '');
  } catch {}
  return (await ask('Endereço da API do Rastro (termina em /functions/v1/rastro): ')).trim().replace(/\/$/, '');
}
function ask(q, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const w = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (s) => { if (s.startsWith(q)) w(q); else w(''); };
    }
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a); });
  });
}
const exists = async (p) => { try { return (await stat(p)).size > 0; } catch { return false; } };
const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'site';
const fmtMB = (b) => (b / 1048576).toFixed(1) + ' MB';

const API = await apiBase();
const password = process.env.RASTRO_PASSWORD || await ask('Senha do painel do Rastro: ', true);
let token;
async function login() {
  const r = await fetch(API + '/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
  if (!r.ok) throw new Error('não consegui entrar (' + r.status + '): confira a senha');
  token = (await r.json()).token;
}
async function get(path, binary = false, tries = 4) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(API + '/' + path, { headers: { authorization: 'Bearer ' + token } });
      if (r.status === 401 && i < tries) { await login(); continue; }
      if (r.status === 404 && binary) return null;
      if (!r.ok) throw new Error(path.split('?')[0] + ' ' + r.status + ' ' + (await r.text()).slice(0, 200));
      return binary ? new Uint8Array(await r.arrayBuffer()) : await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }
}

await login();
const { rows: sites } = await get('sites');
const only = opt('--site');
const chosen = only ? sites.filter((s) => s.name.toLowerCase() === only.toLowerCase() || s.id === only) : sites;
if (!chosen.length) { console.error('Nenhum site com esse nome. Sites: ' + sites.map((s) => s.name).join(', ')); process.exit(1); }
const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
const root = (opt('--pasta') || join(homedir(), 'Rastro-backup')).replace(/^~(?=\/|$)/, homedir());

for (const s of chosen) {
  const dir = join(root, day, slug(s.name));
  await mkdir(dir, { recursive: true });
  const info = await get(`export?site=${s.id}&part=site`);
  await writeFile(join(dir, 'site.json'), JSON.stringify(info, null, 2));
  console.log(`\n${s.name}: ${info.counts.sessions} sessões, ${info.counts.events} eventos, ${info.counts.replays} trechos de gravação (${fmtMB(+info.counts.replay_bytes)})`);

  // tabelas: um arquivo .ndjson por tabela (uma linha = um registro). Refeitas por inteiro a cada rodada.
  const replayRows = [];
  for (const part of ['sessions', 'pageviews', 'events', 'replays']) {
    const file = join(dir, part + '.ndjson');
    await rm(file, { force: true });
    const out = createWriteStream(file);
    let after = '', n = 0;
    do {
      const page = await get(`export?site=${s.id}&part=${part}&limit=5000${after ? '&after=' + after : ''}`);
      for (const r of page.rows) { out.write(JSON.stringify(r) + '\n'); if (part === 'replays') replayRows.push(r); }
      n += page.rows.length; after = page.next;
      process.stdout.write(`\r  ${part}: ${n}`);
    } while (after);
    await new Promise((res) => out.end(res));
    process.stdout.write('\n');
  }

  // gravações: cada trecho vira um arquivo em replay/<chave>. Pula os que já foram baixados.
  const cutoff = Date.now() - OLD_DAYS * 864e5;
  const todo = replayRows.filter((r) => !flag('--so-antigas') || new Date(r.ts).getTime() < cutoff);
  let done = 0, skipped = 0, missing = 0, bytes = 0, i = 0;
  const failed = join(dir, 'gravacoes-com-erro.txt');
  await rm(failed, { force: true });
  async function worker() {
    while (i < todo.length) {
      const r = todo[i++];
      const file = join(dir, 'replay', ...String(r.blob_key).split('/'));
      if (await exists(file)) { skipped++; } else {
        try {
          const b = await get('chunk?key=' + encodeURIComponent(r.blob_key), true);
          if (!b) missing++;
          else { await mkdir(dirname(file), { recursive: true }); await writeFile(file, b); bytes += b.length; }
        } catch (e) { await appendFile(failed, r.blob_key + '  ' + e.message + '\n'); }
      }
      done++;
      if (done % 50 === 0 || done === todo.length) process.stdout.write(`\r  gravações: ${done}/${todo.length} (${fmtMB(bytes)} baixados, ${skipped} já existiam)`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  process.stdout.write('\n');
  if (missing) console.log(`  ${missing} trechos não existem mais no armazenamento (já tinham sido apagados).`);
  if (await exists(failed)) console.log('  Alguns trechos falharam; rode o comando de novo para tentar só eles. Lista: ' + failed);
  console.log('  Pronto: ' + dir);
}
