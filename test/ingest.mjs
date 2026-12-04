import { PGlite } from '@electric-sql/pglite';
import { SCHEMA } from '../lib/schema.mjs';
const db = new PGlite();
await db.exec('create extension if not exists pgcrypto').catch(() => {});
for (const s of SCHEMA) await db.exec(s);
const site = (await db.query(`insert into hm_sites (name) values ('t') returning id`)).rows[0].id;
const ing = (p) => db.query('select hm_ingest($1::jsonb, $2::uuid) r', [JSON.stringify(p), site]).then((r) => r.rows[0].r);
// datas do teste deslocadas em dias inteiros até hoje (o banco ignora relógio do cliente com mais de 1 dia de diferença)
const SHIFT = Math.floor((Date.now() - Date.parse('2026-11-02T14:03:00-03:00')) / 864e5) * 864e5;
const D = (iso) => Date.parse(iso) + SHIFT;
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const uuid = () => crypto.randomUUID();
const sess = (vid, start, now, newFlag) => ({ id: uuid(), vid, new: newFlag, ts: D(start), now: D(now), dev: 'mobile', br: 'Instagram', os: 'iOS', utm: {}, lp: '/home' });

// 1) recorrência: voltar no mesmo dia = novo; voltar em outro dia = recorrente; navegador dizendo "recorrente" sem histórico = novo
const v = 'vis-1';
const s1 = sess(v, '2026-10-29T13:00:00-03:00', '2026-10-29T13:01:00-03:00', true);
await ing({ s: s1, p: [], e: [] });
const s2 = sess(v, '2026-10-29T18:00:00-03:00', '2026-10-29T18:01:00-03:00', false);
await ing({ s: s2, p: [], e: [] });
const s3 = sess(v, '2026-11-02T00:30:00-03:00', '2026-11-02T00:31:00-03:00', false);
await ing({ s: s3, p: [], e: [] });
const s4 = sess('vis-fantasma', '2026-11-02T10:00:00-03:00', '2026-11-02T10:01:00-03:00', false);
await ing({ s: s4, p: [], e: [] });
// virada do dia em SP: sessão às 23h50 de 01/11 (02:50 UTC de 02/11) e outra 00h10 de 02/11
const s5 = sess('vis-2', '2026-11-01T23:50:00-03:00', '2026-11-01T23:52:00-03:00', true);
await ing({ s: s5, p: [], e: [] });
const s6 = sess('vis-2', '2026-11-02T00:10:00-03:00', '2026-11-02T00:12:00-03:00', false);
await ing({ s: s6, p: [], e: [] });
const nw = async (s) => (await db.query('select is_new from hm_sessions where id=$1', [s.id])).rows[0].is_new;
ok(await nw(s1) === true, 'primeira visita = novo');
ok(await nw(s2) === true, 'voltou no mesmo dia = novo');
ok(await nw(s3) === false, 'voltou em outro dia = recorrente');
ok(await nw(s4) === true, 'navegador diz recorrente mas não há visita registrada = novo');
ok(await nw(s6) === false, 'virada da meia-noite em SP = recorrente');
// segundo lote da mesma sessão não muda a classificação
await ing({ s: { ...s3, now: D('2026-11-02T00:40:00-03:00') }, p: [], e: [] });
ok(await nw(s3) === false, 'lote seguinte mantém recorrente');

// 2) tempo: duas cópias da página contando juntas (caso do Instagram)
const a = sess('vis-3', '2026-11-02T13:58:21-03:00', '2026-11-02T14:02:55-03:00', true);
const t0 = D('2026-11-02T13:58:21-03:00');
await ing({ s: a, p: [
  { id: uuid(), seq: 1, path: '/home', ts: t0, dur: 227000, act: 4000, cl: 0, ms: 0 },
  { id: uuid(), seq: 2, path: '/home', ts: t0 + 3000, dur: 223000, act: 192000, cl: 63, ms: 0 }], e: [] });
