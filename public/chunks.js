// Baixa e descompacta os pedaços de gravação (rrweb) do painel (com login)
import { api } from './app.js';
import { readChunk, mergeEvents } from './player.js';

const cache = new Map();
export async function loadChunk(key, enc) {
  if (cache.has(key)) return cache.get(key);
  const p = api('chunk', { key }, { raw: true }).then((r) => readChunk(r, enc));
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}
export async function loadEvents(chunks) {
  const parts = await Promise.all(chunks.map((c) => loadChunk(c.key, c.enc).catch(() => [])));
  return mergeEvents(parts);
}
