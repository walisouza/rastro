// Armazenamento em disco (HM_BLOB_DIR): grava, lê, lista, apaga e não deixa sair da pasta
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'rastro-blobs-'));
process.env.HM_BLOB_DIR = dir;
const { replay } = await import('../lib/store.mjs');
let fails = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FALHA') + ' ' + m); if (!c) fails++; };
const st = replay();

await st.set('site-1/sess-1/100-0-aa', Buffer.from([1, 2, 3]));
await st.set('site-1/sess-1/101-1-bb', 'texto');
await st.set('site-1/sess-2/102-0-cc', Buffer.from([9]));
const b = await st.get('site-1/sess-1/100-0-aa');
ok(b && b.length === 3 && b[2] === 3, 'grava e lê binário');
ok(await st.get('site-1/sess-1/101-1-bb', 'text') === 'texto', 'lê como texto');
ok(await st.get('site-1/nao/existe') === null, 'chave inexistente = null');
ok((await st.list('site-1/sess-1/')).length === 2, 'lista por prefixo');
await st.set('site-1/sess-1/100-0-aa', Buffer.from([7]));
ok((await st.get('site-1/sess-1/100-0-aa'))[0] === 7, 'sobrescreve');
ok(!(await readdir(join(dir, 'rastro-replay/site-1/sess-1'))).some((f) => f.includes('.tmp-')), 'sem arquivo temporário sobrando');

await st.deleteMany(['site-1/sess-1/100-0-aa', 'site-1/sess-1/101-1-bb', 'site-1/sess-1/ja-apagado']);
ok(await st.get('site-1/sess-1/101-1-bb') === null, 'apaga vários (e ignora o que já não existe)');
ok(!(await readdir(join(dir, 'rastro-replay/site-1'))).includes('sess-1'), 'pasta vazia da sessão é removida');
ok(await st.get('site-1/sess-2/102-0-cc') !== null, 'não mexe nas outras sessões');

for (const bad of ['../fora', 'a/../../fora', '/abs', 'a//b', 'a/b c', '']) {
  let threw = false; try { await st.set(bad, 'x'); } catch { threw = true; }
  ok(threw, `recusa chave perigosa: ${JSON.stringify(bad)}`);
}

await rm(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} falha(s)` : '\ntudo certo');
process.exit(fails ? 1 : 0);
