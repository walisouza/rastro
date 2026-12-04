// Rastro — reprodução de sessão (rrweb-player) com linha do tempo de eventos
import { api, esc, fmtDur, fmtClock, fmtDate, devIcon, devName, go, $, $$, icon, toast } from './app.js';
import { loadEvents } from './chunks.js';

function isGoalHref(m, goal) {
  if (!m || !m.href) return false;
  const pats = String(goal || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return pats.length ? pats.some((p) => m.href.toLowerCase().includes(p)) : m.out === '1';
}

const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return ''; } };

// Páginas da gravação: cada página começa num Meta (4) seguido do retrato completo (2). Liga cada uma à
// página vista (pageview) que começou logo antes, para mostrar título e endereço no player.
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

export async function renderReplay(el, alive, id) {
  const d = await api('session', { id });
  if (!alive()) return;
  const s = d.session;
  // jornada entre sites: por padrão toca as sessões ligadas em sequência; "só este site" volta ao normal
  const chain = d.chain || [];
  const onlyHere = chain.length > 1 && sessionStorage.getItem('rastro_only_site') === '1';
  if (onlyHere) for (const k of ['pageviews', 'events', 'chunks']) d[k] = d[k].filter((x) => !x.sid || x.sid === id);
  const siteOf = Object.fromEntries(chain.map((c) => [c.id, c.site_name]));
  const siteIdOf = Object.fromEntries(chain.map((c) => [c.id, c.site_id]));
  let list = [];
  try { list = JSON.parse(sessionStorage.getItem('rastro_list') || '[]'); } catch {}
  const pos = list.indexOf(id);
  const prev = pos > 0 ? list[pos - 1] : null, next = pos > -1 && pos < list.length - 1 ? list[pos + 1] : null;
  const src = s.utm_source || (s.referrer ? s.referrer.replace(/^https?:\/\/(www\.)?/, '').split('/')[0] : 'Direto');

  el.innerHTML = `
    <div class="page-head">
      <div><a class="btn ghost sm" href="#/sessions" style="margin-left:-10px">${icon('back')} Sessões</a>
        <h1 style="margin-top:6px">Sessão de ${fmtDate(s.started_at).toLowerCase()}</h1>
        <p>${devIcon(s.device)} ${devName(s.device)}, ${esc(s.browser || '')} no ${esc(s.os || '')}, tela ${s.screen_w}×${s.screen_h}. ${fmtDur(s.duration_ms)} e ${s.pageviews} página${s.pageviews > 1 ? 's' : ''}.</p></div>
      <div style="display:flex;gap:8px">
        <button class="btn" id="prev" ${prev ? '' : 'disabled'}>Anterior</button>
        <button class="btn" id="next" ${next ? '' : 'disabled'}>Próxima</button>
      </div>
    </div>
    <div class="replay-layout">
      <div><div class="player-box" id="player"><span class="spin"></span>&nbsp; Carregando gravação…</div></div>
      <aside>
        <section class="panel" style="margin-bottom:12px">
          <dl class="meta-grid">
            <dt>Origem</dt><dd title="${esc(s.referrer || '')}">${esc(src)}${s.utm_campaign ? ' / ' + esc(s.utm_campaign) : ''}</dd>
            <dt>Entrada</dt><dd title="${esc(s.landing_path || '')}">${esc(s.landing_path || '—')}</dd>
            <dt>Saída</dt><dd title="${esc(s.exit_path || '')}">${esc(s.exit_path || '—')}</dd>
            <dt>Visitante</dt><dd>${s.is_new ? 'Novo' : 'Recorrente'} <a href="#/sessions?visitor=${encodeURIComponent(s.visitor_id || '')}" class="small">outras sessões</a></dd>
            <dt>Idioma</dt><dd>${esc(s.lang || '—')}, ${esc(s.tz || '')}</dd>
            <dt>Conversão</dt><dd>${s.conv ? `<span class="badge good">${esc(s.goal_label || 'converteu')}</span>` : '<span class="muted">não converteu</span>'}</dd>
            <dt>Sinais</dt><dd>${s.rage_clicks ? `<span class="badge bad">${s.rage_clicks} rage</span> ` : ''}${s.dead_clicks ? `<span class="badge warn">${s.dead_clicks} sem resposta</span> ` : ''}${s.errors ? `<span class="badge bad">${s.errors} erro${s.errors > 1 ? 's' : ''}</span>` : ''}${!s.rage_clicks && !s.dead_clicks && !s.errors ? '<span class="muted">nenhum</span>' : ''}</dd>
          </dl>
        </section>
        ${chain.length > 1 ? `<section class="panel chain" style="margin-bottom:12px">
          <div class="panel-head"><h2>Jornada entre sites</h2></div>
          <ol class="chain-list">${chain.map((c) => `<li class="${c.id === id ? 'on' : ''}">
            ${c.id === id ? `<b>${esc(c.site_name)}</b>` : `<a href="#/session/${c.id}">${esc(c.site_name)}</a>`}
            <span class="muted small">${fmtDate(c.started_at).toLowerCase()}, entrou em ${esc(c.landing_path || '—')}${c.has_replay ? '' : ', sem gravação'}</span></li>`).join('')}</ol>
          <label class="toggle small"><input type="checkbox" id="only-site" ${onlyHere ? 'checked' : ''}> Tocar só este site</label>
        </section>` : ''}
        <section class="panel">
          <div class="panel-head"><h2>Linha do tempo</h2><label class="toggle small"><input type="checkbox" id="only-sig"> Só problemas</label></div>
          <div class="timeline" id="tl"></div>
        </section>
        <div style="margin-top:12px;text-align:right"><button class="btn sm ghost danger admin-only" id="del">${icon('trash')} Excluir sessão</button></div>
      </aside>
    </div>`;
  const nav = (x) => x && go('#/session/' + x);
  $('#prev').onclick = () => nav(prev);
  if ($('#only-site')) $('#only-site').onchange = (e) => { sessionStorage.setItem('rastro_only_site', e.target.checked ? '1' : '0'); renderReplay(el, alive, id); };
  $('#next').onclick = () => nav(next);
  $('#del').onclick = async () => {
    if (!confirm('Excluir esta sessão e a gravação dela?')) return;
    await api('session/' + id, {}, { method: 'DELETE' });
    toast('Sessão excluída'); go('#/sessions');
  };

  // linha do tempo
  const t0 = new Date(s.started_at).getTime();
  const items = [
    ...d.pageviews.map((p) => ({ k: 'pv', id: p.id, site: siteIdOf[p.sid] || s.site_id, ts: new Date(p.ts).getTime(), a: p.title || p.path, b: (chain.length > 1 && !onlyHere && siteOf[p.sid] ? siteOf[p.sid] + ': ' : '') + p.path + ' / ' + fmtDur(p.duration_ms) + (p.doc_h ? ', rolou ' + Math.min(100, Math.round((Math.max(p.max_scroll_px, p.vh || 0) / p.doc_h) * 100)) + '%' : ''), path: p.path })),
    ...d.events.map((e) => {
      const href = e.meta?.href || '';
      const isGoal = e.type === 'click' && href && isGoalHref(e.meta, s.goal);
      let host = ''; try { host = href ? new URL(href).hostname.replace(/^www\./, '') : ''; } catch {}
      return {
        k: isGoal ? 'goal' : e.type, ts: new Date(e.ts).getTime(),
        a: isGoal ? (s.goal_label || 'Conversão') + (e.txt ? ': ' + e.txt : '') : { click: 'Clique', rage: 'Rage click', dead: 'Clique sem resposta', error: 'Erro JS' }[e.type] + (e.txt && e.type !== 'error' ? ': ' + e.txt : ''),
        b: e.type === 'error' ? e.txt : href && e.meta?.out === '1' ? 'Foi para ' + host : '',
      };
    }),
  ].sort((a, b) => a.ts - b.ts);
  let startTs = t0;
  const drawTl = () => {
    const only = $('#only-sig').checked;
    $('#tl').innerHTML = items.filter((it) => !only || ['rage', 'dead', 'error', 'pv', 'goal'].includes(it.k)).map((it, i) => `
      <div class="tl-item ${it.k === 'pv' ? 'pv-item' : ''}" data-ts="${it.ts}" ${it.k === 'pv' ? `data-pv="${esc(it.id)}"` : ''}>
        <span class="t">${fmtClock(it.ts - startTs)}</span><span class="d ${it.k}"></span>
        <div class="x"><div title="${esc(it.a)}">${esc(it.a)}</div>${it.b ? `<div class="muted small" title="${esc(it.b)}">${esc(it.b)}</div>` : ''}
        ${it.k === 'pv' ? `<a class="small" href="#/heatmap?page=${encodeURIComponent(it.path)}&device=${s.device}${it.site ? '&site=' + it.site : ''}" data-stop>Ver mapa de calor</a>` : ''}</div>
      </div>`).join('') || '<div class="muted small">Sem eventos.</div>';
    $$('.tl-item', $('#tl')).forEach((x) => (x.onclick = (e) => { if (e.target.closest('[data-stop]')) return; x.dataset.pv ? seekPage(x.dataset.pv) : seek(+x.dataset.ts); }));
  };
  $('#only-sig').onchange = drawTl;
  drawTl();

  // player
  let player = null, marks = [];
  const seek = (ts) => { if (player) { player.goto(Math.max(0, ts - startTs - 800), true); } };
  const seekMark = (m) => { if (player && m) player.goto(Math.max(0, m.ts - startTs + 50), true); };
  const seekPage = (pvId) => { const m = marks.find((x) => x.pv?.id === pvId); m ? seekMark(m) : seek(+($(`.tl-item[data-pv="${pvId}"]`)?.dataset.ts || startTs)); };
  const box = $('#player');
  if (!d.chunks.length) {
    box.innerHTML = '<div class="empty" style="color:#aab0c2"><h2 style="color:#fff">Sessão sem gravação</h2>Esta sessão ficou fora da amostra de gravação ou foi gravada antes da instalação completa. Os eventos ao lado continuam válidos.</div>';
    return;
  }
  let events;
  try { events = await loadEvents(d.chunks); } catch (e) { box.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  if (!alive()) return;
  if (!events.some((e) => e.type === 2)) {
    box.innerHTML = '<div class="empty" style="color:#aab0c2"><h2 style="color:#fff">Gravação incompleta</h2>O início da gravação não chegou ao servidor (o visitante provavelmente fechou a página muito rápido).</div>';
    return;
  }
  startTs = events[0].timestamp;
  drawTl();
  marks = pageMarks(events, d.pageviews);
  const tagged = withPageTags(events, marks);
  // barra de endereço: página atual, anterior/próxima e aviso quando a página troca
  box.classList.add('with-bar');
  box.innerHTML = `${marks.length > 1 ? `<div class="pg-bar" id="pg-bar">
      <button class="pg-btn" id="pg-prev" title="Página anterior" aria-label="Página anterior">‹</button>
      <span class="pg-n" id="pg-n"></span><span class="pg-url" id="pg-url"></span>
      <button class="pg-btn" id="pg-next" title="Próxima página" aria-label="Próxima página">›</button></div>` : ''}
    <div id="rr"></div><div class="pg-flash" id="pg-flash" hidden></div>`;
  const target = $('#rr', box);
  const w = box.clientWidth - 24;
  const h = Math.max(320, Math.min(innerHeight - 280, w * 0.62)) - (marks.length > 1 ? 44 : 0);
  player = new window.RV.Player({
    target,
    props: { events: tagged.events, tags: tagged.tags, width: w, height: h, autoPlay: true, skipInactive: true, showController: true, speedOption: [1, 2, 4, 8], mouseTail: { strokeStyle: '#ffd23f', lineWidth: 2 }, UNSAFE_replayCanvas: false },
  });
  let curPage = -1, flashT = 0;
  const showPage = (i, flash) => {
    if (i === curPage || !marks.length) return;
    const m = marks[i], before = curPage;
    curPage = i;
    if (marks.length < 2) return;
    $('#pg-n', box).textContent = `Página ${m.n} de ${marks.length}`;
    $('#pg-url', box).innerHTML = `<b>${esc(m.title || m.path)}</b> <span>${esc(m.host + m.path)}</span>`;
    $('#pg-url', box).title = m.href;
    $('#pg-prev', box).disabled = i === 0;
    $('#pg-next', box).disabled = i === marks.length - 1;
    if (flash && before > -1) {
      const f = $('#pg-flash', box);
      f.innerHTML = `${m.cross ? 'Foi para outro site' : 'Trocou de página'} → <b>${esc(m.title || m.path)}</b>${m.cross ? ' <span>' + esc(m.host) + '</span>' : ''}`;
      f.hidden = false; f.classList.remove('out');
      clearTimeout(flashT); flashT = setTimeout(() => f.classList.add('out'), 1800);
    }
  };
  if (marks.length > 1) {
    $('#pg-prev', box).onclick = () => curPage > 0 && seekMark(marks[curPage - 1]);
    $('#pg-next', box).onclick = () => curPage < marks.length - 1 && seekMark(marks[curPage + 1]);
  }
  showPage(0, false);
  // destaca o item atual da linha do tempo
  let last = null;
  player.addEventListener('ui-update-current-time', (e) => {
    if (!document.body.contains(box)) { try { player.pause(); } catch {} return; }
    const now = startTs + (e.payload || 0);
    let cur = null;
    for (const x of $$('.tl-item', $('#tl'))) { if (+x.dataset.ts <= now + 300) cur = x; else break; }
    if (cur !== last) { last?.classList.remove('now'); cur?.classList.add('now'); last = cur; }
    let pi = 0;
    for (let i = 0; i < marks.length; i++) if (marks[i].ts <= now + 60) pi = i;
    showPage(pi, true);
  });
}
