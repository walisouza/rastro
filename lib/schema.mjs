// Schema do Rastro (Postgres). Para Netlify Database, o mesmo conteúdo está em
// netlify/database/migrations/20261013190000_rastro_init.sql (aplicado no deploy).
// Para outros Postgres (DATABASE_URL), é aplicado em tempo de execução. Cada item é um único statement
// (o driver HTTP do Neon executa um comando por chamada).
// v8: hm_ingest endurecido (ligação _rs só no mesmo site ou grupo, dispositivo só desktop|mobile|tablet). Sobe a versão para
// o servidor reaplicar o schema (todos os itens são idempotentes).
export const SCHEMA_VERSION = 8;

export const SCHEMA = [
  `create table if not exists hm_meta (k text primary key, v text)`,

  `create table if not exists hm_sites (
    id            uuid primary key default gen_random_uuid(),
    name          text not null,
    domains       text[] not null default '{}',
    site_key      text not null unique default substr(md5(random()::text || clock_timestamp()::text), 1, 20),
    replay_sample real not null default 1 check (replay_sample between 0 and 1),
    mask_text     boolean not null default false,
    replay_days   int not null default 30 check (replay_days between 1 and 365),
    data_days     int not null default 180 check (data_days between 7 and 730),
    created_at    timestamptz not null default now()
  )`,

  `create table if not exists hm_page_groups (
    id          bigint generated always as identity primary key,
    site_id     uuid not null references hm_sites(id) on delete cascade,
    name        text not null,
    match_type  text not null default 'prefix' check (match_type in ('exact','prefix','contains','regex')),
    pattern     text not null,
    position    int not null default 0
  )`,
  `create index if not exists hm_page_groups_site on hm_page_groups(site_id, position)`,

  `create table if not exists hm_sessions (
    id uuid primary key,
    site_id uuid not null references hm_sites(id) on delete cascade,
    visitor_id text, is_new boolean not null default true,
    started_at timestamptz not null, ended_at timestamptz not null,
    duration_ms int not null default 0, pageviews int not null default 0,
    clicks int not null default 0, rage_clicks int not null default 0,
    dead_clicks int not null default 0, errors int not null default 0,
    device text, browser text, os text, lang text, tz text,
    screen_w int, screen_h int, referrer text,
    utm_source text, utm_medium text, utm_campaign text,
    landing_path text, exit_path text,
    has_replay boolean not null default false,
    created_at timestamptz not null default now()
  )`,
  `create index if not exists hm_sessions_site_time on hm_sessions(site_id, started_at desc)`,

  `create table if not exists hm_pageviews (
    id uuid primary key,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    site_id uuid not null references hm_sites(id) on delete cascade,
    seq int not null default 1, url text, path text not null, title text,
    ts timestamptz not null, device text,
    vw int, vh int, doc_h int,
    max_scroll_px int not null default 0, duration_ms int not null default 0,
    active_ms int not null default 0, clicks int not null default 0
  )`,
  `create index if not exists hm_pageviews_session on hm_pageviews(session_id, seq)`,
  `create index if not exists hm_pageviews_site_path on hm_pageviews(site_id, path, ts desc)`,

  `create table if not exists hm_events (
    id bigint generated always as identity primary key,
    site_id uuid not null references hm_sites(id) on delete cascade,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    pageview_id uuid, path text, device text,
    type text not null, ts timestamptz not null,
    x int, y int, w int, sel text, ox real, oy real, txt text, val int, meta jsonb
  )`,
  `create index if not exists hm_events_pv_type on hm_events(pageview_id, type)`,
  `create index if not exists hm_events_session on hm_events(session_id, ts)`,
  `create index if not exists hm_events_site_type_time on hm_events(site_id, type, ts)`,

  `create table if not exists hm_replay (
    id bigint generated always as identity primary key,
    site_id uuid not null references hm_sites(id) on delete cascade,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    pageview_id uuid, seq int not null default 0, ts timestamptz not null,
    has_snapshot boolean not null default false,
    enc text not null default 'gz', size int not null default 0,
    blob_key text not null
  )`,
  `create index if not exists hm_replay_session on hm_replay(session_id, ts, seq)`,
  `create index if not exists hm_replay_pv on hm_replay(pageview_id, seq)`,
  `create index if not exists hm_replay_site_time on hm_replay(site_id, ts)`,

  // Rótulo de página: agrupamentos de URLs (ex.: todos os /produto/... como "Produto")
  `create or replace function hm_label(p_site uuid, p_path text)
   returns text language plpgsql stable as $f$
   declare v text;
   begin
     select g.name into v from hm_page_groups g
      where g.site_id = p_site and (
           (g.match_type = 'exact'    and p_path = g.pattern)
        or (g.match_type = 'prefix'   and left(p_path, length(g.pattern)) = g.pattern)
        or (g.match_type = 'contains' and position(g.pattern in p_path) > 0)
        or (g.match_type = 'regex'    and p_path ~ g.pattern))
      order by g.position, g.id limit 1;
     return coalesce(v, p_path);
   exception when others then
     return p_path;
   end $f$`,

  // Progresso no funil: quantos passos (em ordem) a sequência de páginas cumpre
  `create or replace function hm_funnel_level(p_labels text[], p_steps text[])
   returns int language plpgsql immutable as $f$
   declare i int := 1; l text; n int := coalesce(array_length(p_steps, 1), 0);
   begin
     if p_labels is null then return 0; end if;
     foreach l in array p_labels loop
       exit when i > n;
       if l = p_steps[i] then i := i + 1; end if;
     end loop;
     return i - 1;
   end $f$`,

  // v3: erros que não vêm do site (navegadores internos de apps, extensões, scripts de terceiros bloqueados)
  `create or replace function hm_err_ext(p_txt text, p_meta jsonb)
   returns boolean language sql immutable as $f$
   select coalesce(
        p_txt ~* '(_AutofillCallbackHandler|Java object is gone|IABInnerFrame|_pcmBridgeCallbackHandler|__gCrWeb|webkit\\.messageHandlers|instantSearchSDKJSBridge|ResizeObserver loop)'
     or p_txt in ('Script error.', 'Script error')
     or coalesce(p_meta->>'src', '') ~* '^(iabjs|chrome-extension|moz-extension|safari-extension|safari-web-extension|webkit-masked-url)://'
     or (p_meta->>'kind' = 'resource' and p_txt ~* '(contentsquare\\.net|connect\\.facebook\\.net|googletagmanager\\.com|google-analytics\\.com|doubleclick\\.net|hotjar\\.com|clarity\\.ms|analytics\\.tiktok\\.com)'),
     false)
   $f$`,

  // v3: o visitante já tem sessão em um dia anterior ao desta (fuso de São Paulo)?
  `create or replace function hm_seen_before(p_site uuid, p_vid text, p_start timestamptz)
   returns boolean language sql stable as $f$
   select p_vid is not null and exists (
     select 1 from hm_sessions o
      where o.site_id = p_site and o.visitor_id = p_vid
        and o.started_at < (date_trunc('day', p_start at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
   $f$`,
  `create index if not exists hm_sessions_visitor on hm_sessions(site_id, visitor_id, started_at)`,

  // Ingestão de um lote enviado pelo script (1 round-trip por lote)
  `create or replace function hm_ingest(p jsonb, p_site uuid)
   returns jsonb language plpgsql as $f$
   declare
     s jsonb := p->'s';
     v_sid uuid := (s->>'id')::uuid;
     v_dev text := case when s->>'dev' in ('desktop', 'mobile', 'tablet') then s->>'dev' end;
     v_now timestamptz;
     v_vid text := left(s->>'vid', 64);
     v_start timestamptz;
     v_new boolean;
     -- v7: sessão de outro site do mesmo grupo de onde a pessoa veio (parâmetro _rs no link)
     v_from uuid := case when s->>'from' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and s->>'from' <> s->>'id'
                         then (s->>'from')::uuid end;
     v_group text := (select link_group from hm_sites where id = p_site);
     n_click int; n_rage int; n_dead int; n_err int; v_replay boolean;
   begin
     -- relógio do cliente, limitado a +-1 dia do servidor
     v_now := to_timestamp(coalesce((s->>'now')::bigint, (extract(epoch from now()) * 1000)::bigint) / 1000.0);
     if abs(extract(epoch from (v_now - now()))) > 86400 then v_now := now(); end if;

     if not exists (select 1 from hm_sessions where id = v_sid) then
       v_start := least(v_now, to_timestamp((s->>'ts')::bigint / 1000.0));
       -- ligação (_rs) vem do navegador: só vale para uma sessão do mesmo site ou de um site do mesmo grupo, iniciada
       -- nas últimas 36 h pelo relógio do servidor. Origem que ainda não chegou só é aceita em site com grupo.
       if v_from is not null and not exists (
            select 1 from hm_sessions o join hm_sites so on so.id = o.site_id
             where o.id = v_from and o.started_at >= now() - interval '36 hours'
               and (o.site_id = p_site or (coalesce(v_group, '') <> '' and so.link_group = v_group)))
          and (coalesce(v_group, '') = '' or exists (select 1 from hm_sessions where id = v_from)) then
         v_from := null;
       end if;
       -- recorrente = já tem sessão registrada em um dia anterior (fuso de São Paulo).
       -- Decidido pelo banco, não pelo navegador: voltar no mesmo dia não conta, e um
       -- identificador sem visita registrada (ex.: pré-carregamento do Instagram) também não.
       v_new := not hm_seen_before(p_site, v_vid, v_start);
       insert into hm_sessions (id, site_id, visitor_id, is_new, started_at, ended_at, device, browser, os,
            lang, tz, screen_w, screen_h, referrer, utm_source, utm_medium, utm_campaign, landing_path, prev_session_id)
       values (v_sid, p_site, v_vid, v_new,
            v_start, v_now, v_dev, left(s->>'br', 40), left(s->>'os', 40),
            left(s->>'lang', 20), left(s->>'tz', 60), (s->>'sw')::int, (s->>'sh')::int, left(s->>'ref', 500),
            left(s->'utm'->>'s', 100), left(s->'utm'->>'m', 100), left(s->'utm'->>'c', 150), left(s->>'lp', 500), v_from)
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
   end $f$`,

  // Processa vários lotes de uma vez (fila do Blobs -> banco); um lote ruim não derruba os outros
  `create or replace function hm_ingest_many(p jsonb)
   returns jsonb language plpgsql as $f$
   declare item jsonb; n_ok int := 0; n_bad int := 0;
   begin
     for item in select x from jsonb_array_elements(p) x loop
       begin
         perform hm_ingest(item->'p', (item->>'site')::uuid);
         n_ok := n_ok + 1;
       exception when others then
         n_bad := n_bad + 1;
         raise warning 'hm_ingest falhou: %', sqlerrm;
       end;
     end loop;
     return jsonb_build_object('ok', n_ok, 'failed', n_bad);
   end $f$`,

  // v2: conversão (clique em link de saída, ex.: ticketeria)
  `alter table hm_sessions add column if not exists visible_ms int not null default 0`,
  `alter table hm_sites add column if not exists goal text not null default ''`,
  `alter table hm_sites add column if not exists goal_label text not null default 'Clicou no link de conversão'`,
  // v4: conversão também por botão (texto ou componente), para lojas: "Iniciar compra", "Comprar"
  `create or replace function hm_is_goal(m jsonb, goal text)
   returns boolean language sql immutable as $f$
   select case
     when m is null then false
     when coalesce(trim(goal), '') = '' then coalesce(m->>'out', '') = '1'
     else exists (select 1 from unnest(string_to_array(goal, ',')) p
                  where trim(p) <> '' and (coalesce(m->>'href', '') ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'btn', '')  ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'comp', '') ilike '%' || trim(p) || '%'))
   end
   $f$`,
  `create index if not exists hm_events_session_click on hm_events(session_id) where type = 'click' and meta ? 'href'`,

  // admins do painel (login por e-mail + senha); cadastro só pelo servidor: npm run users -- add <email>
  `create table if not exists hm_users (
    email      text primary key,
    pw_hash    text not null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  )`,
  // v6: cadastro pelo Auth0 (Google ou e-mail) com aprovação. status: pending | active | blocked; role: admin | member.
  // Quem já existia continua admin ativo. Quem entra só pelo Auth0 não tem senha local (pw_hash nulo).
  `alter table hm_users add column if not exists status text not null default 'active'`,
  `alter table hm_users add column if not exists role text not null default 'admin'`,
  `alter table hm_users add column if not exists name text`,
  `alter table hm_users add column if not exists provider text`,
  `alter table hm_users add column if not exists last_login timestamptz`,
  `alter table hm_users alter column pw_hash drop not null`,
  // v7: jornada entre domínios. Sites do mesmo grupo (ex.: "Dunamis") passam o visitante e a sessão no link
  // (parâmetro _rs) e a sessão que chega guarda de qual sessão do outro site ela veio.
  `alter table hm_sites add column if not exists link_group text not null default ''`,
  `alter table hm_sessions add column if not exists prev_session_id uuid`,
  `create index if not exists hm_sessions_prev on hm_sessions(prev_session_id) where prev_session_id is not null`,
];