const r = (await db.query('select visible_ms, duration_ms from hm_sessions where id=$1', [a.id])).rows[0];
ok(r.visible_ms === 274000 && r.duration_ms === 274000, `tempo limitado ao relógio: ${r.visible_ms / 1000}s (antes seria 450s)`);
// sessão normal com duas páginas em sequência mantém a soma
const b = sess('vis-4', '2026-11-02T10:00:00-03:00', '2026-11-02T10:10:00-03:00', true);
const tb = D('2026-11-02T10:00:00-03:00');
await ing({ s: b, p: [
  { id: uuid(), seq: 1, path: '/a', ts: tb, dur: 120000, act: 60000, cl: 1, ms: 0 },
  { id: uuid(), seq: 2, path: '/b', ts: tb + 300000, dur: 180000, act: 60000, cl: 1, ms: 0 }], e: [] });
const rb = (await db.query('select visible_ms from hm_sessions where id=$1', [b.id])).rows[0];
ok(rb.visible_ms === 300000, `sessão comum soma as páginas: ${rb.visible_ms / 1000}s`);

// 3) erros: os de fora do site não contam
const c = sess('vis-5', '2026-11-02T11:00:00-03:00', '2026-11-02T11:02:00-03:00', true);
const pv = uuid(), te = D('2026-11-02T11:00:05-03:00');
const err = (txt, m) => ({ t: 'error', pv, path: '/home', ts: te, txt, m });
await ing({ s: c, p: [{ id: pv, seq: 1, path: '/home', ts: te, dur: 1000 }], e: [
  err("ReferenceError: Can't find variable: _AutofillCallbackHandler", { src: 'https://dunamiscon.com.br/home/' }),
  err('Uncaught Error: Error invoking postMessage: Java object is gone', { src: 'iabjs://navigation_performance_logger_android' }),
  err("TypeError: undefined is not an object (evaluating 'window._META.IABInnerFrame')", { src: 'https://dunamiscon.com.br/home/' }),
  err('Script error.', { src: '' }),
  err('Falha ao carregar script: https://t.contentsquare.net/uxa/2762badb16f5d.js', { kind: 'resource' }),
  err('Falha ao carregar script: https://connect.facebook.net/en_US/fbevents.js', { kind: 'resource' }),
  err("Uncaught TypeError: Cannot read properties of undefined (reading 't')", { src: 'https://dunamiscon.com.br/home/scriptv2.js?v=40' }),
  err('Falha ao carregar img: https://dunamiscon.com.br/home/assets/imagens/mapa.webp', { kind: 'resource' }),
] });
const rc = (await db.query(`select errors, (select count(*)::int from hm_events where session_id=$1 and type='error') e, (select count(*)::int from hm_events where session_id=$1 and type='error_ext') x from hm_sessions where id=$1`, [c.id])).rows[0];
ok(rc.errors === 2 && rc.e === 2 && rc.x === 6, `erros do site: ${rc.errors} (esperado 2), de fora: ${rc.x} (esperado 6, guardados à parte)`);

// 4) jornada entre domínios: a sessão guarda de qual sessão do outro site veio (s.from); lixo é ignorado sem quebrar o lote
const prevOf = async (x) => (await db.query('select prev_session_id p from hm_sessions where id=$1', [x.id])).rows[0]?.p;
const orig = sess('vis-j', '2026-11-02T15:00:00-03:00', '2026-11-02T15:01:00-03:00', true);
await ing({ s: orig, p: [], e: [] });
const cont = { ...sess('vis-j', '2026-11-02T15:01:00-03:00', '2026-11-02T15:02:00-03:00', true), from: orig.id };
await ing({ s: cont, p: [], e: [] });
ok(await prevOf(cont) === orig.id, 'sessão que chegou pelo link guarda a sessão de origem');
const lixo = { ...sess('vis-k', '2026-11-02T15:00:00-03:00', '2026-11-02T15:01:00-03:00', true), from: "x'; drop table hm_sessions; --" };
const rl = await ing({ s: lixo, p: [], e: [] });
ok(rl.ok && (await prevOf(lixo)) === null, 'origem inválida é ignorada e o lote entra');
const self = { ...sess('vis-l', '2026-11-02T15:00:00-03:00', '2026-11-02T15:01:00-03:00', true) }; self.from = self.id;
await ing({ s: self, p: [], e: [] });
ok((await prevOf(self)) === null, 'sessão não aponta para si mesma');
console.log(fails ? `\n${fails} FALHA(S)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
