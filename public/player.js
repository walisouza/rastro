// Rastro — player de sessão (rrweb-player) com várias páginas: barra com a página atual, marca de cada troca na
// barra de progresso e aviso quando a página muda. Sem dependências do painel: é usado no painel (replay.js),
// na página de link compartilhado (share.html) e dentro do arquivo baixado (Baixar gravação), que inclui
// este código como está. Precisa de window.RV.Player (vendor/vendor.js) e do CSS vendor/player.css.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };

export const PLAYER_CSS = `
:where(.player-box) { background: #070708; border: 1px solid rgba(255,255,255,.08); border-radius: 18px; padding: 12px; min-height: 420px; display: flex; align-items: center; justify-content: center; color: #aab0c2; }
.player-box .rr-player { box-shadow: none; background: transparent; border-radius: 8px; }
.player-box .rr-controller { background: #141416 !important; border-radius: 0 0 8px 8px; }
.player-box .rr-timeline__time, .player-box .rr-controller__btns button { color: #e8eaf0 !important; }
.player-box .rr-controller__btns button svg { fill: #e8eaf0; }
.player-box .rr-controller__btns button.active { background: #f5ee9e !important; color: #0b0b0c !important; }
.player-box .rr-progress { background: #27272b !important; }
.player-box .rr-progress__step { background: #f5ee9e !important; }
.player-box .rr-progress__handler { background: #f7f4e4 !important; }
.player-box .switch input[type="checkbox"]:checked + label:before { background: #f5ee9e !important; }
.player-box .switch label:after { background: #f7f4e4 !important; }
.player-box .rr-progress div[title] { width: 3px !important; height: 14px !important; top: 50% !important; border-radius: 2px; z-index: 2; box-shadow: 0 0 0 1px #070708; }
.player-box.with-bar { flex-direction: column; align-items: stretch; justify-content: flex-start; position: relative; }
.pg-bar { display: flex; align-items: center; gap: 10px; height: 36px; margin-bottom: 8px; padding: 0 6px; background: #141416; border-radius: 8px; color: #e8eaf0; font-size: 13px; min-width: 0; }
.pg-btn { flex: none; width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: #e8eaf0; font-size: 20px; line-height: 1; cursor: pointer; }
.pg-btn:hover:not(:disabled) { background: #27272b; }
.pg-btn:disabled { opacity: .3; cursor: default; }
.pg-n { flex: none; color: #f5ee9e; font-weight: 600; font-variant-numeric: tabular-nums; }
.pg-url { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-url span { color: #8a8f9c; margin-left: 6px; }
.pg-flash { position: absolute; top: 56px; left: 50%; transform: translateX(-50%); max-width: 80%; padding: 8px 16px; border-radius: 999px; background: rgba(11, 11, 12, .88); color: #fff; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 6px 24px rgba(0,0,0,.4); pointer-events: none; z-index: 5; transition: opacity .4s; }
.pg-flash b { color: #f5ee9e; }
.pg-flash span { color: #7ad7f0; margin-left: 4px; }
.pg-flash.out { opacity: 0; }
`;
export function ensureCss(doc = document) {
  if (doc.getElementById('rastro-player-css')) return;
  const st = doc.createElement('style'); st.id = 'rastro-player-css'; st.textContent = PLAYER_CSS;
  doc.head.appendChild(st);
}

// ---------------------------------------------------------------- pedaços de gravação
export async function readChunk(res, enc) {
  let text;
  if (enc === 'gz') {
    if (!('DecompressionStream' in window)) throw new Error('Este navegador não descompacta gzip. Use Chrome, Edge, Firefox ou Safari atualizados.');
    text = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  } else text = await res.text();
  return JSON.parse(text);
}
export function mergeEvents(parts) {
  const events = parts.flat().filter((e) => e && typeof e.timestamp === 'number');
  events.sort((a, b) => a.timestamp - b.timestamp);
  // o replay precisa começar num Meta (4) seguido de FullSnapshot (2)
  const first = events.findIndex((e) => e.type === 4);
  return first > 0 ? events.slice(first) : events;
}

// ---------------------------------------------------------------- páginas
// Cada página começa num Meta (4) seguido do retrato completo (2). Liga cada uma à página vista (pageview)
// que começou logo antes, para mostrar título e endereço no player.
export function pageMarks(events, pageviews) {
  const pvs = [...pageviews].map((p) => ({ ...p, t: new Date(p.ts).getTime() })).sort((a, b) => a.t - b.t);
  const marks = [];
  for (const e of events) {
    if (e.type !== 4) continue;
    let pv = null;
    for (const p of pvs) { if (p.t <= e.timestamp + 2000) pv = p; else break; }
    const href = e.data?.href || pv?.url || '';
    const key = pv ? pv.id : href;
    if (marks.length && marks[marks.length - 1].key === key) continue; // novo retrato da mesma página
    marks.push({ key, ts: e.timestamp, pv, href, host: hostOf(href), path: pv?.path || (() => { try { return new URL(href).pathname; } catch { return href; } })(), title: pv?.title || '' });
  }
  marks.forEach((m, i) => { m.n = i + 1; m.cross = i > 0 && m.host !== marks[i - 1].host; });
  return marks;
}

