// Rastro — checklist pós-lançamento: as 10 coisas para fazer depois que o site vai ao ar
import { S, api, esc, $, $$, icon, site, toast } from './app.js';

const ST = { good: ['Feito', 'good'], warn: ['Atenção', 'warn'], bad: ['Crítico', 'bad'], todo: ['A fazer', 'todo'] };
const cache = new Map(); // por site, para não buscar o site de fora a cada troca de aba
const PSI = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';

export async function renderSeo(el, alive, force = false) {
  const id = S.siteId;
  let d = !force && cache.get(id);
  if (!d) {
    d = await api('seo', { site: id });
    if (!alive()) return;
    cache.set(id, d);
  }
  const s = site();
  const head = `<div class="page-head"><div><h1>Pós-lançamento</h1><p>Colocar o site no ar é só a metade: se o Google não sabe que ele existe, ninguém acha. Este checklist confere ${esc(d.domain || s?.name || 'o site')} de fora, como o Google vê, e usa os dados do Rastro para o celular.</p></div>
    <button class="btn" id="seo-re">${icon('refresh')} Verificar de novo</button></div>`;
  if (d.error) { el.innerHTML = head + `<section class="panel empty"><h2>Falta o domínio</h2><p>${esc(d.error)}</p><a class="btn primary" href="#/settings/${id}">Abrir Sites e instalação</a></section>`; bindRe(); return; }

  const bar = d.items.map((i) => `<i class="seg ${i.status}" title="${esc(i.n + '. ' + i.label + ': ' + ST[i.status][0])}"></i>`).join('');
  el.innerHTML = head + `
    <section class="panel seo-score">
      <div><div class="seo-n"><b>${d.score}</b><span>/10</span></div><div class="muted small">itens em dia · verificado ${new Date(d.checked_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</div></div>
      <div class="seo-bar">${bar}</div>
    </section>
    <section class="panel seo-list">${d.items.map(row).join('')}</section>
    <p class="muted small">Itens marcados com "manual" dependem de contas do Google que o Rastro não acessa: marque quando estiverem feitos. A velocidade usa o PageSpeed Insights do Google e leva uns 30 segundos.</p>`;
  bindRe();

  // manuais: perfil no Google e Search Console
  $$('input[data-man]', el).forEach((c) => (c.onchange = () => save({ [c.dataset.man]: c.checked })));
  const kw = $('#seo-kw');
  if (kw) $('#seo-kw-f').onsubmit = (e) => { e.preventDefault(); save({ keyword: kw.value }); };
  const sp = $('#seo-speed');
  if (sp) sp.onclick = () => runSpeed(sp);

  function bindRe() { const b = $('#seo-re'); if (b) b.onclick = async () => { b.disabled = true; try { await renderSeo(el, alive, true); } catch (er) { toast(er.message); b.disabled = false; } }; }
  async function save(body) {
    try { await api('seo', { site: id }, { method: 'PUT', body }); await renderSeo(el, alive, true); }
    catch (er) { toast(er.message); }
  }
  async function runSpeed(btn) {
    btn.disabled = true; btn.innerHTML = `<span class="spin" style="width:14px;height:14px;border-width:2px"></span> Testando…`;
    const url = 'https://' + d.domain + '/';
    const one = async (strategy) => {
      const r = await fetch(`${PSI}?url=${encodeURIComponent(url)}&strategy=${strategy}&category=performance`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(r.status === 429 ? 'O PageSpeed limitou os testes sem chave. Tente de novo em alguns minutos.' : (j.error?.message || 'PageSpeed: erro ' + r.status));
      return Math.round((j.lighthouseResult?.categories?.performance?.score ?? 0) * 100);
    };
    try {
      // 1) servidor com chave (PAGESPEED_KEY); 2) sem chave, direto do navegador; 3) se falhar, nota digitada à mão
      let sp = null;
      try { sp = (await api('seo', { site: id, speed: 1 }, { method: 'POST' })).speed; }
      catch (er) { if (!/sem chave/.test(er.message)) throw er; }
      if (!sp) { const [mobile, desktop] = await Promise.all([one('mobile'), one('desktop')]); sp = { mobile, desktop }; await api('seo', { site: id }, { method: 'PUT', body: { speed: sp } }); }
      toast(`Velocidade: celular ${sp.mobile}, computador ${sp.desktop}`);
      await renderSeo(el, alive, true);
    } catch (er) {
      btn.disabled = false; btn.innerHTML = `${icon('zap')} Testar de novo`;
      const box = $('#seo-sp-man'); if (box) box.hidden = false;
      const msg = $('#seo-sp-msg'); if (msg) msg.textContent = (/429|limitou/.test(er.message) ? 'O PageSpeed sem chave está com a cota esgotada.' : er.message) + ' Rode o teste no site do PageSpeed e digite as notas:';
    }
  }
  const spf = $('#seo-sp-man');
  if (spf) spf.onsubmit = (e) => { e.preventDefault(); save({ speed: { mobile: $('#seo-sp-m').value, desktop: $('#seo-sp-d').value } }); };

  function row(i) {
    const [txt, cls] = ST[i.status] || ST.todo;
    let extra = '';
    if (i.key === 'gbp' || i.key === 'gsc') extra = `<label class="toggle"><input type="checkbox" data-man="${i.key}" ${d.manual?.[i.key] ? 'checked' : ''}> Já fiz</label>`;
    if (i.key === 'keyword') extra = `<form id="seo-kw-f" class="seo-kw"><input class="inp" id="seo-kw" maxlength="80" placeholder="Ex.: estúdio fotográfico" value="${esc(i.keyword || '')}"><button class="btn sm" type="submit">Salvar</button></form>`;
    if (i.key === 'speed') extra = `<button class="btn sm" id="seo-speed" type="button">${icon('zap')} ${i.speed ? 'Testar de novo' : 'Testar velocidade'}</button>`
      + `<a class="btn sm ghost" href="https://pagespeed.web.dev/analysis?url=${encodeURIComponent('https://' + d.domain + '/')}" target="_blank" rel="noopener">PageSpeed ${icon('external')}</a>`
      + `<form id="seo-sp-man" class="seo-sp" hidden><span class="muted small" id="seo-sp-msg"></span><label>Celular <input class="inp" id="seo-sp-m" type="number" min="0" max="100" required></label><label>Computador <input class="inp" id="seo-sp-d" type="number" min="0" max="100"></label><button class="btn sm" type="submit">Salvar notas</button></form>`;
    if (i.url) extra += `<a class="btn sm ghost" href="${esc(i.url)}" target="_blank" rel="noopener">Abrir ${icon('external')}</a>`;
    let more = '';
    if (i.key === 'meta' && i.pages?.length) more = `<details class="seo-pages"><summary>Ver as ${i.pages.length} páginas verificadas</summary><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Página</th><th>Título</th><th>Descrição</th><th>Problemas</th></tr></thead><tbody>${i.pages.map((p) => `<tr><td class="lbl" title="${esc(p.path)}">${esc(p.path)}</td><td title="${esc(p.title || '')}">${p.title ? esc(p.title) : '<span class="muted">—</span>'}</td><td title="${esc(p.description || '')}">${p.description ? esc(p.description) : '<span class="muted">—</span>'}</td><td>${p.issues.length ? p.issues.map((x) => `<span class="badge ${/sem |não abriu|noindex/.test(x) ? 'bad' : 'warn'}">${esc(x)}</span>`).join(' ') : '<span class="badge good">ok</span>'}</td></tr>`).join('')}</tbody></table></div></details>`;
    if (i.key === 'mobile' && i.stats?.mobile) more = `<a class="btn sm ghost seo-link" href="#/sessions?frustration=1">Ver sessões com frustração</a>`;
    return `<div class="seo-item ${i.status}">
      <span class="seo-num">${String(i.n).padStart(2, '0')}</span>
      <div class="seo-body">
        <div class="seo-top"><h3>${esc(i.label)}</h3><span class="badge ${cls}">${txt}</span>${i.kind === 'manual' ? '<span class="seo-kind">manual</span>' : ''}</div>
        <p>${esc(i.detail || '')}</p>
        ${extra ? `<div class="seo-act">${extra}</div>` : ''}${more}
      </div></div>`;
  }
}
