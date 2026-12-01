// Armazenamento em Netlify Blobs (memória nos testes):
//  - rastro-replay: gravações de sessão (rrweb, gzip)
//  - rastro-inbox:  lotes recebidos do script, aguardando ir para o banco
//  - rastro-meta:   configuração pública dos sites e marcações de tempo
const stores = new Map();
const denoEnv = (k) => globalThis.Deno?.env?.get?.(k);

// Supabase Storage (quando roda como Edge Function)
function supabaseStore(bucket) {
  const base = denoEnv('SUPABASE_URL') + '/storage/v1/object';
  const key = denoEnv('SUPABASE_SERVICE_ROLE_KEY');
  const h = (extra = {}) => ({ authorization: 'Bearer ' + key, apikey: key, ...extra });
  const enc = (k) => k.split('/').map(encodeURIComponent).join('/');
  return {
    set: async (k, v) => {
      const r = await fetch(`${base}/${bucket}/${enc(k)}`, { method: 'POST', headers: h({ 'content-type': 'application/octet-stream', 'x-upsert': 'true' }), body: v });
      if (!r.ok) throw new Error('storage set ' + r.status + ' ' + (await r.text()).slice(0, 200));
    },
    get: async (k, type) => {
      const r = await fetch(`${base}/${bucket}/${enc(k)}`, { headers: h() });
      if (r.status === 404 || r.status === 400) return null;
      if (!r.ok) throw new Error('storage get ' + r.status);
      return type === 'text' ? r.text() : new Uint8Array(await r.arrayBuffer());
    },
    delete: async (k) => supabaseStore(bucket).deleteMany([k]),
    deleteMany: async (keys) => {
      for (let i = 0; i < keys.length; i += 100) {
        const r = await fetch(`${base}/${bucket}`, { method: 'DELETE', headers: h({ 'content-type': 'application/json' }), body: JSON.stringify({ prefixes: keys.slice(i, i + 100) }) });
        if (!r.ok) throw new Error('storage delete ' + r.status + ' ' + (await r.text()).slice(0, 200));
      }
    },
    list: async () => [],
  };
}

// Disco do próprio servidor (Node, ex.: cPanel/Passenger): HM_BLOB_DIR/<store>/<chave>
// Chave = "site/sessão/arquivo": só letras, números, - _ . e /, sem "..", para não sair da pasta.
const SAFE_KEY = /^[\w.-]+(\/[\w.-]+)*$/;
function fsStore(dir, name) {
  const root = dir.replace(/\/+$/, '') + '/' + name;
  const path = (k) => { if (!SAFE_KEY.test(k) || k.split('/').includes('..')) throw new Error('chave inválida: ' + k); return root + '/' + k; };
  const fsp = () => import('node:fs/promises');
  const rmEmptyParents = async (fs, p) => {
    for (let d = p.slice(0, p.lastIndexOf('/')); d.length > root.length; d = d.slice(0, d.lastIndexOf('/'))) {
      try { await fs.rmdir(d); } catch { return; } // não vazia (ou já apagada): para
    }
  };
  const del = async (k) => {
    const fs = await fsp(); const p = path(k);
    try { await fs.unlink(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await rmEmptyParents(fs, p);
  };
  return {
    set: async (k, v) => {
      const fs = await fsp(); const p = path(k);
      await fs.mkdir(p.slice(0, p.lastIndexOf('/')), { recursive: true });
      const tmp = p + '.tmp-' + process.pid + '-' + Date.now();
      await fs.writeFile(tmp, typeof v === 'string' ? v : Buffer.from(v));
      await fs.rename(tmp, p); // troca atômica: quem lê nunca vê arquivo pela metade
    },
    get: async (k, type) => {
      const fs = await fsp();
      try { const b = await fs.readFile(path(k)); return type === 'text' ? b.toString('utf8') : b; }
      catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    delete: del,
    deleteMany: async (keys) => { for (const k of keys) await del(k); },
    list: async (prefix = '') => {
      const fs = await fsp();
      try { return (await fs.readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && !e.name.includes('.tmp-'))
        .map((e) => (e.parentPath ?? e.path).slice(root.length + 1).concat('/', e.name).replace(/^\//, '')).filter((k) => k.startsWith(prefix)).sort(); }
      catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    },
  };
}

function store(name) {
  if (stores.has(name)) return stores.get(name);
  let s;
  const blobDir = !globalThis.Deno && globalThis.process?.env?.HM_BLOB_DIR;
  if (blobDir) {
    s = fsStore(blobDir, name);
  } else if (globalThis.Deno && denoEnv('SUPABASE_URL')) {
    s = supabaseStore(name);
  } else if (globalThis.__HM_TEST_BLOBS) {
    const root = globalThis.__HM_TEST_BLOBS;
    if (!root.has(name)) root.set(name, new Map());
    const m = root.get(name);
    s = {
      set: async (k, v) => { m.set(k, typeof v === 'string' ? v : Buffer.from(v)); },
      get: async (k, type) => { if (!m.has(k)) return null; const v = m.get(k); return type === 'text' ? String(v) : Buffer.from(v); },
      delete: async (k) => { m.delete(k); },
      list: async (prefix = '') => [...m.keys()].filter((k) => k.startsWith(prefix)).sort(),
    };
  } else {
    let real = null;
    const get = async () => {
      if (!real) {
        const { getStore } = await import('@netlify/blobs');
        real = getStore({ name, consistency: name === 'rastro-replay' ? 'eventual' : 'strong' });
      }
      return real;
    };
    s = {
      set: async (k, v) => (await get()).set(k, typeof v === 'string' ? v : new Blob([v])),
      get: async (k, type) => {
        const st = await get();
        if (type === 'text') return st.get(k, { type: 'text' });
        const ab = await st.get(k, { type: 'arrayBuffer' });
        return ab ? Buffer.from(ab) : null;
      },
      delete: async (k) => (await get()).delete(k),
      list: async (prefix = '') => {
        const r = await (await get()).list(prefix ? { prefix } : {});
        return r.blobs.map((b) => b.key).sort();
      },
    };
  }
  stores.set(name, s);
  return s;
}

export const replay = () => store('rastro-replay');
export const inbox = () => store('rastro-inbox');
export const meta = () => store('rastro-meta');

export async function getJSON(st, key, dflt = null) {
  try { const t = await st.get(key, 'text'); return t ? JSON.parse(t) : dflt; } catch { return dflt; }
}
export async function putJSON(st, key, val) { return st.set(key, JSON.stringify(val)); }
