// Rastro — página do link compartilhado (sem login): share.html#<token>
import { esc, mountPlayer, readChunk, mergeEvents } from './player.js';

const API = (window.RASTRO_API || '/api').replace(/\/+$/, '');
const app = document.getElementById('app');
const token = decodeURIComponent(location.hash.slice(1));
const fail = (t, m) => { app.innerHTML = `<div class="msg"><h2>${esc(t)}</h2>${esc(m)}</div>`; };
const fmtDur = (ms) => { const s = Math.round((ms || 0) / 1000); return s < 60 ? s + 's' : Math.floor(s / 60) + 'min ' + String(s % 60).padStart(2, '0') + 's'; };
const fmtDate = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const DEV = { desktop: 'Computador', mobile: 'Celular', tablet: 'Tablet' };

async function main() {
  if (!token) return fail('Link incompleto', 'Copie o link inteiro de novo (ele termina depois do #).');
  const r = await fetch(`${API}/shared?t=${encodeURIComponent(token)}`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) return fail(r.status === 410 ? 'Link vencido ou inválido' : 'Não deu para abrir', (d.error || 'Erro ' + r.status) + '. Peça um link novo para quem compartilhou.');
  const s = d.session;
  const sites = d.chain.length > 1 ? d.chain.map((c) => c.site_name).join(' → ') : s.site_name;
  document.title = `Sessão de ${fmtDate(s.started_at)} · Rastro`;
  app.innerHTML = `
    <div class="top"><i></i> Rastro · gravação compartilhada, vale até ${esc(fmtDate(d.exp))}</div>
    <h1>${esc(sites)}: sessão de ${esc(fmtDate(s.started_at))}</h1>
    <p class="sub">${esc(DEV[s.device] || s.device || '')}, ${esc(s.browser || '')} no ${esc(s.os || '')}, tela ${s.screen_w}×${s.screen_h}. ${fmtDur(s.duration_ms)}${s.conv ? '. ' + esc(s.goal_label || 'Converteu') : ''}.</p>
    <div class="grid"><div id="p" class="player-box">Carregando gravação…</div>
      <aside class="side"><h2>Páginas</h2><ol class="pages" id="pages"></ol></aside></div>
    <footer>Campos de formulário aparecem mascarados nas gravações.</footer>`;
  const box = document.getElementById('p');
  if (!d.chunks.length) { box.textContent = 'Esta sessão não tem gravação.'; return; }
  const parts = await Promise.all(d.chunks.map((c) =>
    fetch(`${API}/shared/chunk?t=${encodeURIComponent(token)}&key=${encodeURIComponent(c.key)}`).then((x) => (x.ok ? readChunk(x, c.enc) : [])).catch(() => [])));
  const events = mergeEvents(parts);
  if (!events.some((e) => e.type === 2)) { box.textContent = 'A gravação desta sessão ficou incompleta.'; return; }
  const list = document.getElementById('pages');
  let items = [];
  const pl = mountPlayer(box, {
    events, pageviews: d.pageviews, maxH: innerHeight - 200,
    onTime: (now) => { let cur = -1; pl?.marks.forEach((m, i) => { if (m.ts <= now + 60) cur = i; }); items.forEach((li, i) => li.classList.toggle('now', i === cur)); },
  });
  list.innerHTML = pl.marks.map((m) => `<li><b>${esc(m.title || m.path)}</b><span>${esc(m.host + m.path)}</span></li>`).join('');
  items = [...list.children];
  items.forEach((li, i) => (li.onclick = () => pl.seekMark(pl.marks[i])));
}
main().catch((e) => fail('Não deu para abrir', e.message));