// Marca cada troca de página na barra de progresso do rrweb-player (eventos Custom = 5, logo depois do retrato)
export function withPageTags(events, marks) {
  if (marks.length < 2) return { events, tags: {} };
  const out = events.slice(), tags = {};
  for (const m of marks.slice().reverse()) {
    const tag = `Página ${m.n}: ${m.title || m.path}${m.cross ? ' (' + m.host + ')' : ''}`;
    tags[tag] = m.cross ? '#7ad7f0' : '#ffffff';
    let i = out.findIndex((e) => e.timestamp >= m.ts && e.type === 4);
    if (i < 0) continue;
    const snap = out.findIndex((e, j) => j > i && e.type === 2);
    if (snap > -1) i = snap;
    out.splice(i + 1, 0, { type: 5, timestamp: out[i].timestamp, data: { tag, payload: { page: m.n } } });
  }
  return { events: out, tags };
}

// ---------------------------------------------------------------- player
// Monta o player dentro de box (que recebe a classe player-box). onTime(agora em ms) a cada atualização.
export function mountPlayer(box, { events, pageviews = [], onTime, maxH = innerHeight - 280, autoPlay = true }) {
  ensureCss(box.ownerDocument);
  const startTs = events[0].timestamp;
  const marks = pageMarks(events, pageviews);
  const tagged = withPageTags(events, marks);
  const multi = marks.length > 1;
  const q = (sel) => box.querySelector(sel);
  box.classList.add('player-box', 'with-bar');
  box.innerHTML = `${multi ? `<div class="pg-bar">
      <button class="pg-btn pg-prev" title="Página anterior" aria-label="Página anterior">‹</button>
      <span class="pg-n"></span><span class="pg-url"></span>
      <button class="pg-btn pg-next" title="Próxima página" aria-label="Próxima página">›</button></div>` : ''}
    <div class="rr-target"></div><div class="pg-flash" hidden></div>`;
  const w = box.clientWidth - 24;
  const h = Math.max(320, Math.min(maxH, w * 0.62)) - (multi ? 44 : 0);
  const player = new window.RV.Player({
    target: q('.rr-target'),
    props: { events: tagged.events, tags: tagged.tags, width: w, height: h, autoPlay, skipInactive: true, showController: true, speedOption: [1, 2, 4, 8], mouseTail: { strokeStyle: '#ffd23f', lineWidth: 2 }, UNSAFE_replayCanvas: false },
  });
  const seekMark = (m) => { if (m) player.goto(Math.max(0, m.ts - startTs + 50), true); };
  const seekTs = (ts) => player.goto(Math.max(0, ts - startTs - 800), true);
  let curPage = -1, flashT = 0;
  const showPage = (i, flash) => {
    if (i === curPage || !marks.length) return;
    const m = marks[i], before = curPage;
    curPage = i;
    if (!multi) return;
    q('.pg-n').textContent = `Página ${m.n} de ${marks.length}`;
    q('.pg-url').innerHTML = `<b>${esc(m.title || m.path)}</b> <span>${esc(m.host + m.path)}</span>`;
    q('.pg-url').title = m.href;
    q('.pg-prev').disabled = i === 0;
    q('.pg-next').disabled = i === marks.length - 1;
    if (flash && before > -1) {
      const f = q('.pg-flash');
      f.innerHTML = `${m.cross ? 'Foi para outro site' : 'Trocou de página'} → <b>${esc(m.title || m.path)}</b>${m.cross ? ' <span>' + esc(m.host) + '</span>' : ''}`;
      f.hidden = false; f.classList.remove('out');
      clearTimeout(flashT); flashT = setTimeout(() => f.classList.add('out'), 1800);
    }
  };
  if (multi) {
    q('.pg-prev').onclick = () => curPage > 0 && seekMark(marks[curPage - 1]);
    q('.pg-next').onclick = () => curPage < marks.length - 1 && seekMark(marks[curPage + 1]);
  }
  showPage(0, false);
  player.addEventListener('ui-update-current-time', (e) => {
    if (!box.isConnected) { try { player.pause(); } catch {} return; }
    const now = startTs + (e.payload || 0);
    let pi = 0;
    for (let i = 0; i < marks.length; i++) if (marks[i].ts <= now + 60) pi = i;
    showPage(pi, true);
    onTime?.(now);
  });
  return { player, marks, startTs, seekMark, seekTs, seekPage: (pvId) => seekMark(marks.find((x) => x.pv?.id === pvId)) };
}

// Arquivo HTML que toca a gravação sozinho (sem internet e sem login): vendor.js + este módulo + os dados.
export function standaloneHtml({ title, info, events, pageviews, vendorJs, playerCss, playerSrc }) {
  const safe = (x) => JSON.stringify(x).replace(/</g, '\\u003c');
  const src = playerSrc.replace(/<\/script/gi, '<\\/script');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)}</title>
<style>${playerCss.replace(/<\/style/gi, '<\\/style')}
body { margin: 0; background: #0a0a0b; color: #e8eaf0; font: 14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
main { max-width: 1180px; margin: 0 auto; padding: 24px 16px 40px; }
h1 { font-size: 22px; margin: 0 0 4px; } p { margin: 0 0 16px; color: #8a8f9c; }
footer { margin-top: 14px; color: #5f6470; font-size: 12px; }</style></head>
<body><main><h1>${esc(title)}</h1><p>${esc(info)}</p><div id="p"></div>
<footer>Gravação do Rastro. Campos de formulário aparecem mascarados.</footer></main>
<script>${vendorJs.replace(/<\/script/gi, '<\\/script')}</script>
<script type="application/json" id="rastro-data">${safe({ events, pageviews })}</script>
<script type="module">${src}
const D = JSON.parse(document.getElementById('rastro-data').textContent);
mountPlayer(document.getElementById('p'), { events: D.events, pageviews: D.pageviews, maxH: innerHeight - 160 });
</script></body></html>`;
}
