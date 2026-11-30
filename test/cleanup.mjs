// Limpeza: apaga tudo o que venceu (não para em um lote), não deixa arquivo órfão e não apaga linha se o Storage falhar
import { PGlite } from '@electric-sql/pglite';
globalThis.__HM_TEST_DB = new PGlite();
globalThis.__HM_TEST_BLOBS = new Map();
const { cleanup } = await import('../lib/api.mjs');
const db = globalThis.__HM_TEST_DB;
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };

await cleanup(); // cria o schema e a pasta de gravações
const blobs = globalThis.__HM_TEST_BLOBS.get('rastro-replay') || globalThis.__HM_TEST_BLOBS.set('rastro-replay', new Map()).get('rastro-replay');
const site = (await db.query(`insert into hm_sites (name, replay_days, data_days) values ('t', 3, 7) returning id`)).rows[0].id;
const session = async (daysAgo) => (await db.query(
  `insert into hm_sessions (id, site_id, visitor_id, started_at, ended_at, has_replay) values (gen_random_uuid(), $1, 'v', now() - make_interval(days => $2), now() - make_interval(days => $2), true) returning id`,
  [site, daysAgo])).rows[0].id;
const chunks = async (sess, n, daysAgo) => {
  for (let i = 0; i < n; i++) {
    const key = `${site}/${sess}/${daysAgo}-${i}`;
    blobs.set(key, 'x');
    await db.query(`insert into hm_replay (site_id, session_id, pageview_id, seq, ts, has_snapshot, enc, size, blob_key)
                    values ($1, $2, gen_random_uuid(), $3, now() - make_interval(days => $4), false, 'gz', 1, $5)`, [site, sess, i, daysAgo, key]);
  }
};
const count = async (sql) => Number((await db.query(sql)).rows[0].n);

// sessão vencida (10 dias, data_days = 7) com mais gravações que um lote
const velha = await session(10);
await chunks(velha, 2300, 10);
// sessão ativa: gravações de 5 dias (vencidas, replay_days = 3) e de hoje (ficam)
const ativa = await session(1);
await chunks(ativa, 1700, 5);
await chunks(ativa, 15, 0);

// 1) Storage falhando: nada de linha apagada sem o arquivo
const realDelete = blobs.delete.bind(blobs);
blobs.delete = () => { throw new Error('storage fora do ar'); };
let threw = false; try { await cleanup({ batch: 500 }); } catch { threw = true; }
ok(threw, 'erro do Storage sobe em vez de ser engolido');
ok(await count(`select count(*) n from hm_replay`) === 4015, 'nenhuma linha apagada com o Storage falhando');
blobs.delete = realDelete;

// 2) orçamento de tempo esgotado: para no meio e avisa que não terminou
const parcial = await cleanup({ batch: 500, budgetMs: 0 });
ok(parcial.done === false, 'sem tempo: done = false (volta em ~1 h)');

// 3) rodada completa com lotes pequenos: tem que repetir até zerar
const r = await cleanup({ batch: 500 });
ok(r.done === true, 'rodada completa: done = true');
ok(r.replays === 4000, 'apagou as 4000 gravações vencidas em vários lotes (' + r.replays + ')');
ok(await count(`select count(*) n from hm_replay`) === 15, 'sobraram só as 15 gravações de hoje');
ok(blobs.size === 15, 'nenhum arquivo órfão no Storage (' + blobs.size + ')');
ok(await count(`select count(*) n from hm_sessions where id = '${velha}'`) === 0, 'sessão vencida apagada');
ok(await count(`select count(*) n from hm_sessions where id = '${ativa}' and has_replay`) === 1, 'sessão ativa mantém has_replay');

console.log(fails ? `\n${fails} falha(s)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
