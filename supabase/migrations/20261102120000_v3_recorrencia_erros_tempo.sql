-- Rastro v3: recorrência decidida pelo banco, erros de fora do site separados, tempo sem contagem dupla.
-- Parte 1 (estrutura) — gerada de lib/schema.mjs
create or replace function hm_err_ext(p_txt text, p_meta jsonb)
   returns boolean language sql immutable as $f$
   select coalesce(
        p_txt ~* '(_AutofillCallbackHandler|Java object is gone|IABInnerFrame|_pcmBridgeCallbackHandler|__gCrWeb|webkit\.messageHandlers|instantSearchSDKJSBridge|ResizeObserver loop)'
     or p_txt in ('Script error.', 'Script error')
     or coalesce(p_meta->>'src', '') ~* '^(iabjs|chrome-extension|moz-extension|safari-extension|safari-web-extension|webkit-masked-url)://'
     or (p_meta->>'kind' = 'resource' and p_txt ~* '(contentsquare\.net|connect\.facebook\.net|googletagmanager\.com|google-analytics\.com|doubleclick\.net|hotjar\.com|clarity\.ms|analytics\.tiktok\.com)'),
     false)
   $f$;

create or replace function hm_seen_before(p_site uuid, p_vid text, p_start timestamptz)
   returns boolean language sql stable as $f$
   select p_vid is not null and exists (
     select 1 from hm_sessions o
      where o.site_id = p_site and o.visitor_id = p_vid
        and o.started_at < (date_trunc('day', p_start at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
   $f$;

create index if not exists hm_sessions_visitor on hm_sessions(site_id, visitor_id, started_at);

create or replace function hm_ingest(p jsonb, p_site uuid)
   returns jsonb language plpgsql as $f$
   declare
     s jsonb := p->'s';
     v_sid uuid := (s->>'id')::uuid;
     v_dev text := left(s->>'dev', 10);
     v_now timestamptz;
     v_vid text := left(s->>'vid', 64);
     v_start timestamptz;
     v_new boolean;
     n_click int; n_rage int; n_dead int; n_err int; v_replay boolean;
   begin
     -- relógio do cliente, limitado a +-1 dia do servidor
     v_now := to_timestamp(coalesce((s->>'now')::bigint, (extract(epoch from now()) * 1000)::bigint) / 1000.0);
     if abs(extract(epoch from (v_now - now()))) > 86400 then v_now := now(); end if;

     if not exists (select 1 from hm_sessions where id = v_sid) then
       v_start := least(v_now, to_timestamp((s->>'ts')::bigint / 1000.0));
       -- recorrente = já tem sessão registrada em um dia anterior (fuso de São Paulo).
       -- Decidido pelo banco, não pelo navegador: voltar no mesmo dia não conta, e um
       -- identificador sem visita registrada (ex.: pré-carregamento do Instagram) também não.
       v_new := not hm_seen_before(p_site, v_vid, v_start);
       insert into hm_sessions (id, site_id, visitor_id, is_new, started_at, ended_at, device, browser, os,
            lang, tz, screen_w, screen_h, referrer, utm_source, utm_medium, utm_campaign, landing_path)
       values (v_sid, p_site, v_vid, v_new,
            v_start, v_now, v_dev, left(s->>'br', 40), left(s->>'os', 40),
            left(s->>'lang', 20), left(s->>'tz', 60), (s->>'sw')::int, (s->>'sh')::int, left(s->>'ref', 500),
            left(s->'utm'->>'s', 100), left(s->'utm'->>'m', 100), left(s->'utm'->>'c', 150), left(s->>'lp', 500))
       on conflict (id) do nothing;
     end if;

     if not exists (select 1 from hm_sessions where id = v_sid and site_id = p_site) then
       return jsonb_build_object('ok', false, 'err', 'session');
     end if;

     insert into hm_pageviews as pv (id, session_id, site_id, seq, url, path, title, ts, device, vw, vh, doc_h,
          max_scroll_px, duration_ms, active_ms, clicks)
     select (x->>'id')::uuid, v_sid, p_site, coalesce((x->>'seq')::int, 1), left(x->>'url', 2000),
            left(coalesce(nullif(x->>'path', ''), '/'), 500), left(x->>'title', 300),
            to_timestamp((x->>'ts')::bigint / 1000.0), v_dev,
            (x->>'vw')::int, (x->>'vh')::int, (x->>'dh')::int, coalesce((x->>'ms')::int, 0),
            least(coalesce((x->>'dur')::int, 0), 21600000), coalesce((x->>'act')::int, 0), coalesce((x->>'cl')::int, 0)
       from jsonb_array_elements(coalesce(p->'p', '[]'::jsonb)) x
     on conflict (id) do update set
            doc_h         = greatest(pv.doc_h, excluded.doc_h),
            max_scroll_px = greatest(pv.max_scroll_px, excluded.max_scroll_px),
            duration_ms   = greatest(pv.duration_ms, excluded.duration_ms),
            active_ms     = greatest(pv.active_ms, excluded.active_ms),
            clicks        = greatest(pv.clicks, excluded.clicks),
            title         = coalesce(excluded.title, pv.title)
      where pv.session_id = v_sid;

     with ins as (
       insert into hm_events (site_id, session_id, pageview_id, path, device, type, ts, x, y, w, sel, ox, oy, txt, val, meta)
       select p_site, v_sid, (e->>'pv')::uuid, left(e->>'path', 500), v_dev,
              -- erro que não vem do site (navegador do Instagram/Facebook, extensões, bloqueador de anúncios)
              case when e->>'t' = 'error' and hm_err_ext(e->>'txt', e->'m') then 'error_ext' else e->>'t' end,
              to_timestamp((e->>'ts')::bigint / 1000.0), (e->>'x')::int, (e->>'y')::int, (e->>'w')::int,
              left(e->>'sel', 600), (e->>'ox')::real, (e->>'oy')::real, left(e->>'txt', 300), (e->>'v')::int, e->'m'
         from (select e from jsonb_array_elements(coalesce(p->'e', '[]'::jsonb)) e limit 3000) q
        where e->>'t' in ('click','rage','dead','move','hover','error')
       returning type
     )
     select count(*) filter (where type = 'click'), count(*) filter (where type = 'rage'),
            count(*) filter (where type = 'dead'),  count(*) filter (where type = 'error')
       into n_click, n_rage, n_dead, n_err from ins;

     with ins as (
       insert into hm_replay (site_id, session_id, pageview_id, seq, ts, has_snapshot, enc, size, blob_key)
       select p_site, v_sid, (r->>'pv')::uuid, coalesce((r->>'seq')::int, 0), to_timestamp((r->>'ts')::bigint / 1000.0),
              coalesce((r->>'snap')::boolean, false), case when r->>'enc' = 'raw' then 'raw' else 'gz' end,
              coalesce((r->>'size')::int, 0), r->>'key'
         from jsonb_array_elements(coalesce(p->'r', '[]'::jsonb)) r
        where r->>'key' is not null
       returning 1
     )
     select count(*) > 0 into v_replay from ins;

     update hm_sessions ss set
            ended_at     = greatest(ss.ended_at, v_now),
            duration_ms  = least((extract(epoch from (greatest(ss.ended_at, v_now) - ss.started_at)) * 1000)::bigint, 2000000000)::int,
            pageviews    = (select count(*) from hm_pageviews where session_id = v_sid),
            -- soma das páginas, limitada ao tempo de relógio da sessão: duas cópias da página contando
            -- ao mesmo tempo (ex.: navegador do Instagram carrega a página duas vezes) não somam em dobro
            visible_ms   = least((select coalesce(sum(duration_ms), 0) from hm_pageviews where session_id = v_sid),
                                 (extract(epoch from (greatest(ss.ended_at, v_now) - ss.started_at)) * 1000)::bigint, 2000000000)::int,
            exit_path    = coalesce((select path from hm_pageviews where session_id = v_sid order by seq desc limit 1), ss.exit_path),
            landing_path = coalesce((select path from hm_pageviews where session_id = v_sid order by seq limit 1), ss.landing_path),
            clicks       = ss.clicks + n_click,
            rage_clicks  = ss.rage_clicks + n_rage,
            dead_clicks  = ss.dead_clicks + n_dead,
            errors       = ss.errors + n_err,
            has_replay   = ss.has_replay or v_replay
      where ss.id = v_sid;

     return jsonb_build_object('ok', true);
   end $f$;

-- Parte 2 (corrige o histórico; nada é apagado, só reclassificado/recalculado)
-- erros de fora do site viram 'error_ext' e saem da contagem de erros da sessão
update hm_events set type = 'error_ext' where type = 'error' and hm_err_ext(txt, meta);
update hm_sessions s set errors = c.n
  from (select s2.id, (select count(*) from hm_events e where e.session_id = s2.id and e.type = 'error')::int n
          from hm_sessions s2 where s2.errors > 0) c
 where c.id = s.id and s.errors <> c.n;

-- tempo visível nunca maior que o tempo de relógio da sessão
update hm_sessions set visible_ms = duration_ms where visible_ms > duration_ms;

-- recorrente = já tinha sessão em um dia anterior (fuso de São Paulo)
with f as (select site_id, visitor_id, min(started_at) first_at from hm_sessions where visitor_id is not null group by 1, 2)
update hm_sessions s
   set is_new = (f.first_at at time zone 'America/Sao_Paulo')::date >= (s.started_at at time zone 'America/Sao_Paulo')::date
  from f
 where f.site_id = s.site_id and f.visitor_id = s.visitor_id
   and s.is_new is distinct from ((f.first_at at time zone 'America/Sao_Paulo')::date >= (s.started_at at time zone 'America/Sao_Paulo')::date);
