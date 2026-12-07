// Rastro — reprodução de sessão (rrweb-player) com linha do tempo de eventos
import { api, esc, fmtDur, fmtClock, fmtDate, devIcon, devName, go, $, $$, icon, toast } from './app.js';
import { loadEvents } from './chunks.js';
import { mountPlayer, ensureCss, standaloneHtml, PLAYER_CSS } from './player.js';

ensureCss();

function isGoalHref(m, goal) {
  if (!m || !m.href) return false;
  const pats = String(goal || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  return pats.length ? pats.some((p) => m.href.toLowerCase().includes(p)) : m.out === '1';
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
      <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
        <button class="btn" id="dl" disabled title="Baixa um arquivo .html que toca a gravação sozinho, sem login">${icon('download')} Baixar</button>
        <button class="btn admin-only" id="share-btn" title="Cria um link que abre só esta gravação, sem login">${icon('copy')} Compartilhar</button>
        <button class="btn" id="prev" ${prev ? '' : 'disabled'}>Anterior</button>
        <button class="btn" id="next" ${next ? '' : 'disabled'}>Próxima</button>
      </div>
    </div>
    <div class="replay-layout">
      <div><div class="player-box" id="player"><span class="spin"></span>&nbsp; Carregando gravação…</div></div>
      <aside>
        <section class="panel share-panel" id="share" hidden style="margin-bottom:12px">
          <div class="panel-head"><h2>Compartilhar gravação</h2></div>
          <p class="muted small" style="margin:0 0 10px">Quem tiver o link assiste a esta gravação${chain.length > 1 ? ' (com a jornada entre sites)' : ''} sem precisar de login. Não mostra visitante, origem nem campanha.</p>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <select class="sel" id="share-days" style="width:auto"><option value="1">Vale 1 dia</option><option value="7" selected>Vale 7 dias</option><option value="30">Vale 30 dias</option></select>
            <button class="btn primary" id="share-make">Criar link</button>
          </div>
          <div id="share-out" hidden style="margin-top:10px">
            <input class="inp" id="share-url" readonly style="width:100%">
            <div style="display:flex;gap:8px;justify-content:space-between;align-items:center;margin-top:8px">
              <span class="muted small" id="share-exp"></span><button class="btn sm" id="share-copy">${icon('copy')} Copiar link</button>
            </div>
          </div>
        </section>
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
  $('#share-btn').onclick = () => { const p = $('#share'); p.hidden = !p.hidden; if (!p.hidden) p.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  $('#share-make').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('share', { id, days: $('#share-days').value });
      const link = new URL('share.html', location.href.split('#')[0]).href + '#' + r.token;
      $('#share-url').value = link;
      $('#share-exp').textContent = 'Vale até ' + new Date(r.exp).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      $('#share-out').hidden = false;
      $('#share-url').select();
    } catch (er) { toast(er.message); }
    e.target.disabled = false;
  };
  $('#share-copy').onclick = async () => {
    const v = $('#share-url').value;
    try { await navigator.clipboard.writeText(v); } catch { $('#share-url').select(); document.execCommand('copy'); }
    toast('Link copiado');
  };
  let loaded = null;
  $('#dl').onclick = async (e) => {
    if (!loaded) return;
    e.target.disabled = true;
    try {
      const get = (p) => fetch(new URL(p, location.href.split('#')[0])).then((r) => { if (!r.ok) throw new Error('não baixou ' + p); return r.text(); });
      const [vendorJs, rrCss, playerSrc] = await Promise.all([get('vendor/vendor.js'), get('vendor/player.css'), get('player.js')]);
      const sites = chain.length > 1 && !onlyHere ? chain.map((c) => c.site_name).join(' → ') : (s.site_name || '');
      const title = `Sessão de ${fmtDate(s.started_at).toLowerCase()}${sites ? ' — ' + sites : ''}`;
      const info = `${devName(s.device)}, ${s.browser || ''} no ${s.os || ''}, tela ${s.screen_w}×${s.screen_h}. ${fmtDur(s.duration_ms)} e ${s.pageviews} página${s.pageviews > 1 ? 's' : ''}.`;
      const html = standaloneHtml({ title, info, events: loaded, pageviews: d.pageviews, vendorJs, playerCss: rrCss + PLAYER_CSS, playerSrc });
      const a = document.createElement('a');
      const t = new Date(s.started_at);
      const p2 = (n) => String(n).padStart(2, '0');
      a.download = `rastro-sessao-${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}-${p2(t.getHours())}${p2(t.getMinutes())}.html`;
      a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast('Gravação baixada');
    } catch (er) { toast(er.message); }
    e.target.disabled = false;
  };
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
        ${it.k === 'pv' ? `<a class="small" href="#/heatmap?page=${encodeURIComponent(it.path)}&device=${encodeURIComponent(s.device || '')}${it.site ? '&site=' + encodeURIComponent(it.site) : ''}" data-stop>Ver mapa de calor</a>` : ''}</div>
      </div>`).join('') || '<div class="muted small">Sem eventos.</div>';
    $$('.tl-item', $('#tl')).forEach((x) => (x.onclick = (e) => { if (e.target.closest('[data-stop]')) return; x.dataset.pv ? seekPage(x.dataset.pv) : seek(+x.dataset.ts); }));
  };
  $('#only-sig').onchange = drawTl;
  drawTl();

  // player
  let pl = null;
  const seek = (ts) => pl?.seekTs(ts);
  const seekPage = (pvId) => { if (!pl) return; const m = pl.marks.find((x) => x.pv?.id === pvId); m ? pl.seekMark(m) : seek(+($(`.tl-item[data-pv="${pvId}"]`)?.dataset.ts || startTs)); };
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
  loaded = events;
  $('#dl').disabled = false;
  // destaca o item atual da linha do tempo
  let last = null;
  pl = mountPlayer(box, {
    events, pageviews: d.pageviews,
    onTime: (now) => {
      let cur = null;
      for (const x of $$('.tl-item', $('#tl'))) { if (+x.dataset.ts <= now + 300) cur = x; else break; }
      if (cur !== last) { last?.classList.remove('now'); cur?.classList.add('now'); last = cur; }
    },
  });
}
