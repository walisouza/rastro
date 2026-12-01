// Copia os dados do Rastro de um Postgres para outro (ex.: Supabase → servidor próprio).
// Uso (no servidor, dentro da pasta do Rastro):
//   SOURCE_DATABASE_URL='postgres://...supabase...' DATABASE_URL='postgres://...novo...' npm run migrate
// - Cria as tabelas no destino se faltarem (mesmo schema do app).
// - Pode rodar de novo: o que já foi copiado é pulado (on conflict do nothing).
// - Não copia gravações de sessão (arquivos) nem a senha do painel (no servidor novo vem de HM_PASSWORD).
import pg from 'pg';
import { SCHEMA, SCHEMA_VERSION } from '../lib/schema.mjs';

const SRC = process.env.SOURCE_DATABASE_URL, DST = process.env.DATABASE_URL;
if (!SRC || !DST) { console.error('Defina SOURCE_DATABASE_URL (origem) e DATABASE_URL (destino).'); process.exit(1); }
if (SRC === DST) { console.error('Origem e destino são o mesmo banco.'); process.exit(1); }
const ssl = (u) => (/sslmode=disable|localhost|127\.0\.0\.1/.test(u) ? false : { rejectUnauthorized: false });
const src = new pg.Client({ connectionString: SRC, ssl: ssl(SRC) });
const dst = new pg.Client({ connectionString: DST, ssl: ssl(DST) });
await src.connect(); await dst.connect();
const BATCH = Number(process.env.MIGRATE_BATCH) || 2000;

// ordem respeita as chaves estrangeiras; hm_replay fica de fora (os arquivos não vêm junto)
const TABLES = [
  ['hm_sites', 'id'], ['hm_page_groups', 'id'], ['hm_sessions', 'id'], ['hm_pageviews', 'id'], ['hm_events', 'id'],
];
const META_SKIP = /^(auth_|schema$|last_cleanup$|last_flush$)/;

console.log('preparando o destino…');
for (const s of SCHEMA) await dst.query(s);
await dst.query(`insert into hm_meta (k, v) values ('schema', $1) on conflict (k) do update set v = excluded.v`, [String(SCHEMA_VERSION)]);

const cols = async (c, t) => (await c.query(`select column_name, is_identity, is_generated from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position`, [t])).rows;
for (const [t, pk] of TABLES) {
  const [sc, dc] = [await cols(src, t), await cols(dst, t)];
  if (!sc.length) { console.log(`${t}: não existe na origem, pulando`); continue; }
  const common = dc.filter((d) => d.is_generated !== 'ALWAYS' && sc.some((s) => s.column_name === d.column_name)).map((d) => d.column_name);
  const identity = dc.some((d) => d.column_name === pk && d.is_identity === 'YES');
  const list = common.map((c) => `"${c}"`).join(', ');
  const total = Number((await src.query(`select count(*) n from ${t}`)).rows[0].n);
  let last = null, done = 0, inserted = 0;
  for (;;) {
    const { rows } = await src.query(`select ${list} from ${t} ${last == null ? '' : `where "${pk}" > $1`} order by "${pk}" limit ${BATCH}`, last == null ? [] : [last]);
    if (!rows.length) break;
    const r = await dst.query(`insert into ${t} (${list}) ${identity ? 'overriding system value' : ''}
      select ${list} from json_populate_recordset(null::${t}, $1::json) on conflict do nothing`, [JSON.stringify(rows)]);
    inserted += r.rowCount; done += rows.length; last = rows[rows.length - 1][pk];
    process.stdout.write(`\r${t}: ${done}/${total} lidas, ${inserted} novas`);
  }
  if (identity) await dst.query(`select setval(pg_get_serial_sequence('${t}', '${pk}'), greatest((select max("${pk}") from ${t}), 1))`);
  console.log(`\r${t}: ${done}/${total} lidas, ${inserted} novas${' '.repeat(10)}`);
}

// configurações guardadas em hm_meta (ex.: checklist pós-lançamento), sem senha nem marcações internas
const meta = (await src.query(`select k, v from hm_meta`)).rows.filter((r) => !META_SKIP.test(r.k));
for (const r of meta) await dst.query(`insert into hm_meta (k, v) values ($1, $2) on conflict (k) do nothing`, [r.k, r.v]);
console.log(`hm_meta: ${meta.length} chave(s)`);
// as gravações não vieram: nenhuma sessão copiada aponta para replay
await dst.query(`update hm_sessions set has_replay = false where has_replay and not exists (select 1 from hm_replay r where r.session_id = hm_sessions.id)`);
await src.end(); await dst.end();
console.log('pronto.');
