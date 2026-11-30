var Qe=Object.create;var Ee=Object.defineProperty;var Xe=Object.getOwnPropertyDescriptor;var Ze=Object.getOwnPropertyNames;var et=Object.getPrototypeOf,tt=Object.prototype.hasOwnProperty;var z=(e,t)=>()=>{try{return t||e((t={exports:{}}).exports,t),t.exports}catch(s){throw t=0,s}};var st=(e,t,s,n)=>{if(t&&typeof t=="object"||typeof t=="function")for(let a of Ze(t))!tt.call(e,a)&&a!==s&&Ee(e,a,{get:()=>t[a],enumerable:!(n=Xe(t,a))||n.enumerable});return e};var I=(e,t,s)=>(s=e!=null?Qe(et(e)):{},st(t||!e||!e.__esModule?Ee(s,"default",{value:e,enumerable:!0}):s,e));var Te=z(()=>{throw new Error("indispon\xEDvel na Edge Function: npm:postgres@3.4.5")});var Ae=z(()=>{throw new Error("indispon\xEDvel na Edge Function: pg")});var je=z(()=>{throw new Error("indispon\xEDvel na Edge Function: @netlify/database")});var De=z(()=>{throw new Error("indispon\xEDvel na Edge Function: @neondatabase/serverless")});var Me=z(()=>{throw new Error("indispon\xEDvel na Edge Function: @netlify/blobs")});import{createHmac as ht,createHash as _t,timingSafeEqual as ge,randomBytes as pe}from"node:crypto";import{Buffer as A}from"node:buffer";var Pe=["create table if not exists hm_meta (k text primary key, v text)",`create table if not exists hm_sites (
    id            uuid primary key default gen_random_uuid(),
    name          text not null,
    domains       text[] not null default '{}',
    site_key      text not null unique default substr(md5(random()::text || clock_timestamp()::text), 1, 20),
    replay_sample real not null default 1 check (replay_sample between 0 and 1),
    mask_text     boolean not null default false,
    replay_days   int not null default 30 check (replay_days between 1 and 365),
    data_days     int not null default 180 check (data_days between 7 and 730),
    created_at    timestamptz not null default now()
  )`,`create table if not exists hm_page_groups (
    id          bigint generated always as identity primary key,
    site_id     uuid not null references hm_sites(id) on delete cascade,
    name        text not null,
    match_type  text not null default 'prefix' check (match_type in ('exact','prefix','contains','regex')),
    pattern     text not null,
    position    int not null default 0
  )`,"create index if not exists hm_page_groups_site on hm_page_groups(site_id, position)",`create table if not exists hm_sessions (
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
  )`,"create index if not exists hm_sessions_site_time on hm_sessions(site_id, started_at desc)",`create table if not exists hm_pageviews (
    id uuid primary key,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    site_id uuid not null references hm_sites(id) on delete cascade,
    seq int not null default 1, url text, path text not null, title text,
    ts timestamptz not null, device text,
    vw int, vh int, doc_h int,
    max_scroll_px int not null default 0, duration_ms int not null default 0,
    active_ms int not null default 0, clicks int not null default 0
  )`,"create index if not exists hm_pageviews_session on hm_pageviews(session_id, seq)","create index if not exists hm_pageviews_site_path on hm_pageviews(site_id, path, ts desc)",`create table if not exists hm_events (
    id bigint generated always as identity primary key,
    site_id uuid not null references hm_sites(id) on delete cascade,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    pageview_id uuid, path text, device text,
    type text not null, ts timestamptz not null,
    x int, y int, w int, sel text, ox real, oy real, txt text, val int, meta jsonb
  )`,"create index if not exists hm_events_pv_type on hm_events(pageview_id, type)","create index if not exists hm_events_session on hm_events(session_id, ts)","create index if not exists hm_events_site_type_time on hm_events(site_id, type, ts)",`create table if not exists hm_replay (
    id bigint generated always as identity primary key,
    site_id uuid not null references hm_sites(id) on delete cascade,
    session_id uuid not null references hm_sessions(id) on delete cascade,
    pageview_id uuid, seq int not null default 0, ts timestamptz not null,
    has_snapshot boolean not null default false,
    enc text not null default 'gz', size int not null default 0,
    blob_key text not null
  )`,"create index if not exists hm_replay_session on hm_replay(session_id, ts, seq)","create index if not exists hm_replay_pv on hm_replay(pageview_id, seq)","create index if not exists hm_replay_site_time on hm_replay(site_id, ts)",`create or replace function hm_label(p_site uuid, p_path text)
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
   end $f$`,`create or replace function hm_funnel_level(p_labels text[], p_steps text[])
   returns int language plpgsql immutable as $f$
   declare i int := 1; l text; n int := coalesce(array_length(p_steps, 1), 0);
   begin
     if p_labels is null then return 0; end if;
     foreach l in array p_labels loop
       exit when i > n;
       if l = p_steps[i] then i := i + 1; end if;
     end loop;
     return i - 1;
   end $f$`,`create or replace function hm_err_ext(p_txt text, p_meta jsonb)
   returns boolean language sql immutable as $f$
   select coalesce(
        p_txt ~* '(_AutofillCallbackHandler|Java object is gone|IABInnerFrame|_pcmBridgeCallbackHandler|__gCrWeb|webkit\\.messageHandlers|instantSearchSDKJSBridge|ResizeObserver loop)'
     or p_txt in ('Script error.', 'Script error')
     or coalesce(p_meta->>'src', '') ~* '^(iabjs|chrome-extension|moz-extension|safari-extension|safari-web-extension|webkit-masked-url)://'
     or (p_meta->>'kind' = 'resource' and p_txt ~* '(contentsquare\\.net|connect\\.facebook\\.net|googletagmanager\\.com|google-analytics\\.com|doubleclick\\.net|hotjar\\.com|clarity\\.ms|analytics\\.tiktok\\.com)'),
     false)
   $f$`,`create or replace function hm_seen_before(p_site uuid, p_vid text, p_start timestamptz)
   returns boolean language sql stable as $f$
   select p_vid is not null and exists (
     select 1 from hm_sessions o
      where o.site_id = p_site and o.visitor_id = p_vid
        and o.started_at < (date_trunc('day', p_start at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'))
   $f$`,"create index if not exists hm_sessions_visitor on hm_sessions(site_id, visitor_id, started_at)",`create or replace function hm_ingest(p jsonb, p_site uuid)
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
     -- rel\xF3gio do cliente, limitado a +-1 dia do servidor
     v_now := to_timestamp(coalesce((s->>'now')::bigint, (extract(epoch from now()) * 1000)::bigint) / 1000.0);
     if abs(extract(epoch from (v_now - now()))) > 86400 then v_now := now(); end if;

     if not exists (select 1 from hm_sessions where id = v_sid) then
       v_start := least(v_now, to_timestamp((s->>'ts')::bigint / 1000.0));
       -- recorrente = j\xE1 tem sess\xE3o registrada em um dia anterior (fuso de S\xE3o Paulo).
       -- Decidido pelo banco, n\xE3o pelo navegador: voltar no mesmo dia n\xE3o conta, e um
       -- identificador sem visita registrada (ex.: pr\xE9-carregamento do Instagram) tamb\xE9m n\xE3o.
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
              -- erro que n\xE3o vem do site (navegador do Instagram/Facebook, extens\xF5es, bloqueador de an\xFAncios)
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
            -- soma das p\xE1ginas, limitada ao tempo de rel\xF3gio da sess\xE3o: duas c\xF3pias da p\xE1gina contando
            -- ao mesmo tempo (ex.: navegador do Instagram carrega a p\xE1gina duas vezes) n\xE3o somam em dobro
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
   end $f$`,`create or replace function hm_ingest_many(p jsonb)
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
   end $f$`,"alter table hm_sessions add column if not exists visible_ms int not null default 0","alter table hm_sites add column if not exists goal text not null default ''","alter table hm_sites add column if not exists goal_label text not null default 'Clicou no link de convers\xE3o'",`create or replace function hm_is_goal(m jsonb, goal text)
   returns boolean language sql immutable as $f$
   select case
     when m is null then false
     when coalesce(trim(goal), '') = '' then coalesce(m->>'out', '') = '1'
     else exists (select 1 from unnest(string_to_array(goal, ',')) p
                  where trim(p) <> '' and (coalesce(m->>'href', '') ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'btn', '')  ilike '%' || trim(p) || '%'
                                        or coalesce(m->>'comp', '') ilike '%' || trim(p) || '%'))
   end
   $f$`,"create index if not exists hm_events_session_click on hm_events(session_id) where type = 'click' and meta ? 'href'"];var Y=e=>globalThis.Netlify?.env?.get?.(e)??globalThis.Deno?.env?.get?.(e)??globalThis.process?.env?.[e],at=e=>"{"+e.map(t=>t==null?"NULL":'"'+String(t).replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"').join(",")+"}",$=null,K=null,T=null;async function Re(){if($)return $;if(globalThis.__HM_TEST_DB){let s=globalThis.__HM_TEST_DB;return T="pglite",$=async(n,a=[])=>(await s.query(n,a)).rows,$}let e=Y("DATABASE_URL"),t=Y("SUPABASE_DB_URL");if(globalThis.Deno&&(e||t)){let n=(globalThis.__RASTRO_POSTGRES||(await Promise.resolve().then(()=>I(Te(),1))).default)(e||t,{max:Number(Y("RASTRO_PG_MAX"))||2,prepare:!1,idle_timeout:20,connect_timeout:10});return T="supabase",$=async(a,o=[])=>{let i=new Set([...a.matchAll(/\$(\d+)::jsonb/g)].map(l=>+l[1]-1)),r=o.map((l,m)=>Array.isArray(l)?at(l):i.has(m)&&typeof l=="string"?JSON.parse(l):l);return[...await n.unsafe(a,r)]},$}if(e){let{default:s}=await Promise.resolve().then(()=>I(Ae(),1)),n=new s.Pool({connectionString:e,max:3,idleTimeoutMillis:1e4,ssl:/sslmode=disable|localhost|127\.0\.0\.1/.test(e)?!1:{rejectUnauthorized:!1}});return T="postgres",$=async(a,o=[])=>(await n.query(a,o)).rows,$}try{let{getDatabase:s}=await Promise.resolve().then(()=>I(je(),1)),n=s();return T="netlify-database",$=async(a,o=[])=>(await n.pool.query(a,o)).rows,$}catch{let n=Y("NETLIFY_DATABASE_URL");if(n){let{neon:o}=await Promise.resolve().then(()=>I(De(),1)),i=o(n);return T="netlify-db-legacy",$=(r,l=[])=>i.query(r,l),$}let a=new Error("Banco de dados n\xE3o configurado. Crie um em Netlify > Data & Storage > Database, ou defina a vari\xE1vel DATABASE_URL com um Postgres (ex.: Supabase).");throw a.code="NO_DB",a}}async function d(e,t=[]){return await nt(),(await Re())(e,t)}async function g(e,t=[]){return(await d(e,t))[0]||null}function nt(){return K||(K=(async()=>{let e=await Re();if(T==="netlify-database"||T==="supabase")return;let t=0;try{let s=await e("select v from hm_meta where k = 'schema'");t=s.length?Number(s[0].v):0}catch{t=0}if(!(t>=4)){for(let s of Pe)await e(s);await e("insert into hm_meta (k, v) values ('schema', $1) on conflict (k) do update set v = excluded.v",[String(4)])}})().catch(e=>{throw K=null,e})),K}var ie=new Map,re=e=>globalThis.Deno?.env?.get?.(e);function Ce(e){let t=re("SUPABASE_URL")+"/storage/v1/object",s=re("SUPABASE_SERVICE_ROLE_KEY"),n=(o={})=>({authorization:"Bearer "+s,apikey:s,...o}),a=o=>o.split("/").map(encodeURIComponent).join("/");return{set:async(o,i)=>{let r=await fetch(`${t}/${e}/${a(o)}`,{method:"POST",headers:n({"content-type":"application/octet-stream","x-upsert":"true"}),body:i});if(!r.ok)throw new Error("storage set "+r.status+" "+(await r.text()).slice(0,200))},get:async(o,i)=>{let r=await fetch(`${t}/${e}/${a(o)}`,{headers:n()});if(r.status===404||r.status===400)return null;if(!r.ok)throw new Error("storage get "+r.status);return i==="text"?r.text():new Uint8Array(await r.arrayBuffer())},delete:async o=>Ce(e).deleteMany([o]),deleteMany:async o=>{for(let i=0;i<o.length;i+=100){let r=await fetch(`${t}/${e}`,{method:"DELETE",headers:n({"content-type":"application/json"}),body:JSON.stringify({prefixes:o.slice(i,i+100)})});if(!r.ok)throw new Error("storage delete "+r.status+" "+(await r.text()).slice(0,200))}},list:async()=>[]}}function le(e){if(ie.has(e))return ie.get(e);let t;if(globalThis.Deno&&re("SUPABASE_URL"))t=Ce(e);else if(globalThis.__HM_TEST_BLOBS){let s=globalThis.__HM_TEST_BLOBS;s.has(e)||s.set(e,new Map);let n=s.get(e);t={set:async(a,o)=>{n.set(a,typeof o=="string"?o:Buffer.from(o))},get:async(a,o)=>{if(!n.has(a))return null;let i=n.get(a);return o==="text"?String(i):Buffer.from(i)},delete:async a=>{n.delete(a)},list:async(a="")=>[...n.keys()].filter(o=>o.startsWith(a)).sort()}}else{let s=null,n=async()=>{if(!s){let{getStore:a}=await Promise.resolve().then(()=>I(Me(),1));s=a({name:e,consistency:e==="rastro-replay"?"eventual":"strong"})}return s};t={set:async(a,o)=>(await n()).set(a,typeof o=="string"?o:new Blob([o])),get:async(a,o)=>{let i=await n();if(o==="text")return i.get(a,{type:"text"});let r=await i.get(a,{type:"arrayBuffer"});return r?Buffer.from(r):null},delete:async a=>(await n()).delete(a),list:async(a="")=>(await(await n()).list(a?{prefix:a}:{})).blobs.map(i=>i.key).sort()}}return ie.set(e,t),t}var W=()=>le("rastro-replay"),V=()=>le("rastro-inbox"),B=()=>le("rastro-meta");async function Q(e,t,s=null){try{let n=await e.get(t,"text");return n?JSON.parse(n):s}catch{return s}}async function ce(e,t,s){return e.set(t,JSON.stringify(s))}var ot="Mozilla/5.0 (compatible; RastroCheck/1.0)",it=/\.(vercel\.app|netlify\.app|github\.io|pages\.dev|wixsite\.com|webflow\.io|framer\.(website|app)|lovable\.app|squarespace\.com|wordpress\.com|blogspot\.com|nuvemshop\.com\.br|lojavirtualnuvem\.com\.br|myshopify\.com|carrd\.co|snappages\.site|onrender\.com|herokuapp\.com|replit\.app|web\.app|firebaseapp\.com)$/i,rt=[["gbp","Perfil da empresa no Google","manual"],["gsc","Site no Google Search Console","manual"],["robots","Arquivo robots.txt","auto"],["speed","Velocidade (PageSpeed)","auto"],["meta","T\xEDtulo e descri\xE7\xE3o em cada p\xE1gina","auto"],["analytics","Google Analytics instalado","auto"],["sitemap","Arquivo sitemap.xml","auto"],["keyword","Palavra-chave principal","manual"],["domain","Dom\xEDnio pr\xF3prio (com HTTPS)","auto"],["mobile","Site testado no celular","auto"]],lt={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" ","#39":"'"},ee=e=>String(e||"").replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi,(t,s)=>s[0]==="#"?String.fromCodePoint(s[1].toLowerCase()==="x"?parseInt(s.slice(2),16):+s.slice(1)):lt[s.toLowerCase()]??t).replace(/\s+/g," ").trim(),U=(e,t)=>{let s=e.match(new RegExp(`\\b${t}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`,"i"));return s?ee(s[2]??s[3]??s[4]):null},ct=e=>e.match(/<meta\b[^>]*>/gi)||[],X=(e,t,s)=>ct(e).find(n=>(U(n,t)||"").toLowerCase()===s);function Le(e){e=String(e||"");let t=e.slice(0,3e5),s=t.match(/<title[^>]*>([\s\S]*?)<\/title>/i),n=t.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i),a=X(t,"name","description"),o=X(t,"name","robots"),i=(t.match(/<link\b[^>]*>/gi)||[]).find(l=>(U(l,"rel")||"").toLowerCase()==="canonical"),r=t.match(/\bG-[A-Z0-9]{6,12}\b/)||t.match(/\bGTM-[A-Z0-9]{4,10}\b/)||t.match(/\bUA-\d{4,10}-\d+\b/);return{title:s?ee(s[1]):null,description:a?U(a,"content"):null,h1:n?ee(n[1].replace(/<[^>]+>/g," ")):null,viewport:!!X(t,"name","viewport"),noindex:o?/noindex/i.test(U(o,"content")||""):!1,canonical:i?U(i,"href"):null,gsc:!!X(t,"name","google-site-verification"),analytics:r?r[0]:/googletagmanager\.com\/gtag\/js|google-analytics\.com\/analytics\.js/i.test(t)?"gtag":null}}function dt(e){let t=String(e||"").split(/\r?\n/).map(i=>i.replace(/#.*/,"").trim()).filter(Boolean),s=t.filter(i=>/^sitemap\s*:/i.test(i)).map(i=>i.replace(/^sitemap\s*:\s*/i,"")),n=!1,a=!1,o=!1;for(let i of t){let[r,...l]=i.split(":"),m=l.join(":").trim(),_=r.trim().toLowerCase();if(_==="user-agent"){o||(n=!1),n=n||m==="*",o=!0;continue}o=!1,n&&_==="disallow"&&m==="/"&&(a=!0)}return{sitemaps:s,blocksAll:a}}function mt(e){return e=String(e||""),{isIndex:/<sitemapindex\b/i.test(e),urls:(e.match(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)||[]).map(t=>ee(t.replace(/<\/?loc>/gi,"")))}}async function Z(e,t,s=8e3){let n=new AbortController,a=setTimeout(()=>n.abort(),s);try{let o=await t(e,{redirect:"follow",signal:n.signal,headers:{"user-agent":ot,accept:"text/html,application/xml,text/plain,*/*"}}),i=(await o.text()).slice(0,2e6);return{ok:o.ok,status:o.status,url:o.url||e,text:i,type:o.headers.get("content-type")||""}}catch(o){return{ok:!1,status:0,url:e,text:"",error:o.name==="AbortError"?"tempo esgotado":String(o.message||o)}}finally{clearTimeout(a)}}var pt=async(e,t,s)=>{let n=[],a=0;return await Promise.all(Array.from({length:t},async()=>{for(;a<e.length;){let o=a++;n[o]=await s(e[o])}})),n},ut=(e,t)=>e?"good":t?"warn":"bad";async function Ne({site:e,q:t,fetchImpl:s=fetch,manual:n={}}){let a=(e.domains||[]).map(c=>String(c).trim().toLowerCase()).filter(Boolean)[0],o={};if(!a)return{domain:null,error:'Cadastre o dom\xEDnio do site em "Sites e instala\xE7\xE3o" para rodar o checklist.',items:[]};let i="https://"+a,r=await t(`select path, (array_agg(url order by ts desc))[1] url, count(*)::int views from hm_pageviews
                       where site_id = $1 and ts > now() - interval '30 days' group by path order by views desc limit 12`,[e.id]),[l,m]=await Promise.all([Z(i+"/",s),Z(i+"/robots.txt",s)]),_=Le(l.text),h=m.ok&&!/<html/i.test(m.text.slice(0,500)),w=h?dt(m.text):{sitemaps:[],blocksAll:!1};o.robots={status:h?w.blocksAll?"bad":w.sitemaps.length?"good":"warn":"bad",detail:h?w.blocksAll?"O robots.txt bloqueia o site inteiro (Disallow: /). O Google n\xE3o vai indexar nada.":w.sitemaps.length?"Encontrado, com o endere\xE7o do sitemap.":'Encontrado, mas sem a linha "Sitemap:" apontando para o sitemap.xml.':`N\xE3o encontrado em ${a}/robots.txt (${m.status||m.error}).`,url:i+"/robots.txt"};let S=[...w.sitemaps,i+"/sitemap.xml",i+"/sitemap_index.xml"].filter((c,f,b)=>b.indexOf(c)===f),v=null,ye=null;for(let c of S.slice(0,3)){let f=await Z(c,s);if(f.ok&&/<(urlset|sitemapindex)\b/i.test(f.text)){v=mt(f.text),ye=f.url;break}}let G=v&&!v.isIndex?r.filter(c=>!v.urls.some(f=>{try{return new URL(f).pathname.replace(/\/$/,"")===c.path.replace(/\/$/,"")}catch{return!1}})).map(c=>c.path):[];o.sitemap={status:v?G.length?"warn":"good":"bad",detail:v?v.isIndex?`\xCDndice de sitemaps com ${v.urls.length} arquivo(s).`:`${v.urls.length} p\xE1gina(s) no sitemap.`+(G.length?` Faltam p\xE1ginas visitadas: ${G.slice(0,5).join(", ")}${G.length>5?"\u2026":""}.`:""):"Nenhum sitemap.xml encontrado.",url:ye};let Ke=[{path:"/",url:i+"/"},...r.filter(c=>c.path!=="/").map(c=>({path:c.path,url:c.url&&/^https?:/.test(c.url)?c.url.split("#")[0]:i+c.path}))].slice(0,10),M=await pt(Ke,4,async c=>{let f=c.path==="/"?l:await Z(c.url,s,6e3),b=Le(f.text),E=[];return f.ok?(b.title?b.title.length>65?E.push("t\xEDtulo longo ("+b.title.length+")"):b.title.length<15&&E.push("t\xEDtulo curto"):E.push("sem t\xEDtulo"),b.description?b.description.length>165?E.push("descri\xE7\xE3o longa ("+b.description.length+")"):b.description.length<50&&E.push("descri\xE7\xE3o curta"):E.push("sem descri\xE7\xE3o"),b.noindex&&E.push("marcada como noindex")):E.push("n\xE3o abriu ("+(f.status||f.error)+")"),{path:c.path,title:b.title,description:b.description,issues:E}}),We=M.filter(c=>c.title).map(c=>c.title);M.forEach(c=>{c.title&&We.filter(f=>f===c.title).length>1&&c.issues.push("t\xEDtulo repetido")});let Ve=M.filter(c=>c.issues.some(f=>/sem |não abriu|noindex/.test(f))).length,be=M.filter(c=>c.issues.length).length;o.meta={status:Ve?"bad":be?"warn":"good",detail:`${M.length-be} de ${M.length} p\xE1gina(s) sem problema.`,pages:M},o.analytics={status:_.analytics?"good":"warn",detail:_.analytics?`Tag encontrada na home (${_.analytics}).`:"Nenhuma tag do Google Analytics ou Tag Manager na home. O Rastro j\xE1 mede as visitas, mas o GA liga o site ao Search Console e ao Google Ads."};let ae=a,J=!1;try{let c=new URL(l.url);ae=c.hostname,J=c.protocol==="https:"}catch{}let ne=!it.test(ae);o.domain={status:l.ok?ut(ne&&J,ne||J):"bad",detail:l.ok?`${ae}${ne?"":" \xE9 um endere\xE7o da plataforma, n\xE3o um dom\xEDnio pr\xF3prio"}${J?", com HTTPS.":", sem HTTPS."}`:`A home n\xE3o abriu (${l.status||l.error}).`};let oe=await t(`select coalesce(device, 'desktop') device, count(*)::int n,
                        avg(case when rage_clicks + dead_clicks > 0 then 1 else 0 end)::float frustr,
                        avg(case when errors > 0 then 1 else 0 end)::float err
                      from hm_sessions where site_id = $1 and started_at > now() - interval '30 days' group by 1`,[e.id]),F=oe.reduce((c,f)=>c+f.n,0),D=oe.find(c=>c.device==="mobile"),q=oe.find(c=>c.device==="desktop"),xe=F?(D?.n||0)/F:null,ke=D&&q&&D.n>=30&&D.frustr>q.frustr*1.5&&D.frustr>.05;o.mobile={status:_.viewport?F?ke?"warn":"good":"warn":"bad",detail:(_.viewport?"":"A home n\xE3o tem a meta tag viewport: no celular ela abre como vers\xE3o de computador. ")+(F?`${Math.round(xe*100)}% das sess\xF5es dos \xFAltimos 30 dias vieram do celular. `+(D?`Frustra\xE7\xE3o no celular: ${Math.round(D.frustr*100)}% das sess\xF5es`+(q?` (computador: ${Math.round(q.frustr*100)}%).`:"."):"")+(ke?" O celular tem bem mais cliques sem resposta: vale testar os bot\xF5es no aparelho.":""):"Ainda sem sess\xF5es nos \xFAltimos 30 dias para comparar celular e computador."),stats:{share:xe,mobile:D||null,desktop:q||null}};let P=n.speed;o.speed=P&&P.mobile!=null?{status:P.mobile>=90?"good":P.mobile>=50?"warn":"bad",detail:`PageSpeed no celular: ${P.mobile}`+(P.desktop!=null?`, no computador: ${P.desktop}`:"")+` (testado em ${new Date(P.at).toLocaleDateString("pt-BR")}).`,speed:P}:{status:"todo",detail:'Ainda n\xE3o testado. Clique em "Testar velocidade".'};let C=String(n.keyword||"").trim(),$e=C&&[_.title,_.description,_.h1].some(c=>c&&c.toLowerCase().includes(C.toLowerCase()));o.gbp={status:n.gbp?"good":"todo",detail:n.gbp?"Marcado como feito.":'Cadastre ou reivindique o perfil em business.google.com. \xC9 ele que aparece no Maps e nas buscas "perto de mim".'},o.gsc={status:n.gsc?"good":"todo",detail:(n.gsc?"Marcado como feito.":"Cadastre o dom\xEDnio em search.google.com/search-console e envie o sitemap.")+(_.gsc?" A home tem a meta tag de verifica\xE7\xE3o do Google.":"")},o.keyword={status:C?$e?"good":"warn":"todo",keyword:C,detail:C?$e?`"${C}" aparece no t\xEDtulo, na descri\xE7\xE3o ou no H1 da home.`:`"${C}" n\xE3o aparece no t\xEDtulo, na descri\xE7\xE3o nem no H1 da home.`:"Escolha o termo que as pessoas mais buscam (Planejador de palavras-chave do Google Ads) e anote aqui."};let Se=rt.map(([c,f,b],E)=>({n:E+1,key:c,label:f,kind:b,...o[c]}));return{domain:a,checked_at:new Date().toISOString(),score:Se.filter(c=>c.status==="good").length,items:Se}}var N=e=>globalThis.Netlify?.env?.get?.(e)??globalThis.Deno?.env?.get?.(e)??globalThis.process?.env?.[e],H=()=>!!globalThis.Deno||N("HM_DIRECT")==="1",k={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,PUT,DELETE,OPTIONS","access-control-allow-headers":"content-type, authorization, x-rastro-key","access-control-max-age":"86400"},u=(e,t=200,s={})=>new Response(JSON.stringify(e),{status:t,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...s}}),p=(e,t=400,s={})=>u({error:e},t,s),y=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,O={pw:null,secret:""},qe=0,se=e=>_t("sha256").update(String(e)).digest("hex");async function de(){if(N("HM_PASSWORD"))return O={pw:se(N("HM_PASSWORD")),secret:N("HM_SECRET")||N("HM_PASSWORD")},O;if(Date.now()-qe<3e5)return O;try{let e=await d("select k, v from hm_meta where k in ('auth_pw_sha256', 'auth_secret')"),t=Object.fromEntries(e.map(s=>[s.k,s.v]));O={pw:t.auth_pw_sha256||null,secret:t.auth_secret||t.auth_pw_sha256||""},qe=Date.now()}catch{}return O}function fe(){return O.secret||""}function Ge(e){return ht("sha256",fe()).update(e).digest("base64url")}function gt(e=30){let t=A.from(JSON.stringify({exp:Date.now()+e*864e5,n:pe(6).toString("hex")})).toString("base64url");return t+"."+Ge(t)}function ft(e){if(!e||!fe())return!1;let[t,s]=e.split(".");if(!t||!s)return!1;let n=A.from(Ge(t)),a=A.from(s);if(n.length!==a.length||!ge(n,a))return!1;try{return JSON.parse(A.from(t,"base64url").toString()).exp>Date.now()}catch{return!1}}function wt(e){let t=e.headers.get("authorization")||"";return ft(t.replace(/^Bearer\s+/i,""))}var L=null,ue=0;async function te(){if(H())return L=null,he.clear(),{};let e=await d("select id, site_key, domains, replay_sample, mask_text from hm_sites"),t=Object.fromEntries(e.map(s=>[s.site_key,{id:s.id,domains:s.domains,replay_sample:s.replay_sample,mask_text:s.mask_text}]));return await ce(B(),"sites",t),L=t,ue=Date.now(),t}var he=new Map;async function Je(e){if(H()){let t=he.get(e);if(t&&Date.now()-t.t<6e4)return t.site;let s=await g("select id, domains, replay_sample, mask_text from hm_sites where site_key = $1",[e]);return he.set(e,{site:s,t:Date.now()}),s}return(!L||Date.now()-ue>6e4)&&(L=await Q(B(),"sites",null),ue=Date.now(),L||(L=await te().catch(()=>({})))),L[e]||null}function vt(e,t){let s=(e.domains||[]).map(o=>o.trim().toLowerCase()).filter(Boolean);if(!s.length)return!0;let n=t.headers.get("origin")||t.headers.get("referer")||"",a="";try{a=new URL(n).hostname.toLowerCase()}catch{return!1}return s.some(o=>a===o||a.endsWith("."+o))}async function yt(e){let t=await e.text();if(t.length>55e5)return p("payload too large",413,k);let s;try{s=JSON.parse(t)}catch{return p("bad json",400,k)}if(!s||typeof s.k!="string"||!s.s||!y.test(s.s.id||""))return p("bad payload",400,k);let n=await Je(s.k);if(!n)return p("unknown site",404,k);if(!vt(n,e))return p("origin not allowed",403,k);let a=Array.isArray(s.r)?s.r.slice(0,20):[];s.r=[];for(let i of a){if(!i||typeof i.d!="string"||!y.test(i.pv||""))continue;let r=A.from(i.d,"base64");if(!r.length||r.length>5e6)continue;let l=`${n.id}/${s.s.id}/${Date.now()}-${i.seq|0}-${pe(3).toString("hex")}`;await W().set(l,r),s.r.push({pv:i.pv,seq:i.seq|0,ts:i.ts,snap:!!i.snap,enc:i.enc==="raw"?"raw":"gz",size:r.length,key:l})}if(s.p=(Array.isArray(s.p)?s.p:[]).filter(i=>i&&y.test(i.id||"")).slice(0,5),s.e=(Array.isArray(s.e)?s.e:[]).filter(i=>i&&(!i.pv||y.test(i.pv))).slice(0,3e3),!s.p.length&&!s.e.length&&!s.r.length)return u({ok:!0},200,k);if(H())return await g("select hm_ingest($1::jsonb, $2::uuid) as r",[JSON.stringify(s),n.id]),zt(),u({ok:!0},202,k);let o=`${String(Date.now()).padStart(15,"0")}-${pe(4).toString("hex")}`;return await V().set(o,JSON.stringify({site:n.id,p:s})),u({ok:!0},202,k)}var bt=150;async function xt(e=8e3){let t=Date.now(),s=V(),n=await s.list(),a=0,o=0,i=0;for(;i<n.length&&Date.now()-t<e;){let l=n.slice(i,i+bt);i+=l.length;let m=[];for(let h=0;h<l.length;h+=25){let w=await Promise.all(l.slice(h,h+25).map(S=>Q(s,S,null)));m.push(...w)}let _=m.filter(h=>h&&h.site&&h.p);if(_.length){let h=await g("select hm_ingest_many($1::jsonb) as r",[JSON.stringify(_)]);a+=h?.r?.ok||0,o+=h?.r?.failed||0}for(let h=0;h<l.length;h+=25)await Promise.all(l.slice(h,h+25).map(w=>s.delete(w)))}let r=new Date().toISOString();return await ce(B(),"last_flush",{at:r,processed:a,failed:o}),{processed:a,failed:o,remaining:n.length-i,at:r}}async function kt(e){let t=await Je(e.searchParams.get("k")||"");return t?u({rs:t.replay_sample,mt:t.mask_text},200,{...k,"cache-control":"public, max-age=300"}):p("unknown site",404,k)}function R(e){let t=e.searchParams.get("site");if(!y.test(t||""))throw new j(400,"site inv\xE1lido");let s=e.searchParams.get("to")?new Date(e.searchParams.get("to")):new Date,n=e.searchParams.get("from")?new Date(e.searchParams.get("from")):new Date(s-30*864e5);if(isNaN(n)||isNaN(s))throw new j(400,"datas inv\xE1lidas");let a=["desktop","tablet","mobile"].includes(e.searchParams.get("device"))?e.searchParams.get("device"):null,o=e.searchParams.get("grouped")==="1",i=e.searchParams.get("tz")||"America/Sao_Paulo";return{site:t,from:n.toISOString(),to:s.toISOString(),device:a,grouped:o,tz:i,span:s-n}}var j=class extends Error{constructor(t,s){super(s),this.status=t}},x=`s as (select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv
  from hm_sessions ss join hm_sites st on st.id = ss.site_id
  where ss.site_id = $1 and ss.started_at >= $2 and ss.started_at < $3 and ($4::text is null or ss.device = $4))`,we=e=>e?"hm_label($1, pv.path)":"pv.path",_e=`with ${x}
  select count(*)::int sessions, count(distinct visitor_id)::int visitors, coalesce(sum(pageviews),0)::int pageviews,
    avg((pageviews <= 1 and not conv)::int)::float bounce, avg(visible_ms)::float avg_duration, avg(pageviews)::float pps,
    avg(conv::int)::float conversion, count(*) filter (where conv)::int conversions,
    avg((rage_clicks > 0)::int)::float rage, avg((dead_clicks > 0)::int)::float dead, avg((errors > 0)::int)::float errors,
    avg(is_new::int)::float new_visitors, count(*) filter (where has_replay)::int replays,
    (select avg(least(100, pv.max_scroll_px * 100.0 / nullif(pv.doc_h, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float scroll,
    (select avg(least(1, pv.active_ms * 1.0 / nullif(pv.duration_ms, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float activity
  from s`;async function $t(e){let t=R(e),s=[t.site,t.from,t.to,t.device],n=new Date(new Date(t.from)-t.span).toISOString(),a=t.span<=2.1*864e5?"hour":"day",o=_e,[i,r,l,m,_,h,w,S,v]=await Promise.all([g(o,s),g(o,[t.site,n,t.from,t.device]),d(`with ${x}, b as (
        select generate_series(date_trunc('${a}', $2::timestamptz at time zone $5), date_trunc('${a}', $3::timestamptz at time zone $5), interval '1 ${a}') b)
       select to_char(b.b, 'YYYY-MM-DD"T"HH24:MI') b, count(s.id)::int sessions, coalesce(sum(s.pageviews),0)::int pageviews,
         count(s.id) filter (where s.conv)::int converted,
         count(s.id) filter (where s.rage_clicks > 0 or s.dead_clicks > 0 or s.errors > 0)::int frustrated
       from b left join s on date_trunc('${a}', s.started_at at time zone $5) = b.b group by b.b order by b.b`,[...s,t.tz]),d(`with ${x} select coalesce(device,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur from s group by 1 order by 2 desc`,s),d(`with ${x}, c as (select *, case
          when coalesce(utm_medium,'') ~* '(cpc|ppc|paid|ads)' then 'M\xEDdia paga'
          when coalesce(utm_medium,'') ~* 'email' then 'E-mail'
          when coalesce(utm_source,'') <> '' and coalesce(utm_medium,'') ~* 'social' then 'Social'
          when coalesce(utm_source,'') <> '' then 'Campanha (UTM)'
          when coalesce(referrer,'') = '' then 'Direto'
          when referrer ~* '(google|bing|yahoo|duckduckgo|ecosia|yandex)\\.' then 'Busca org\xE2nica'
          when referrer ~* '(facebook|instagram|t\\.co|twitter|x\\.com|linkedin|tiktok|youtube|pinterest|whatsapp|threads)' then 'Social'
          else 'Refer\xEAncia' end ch from s)
        select ch k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv from c group by 1 order by 2 desc`,s),d(`with ${x} select coalesce(nullif(substring(referrer from '^[a-z]+://([^/:]+)'),''), '(direto)') k, count(*)::int n
       from s group by 1 order by 2 desc limit 10`,s),d(`with ${x} select coalesce(landing_path,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur
       from s group by 1 order by 2 desc limit 10`,s),d(`with ${x} select e.txt k, count(*)::int n, count(distinct e.session_id)::int sessions, max(e.path) path
       from hm_events e join s on s.id = e.session_id where e.site_id = $1 and e.type = 'error' group by 1 order by 3 desc limit 10`,s),d(`with ${x} select coalesce(browser,'?') || ' \xB7 ' || coalesce(os,'?') k, count(*)::int n from s group by 1 order by 2 desc limit 8`,s)]);return u({kpis:i,prev:r,bucket:a,series:l,devices:m,channels:_,refs:h,landings:w,errors:S,browsers:v})}async function St(e){let t=R(e),s=await d(`with ${x},
    pv as (
      select pv.*, s.conv, ${we(t.grouped)} label,
        row_number() over w rn, count(*) over (partition by pv.session_id) cnt,
        lag(pv.path) over w prev_path, lead(pv.path) over w next_path
      from hm_pageviews pv join s on s.id = pv.session_id
      window w as (partition by pv.session_id order by pv.seq)
    ),
    ev as (
      select e.pageview_id,
        count(*) filter (where type = 'rage') rage, count(*) filter (where type = 'dead') dead, count(*) filter (where type = 'error') err,
        count(*) filter (where type = 'click' and hm_is_goal(e.meta, (select goal from hm_sites where id = $1))) goal
      from hm_events e join s on s.id = e.session_id
      where e.site_id = $1 and e.type in ('rage','dead','error','click') group by 1
    )
    select label, count(*)::int views, count(distinct session_id)::int sessions,
      count(*) filter (where rn = 1)::int landings,
      count(*) filter (where rn = cnt and not pv.conv)::int exits,
      count(*) filter (where rn = 1 and cnt = 1 and not pv.conv)::int bounces,
      count(*) filter (where coalesce(ev.goal,0) > 0)::int goal_pv,
      avg(duration_ms)::float avg_time,
      avg(least(100, max_scroll_px * 100.0 / nullif(doc_h, 0)))::float scroll,
      avg(least(1, active_ms * 1.0 / nullif(duration_ms, 0)))::float activity,
      avg(pv.clicks)::float clicks,
      count(*) filter (where coalesce(ev.rage,0) > 0)::int rage_pv,
      count(*) filter (where coalesce(ev.dead,0) > 0)::int dead_pv,
      count(*) filter (where coalesce(ev.err,0) > 0)::int err_pv,
      count(*) filter (where prev_path is not null and prev_path = next_path and duration_ms < 10000)::int uturns,
      avg(doc_h)::float doc_h
    from pv left join ev on ev.pageview_id = pv.id
    group by label order by views desc limit 500`,[t.site,t.from,t.to,t.device]);return u({rows:s})}async function Et(e){let t=R(e),s=e.searchParams.get("page")||"/",n=t.device||"desktop",a=[t.site,t.from,t.to,n,s],o=`${x}, pvs as (
      select pv.* from hm_pageviews pv join s on s.id = pv.session_id
      where pv.site_id = $1 and ${t.grouped?"hm_label($1, pv.path)":"pv.path"} = $5)`,[i,r,l,m,_,h,w,S]=await Promise.all([g(`with ${o} select count(*)::int pageviews, count(distinct session_id)::int sessions,
          percentile_disc(0.5) within group (order by vw) vw, avg(vh)::int vh, avg(doc_h)::int doc_h,
          avg(duration_ms)::float avg_time, avg(clicks)::float clicks
         from pvs`,a),d(`with ${o} select least(100, round(greatest(max_scroll_px, vh) * 100.0 / nullif(doc_h, 0)))::int r from pvs where doc_h > 0 limit 20000`,a),d(`with ${o} select e.sel, e.ox, e.oy, e.x, e.y, e.w from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' order by e.id desc limit 40000`,a),d(`with ${o} select e.type, e.sel, e.ox, e.oy, e.x, e.y, e.w, e.txt from hm_events e join pvs on pvs.id = e.pageview_id where e.type in ('rage','dead') order by e.id desc limit 10000`,a),d(`with ${o} select e.x, e.y, e.w, sum(e.val)::int v from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'move' group by 1,2,3 order by 4 desc limit 40000`,a),d(`with ${o} select e.sel, count(*)::int clicks, count(distinct e.pageview_id)::int pv, max(e.txt) txt,
          min(e.y) y
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' group by 1 order by 2 desc limit 2000`,a),d(`with ${o} select e.sel, sum(e.val)::bigint ms, count(distinct e.pageview_id)::int pv, max(e.txt) txt
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'hover' group by 1 order by 2 desc limit 2000`,a),d(`with ${o} select r.pageview_id pv, pvs.vw, pvs.vh, pvs.doc_h, pvs.url, r.ts
         from hm_replay r join pvs on pvs.id = r.pageview_id where r.has_snapshot order by r.ts desc limit 8`,a)]);return u({device:n,page:s,summary:i,reach:r.map(v=>v.r),clicks:l,frust:m,moves:_,zones:h,hovers:w,snaps:S})}async function Pt(e){let t=e.searchParams.get("pv");if(!y.test(t||""))return p("pv inv\xE1lido");let s=await d("select blob_key key, enc, seq, ts from hm_replay where pageview_id = $1 order by seq, ts limit 12",[t]);return u({chunks:s})}async function Tt(e){let t=R(e),s=e.searchParams,n=[t.site,t.from,t.to,t.device],a=[],o=(h,w)=>{n.push(w),a.push(h.replaceAll("$?","$"+n.length))};s.get("replay")==="1"&&a.push("s.has_replay"),s.get("frustration")==="1"&&a.push("(s.rage_clicks > 0 or s.dead_clicks > 0)"),s.get("rage")==="1"&&a.push("s.rage_clicks > 0"),s.get("errors")==="1"&&a.push("s.errors > 0"),s.get("bounce")==="1"&&a.push("(s.pageviews <= 1 and not s.conv)"),s.get("converted")==="1"&&a.push("s.conv"),s.get("notconverted")==="1"&&a.push("not s.conv"),s.get("new")==="1"&&a.push("s.is_new"),+s.get("min_dur")>0&&o("s.visible_ms >= $?",+s.get("min_dur")*1e3),s.get("page")&&o("exists (select 1 from hm_pageviews x where x.session_id = s.id and x.path ilike $?)","%"+s.get("page")+"%"),s.get("landing")&&o("s.landing_path ilike $?","%"+s.get("landing")+"%"),s.get("source")&&o("(s.utm_source ilike $? or s.referrer ilike $?)","%"+s.get("source")+"%"),s.get("visitor")&&o("s.visitor_id = $?",s.get("visitor")),s.get("ids")&&o("s.id = any($?::uuid[])",s.get("ids").split(",").filter(h=>y.test(h)));let i=Math.min(200,+s.get("limit")||50),r=Math.max(0,+s.get("offset")||0),l=a.length?" and "+a.join(" and "):"",[m,_]=await Promise.all([d(`with ${x} select s.id, s.visitor_id, s.started_at, s.visible_ms duration_ms, s.pageviews, s.device, s.browser, s.os,
          s.referrer, s.utm_source, s.utm_campaign, s.landing_path, s.exit_path, s.clicks, s.rage_clicks, s.dead_clicks,
          s.errors, s.is_new, s.has_replay, s.screen_w, s.screen_h, s.lang, s.conv,
          (select array_agg(path order by seq) from (select path, seq from hm_pageviews x where x.session_id = s.id order by seq limit 10) t) paths
        from s where true ${l} order by s.started_at desc limit ${i} offset ${r}`,n),g(`with ${x} select count(*)::int n from s where true ${l}`,n)]);return u({rows:m,total:_.n})}async function At(e){let t=e.searchParams.get("id");if(!y.test(t||""))return p("id inv\xE1lido");let[s,n,a,o]=await Promise.all([g(`select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv,
           st.goal, st.goal_label from hm_sessions ss join hm_sites st on st.id = ss.site_id where ss.id = $1`,[t]),d("select id, seq, url, path, title, ts, vw, vh, doc_h, max_scroll_px, duration_ms, active_ms, clicks from hm_pageviews where session_id = $1 order by seq",[t]),d("select type, ts, pageview_id pv, path, sel, txt, x, y, meta from hm_events where session_id = $1 and type in ('click','rage','dead','error') order by ts limit 3000",[t]),d("select blob_key key, enc, seq, ts, pageview_id pv, has_snapshot snap, size from hm_replay where session_id = $1 order by ts, seq, id",[t])]);return s?(s.wall_ms=s.duration_ms,s.duration_ms=s.visible_ms,u({session:s,pageviews:n,events:a,chunks:o})):p("sess\xE3o n\xE3o encontrada",404)}async function jt(e){let t=e.searchParams.get("key")||"";if(!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[\w-]+$/i.test(t))return p("key inv\xE1lida");let s=await W().get(t);return s?new Response(s,{headers:{"content-type":"application/octet-stream","cache-control":"private, max-age=86400"}}):p("n\xE3o encontrado",404)}var Dt={sessions:{t:"hm_sessions",uuid:!0},pageviews:{t:"hm_pageviews",uuid:!0},events:{t:"hm_events",uuid:!1},replays:{t:"hm_replay",uuid:!1}};async function Ot(e){let t=e.searchParams.get("site");if(!y.test(t||""))return p("site inv\xE1lido");let s=e.searchParams.get("part");if(s==="site"){let[m,_]=await Promise.all([g("select id, name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label, created_at from hm_sites where id = $1",[t]),d("select name, match_type, pattern, position from hm_page_groups where site_id = $1 order by position, id",[t])]);if(!m)return p("site n\xE3o encontrado",404);let h=await g(`select (select count(*) from hm_sessions where site_id = $1)::int sessions, (select count(*) from hm_pageviews where site_id = $1)::int pageviews,
      (select count(*) from hm_events where site_id = $1)::int events, (select count(*) from hm_replay where site_id = $1)::int replays,
      (select coalesce(sum(size), 0) from hm_replay where site_id = $1)::bigint replay_bytes`,[t]);return u({site:m,groups:_,counts:h})}let n=Dt[s];if(!n)return p("part inv\xE1lido (site, sessions, pageviews, events, replays)");let a=Math.max(1,Math.min(1e4,+e.searchParams.get("limit")||5e3)),o=e.searchParams.get("after"),i;n.uuid?i=y.test(o||"")?o:"00000000-0000-0000-0000-000000000000":i=/^\d{1,19}$/.test(o||"")?o:"0";let r=await d(`select * from ${n.t} where site_id = $1 and id > $2::${n.uuid?"uuid":"bigint"} order by id limit $3`,[t,i,a]),l=r.length===a?String(r[r.length-1].id):null;return u({rows:r,next:l})}var Fe=e=>`${x}, seqs as (
    select session_id, bool_or(conv) conv, array_agg(label order by seq) labels from (
      select pv.session_id, s.conv, pv.seq, l.label, lag(l.label) over (partition by pv.session_id order by pv.seq) prev
      from hm_pageviews pv join s on s.id = pv.session_id
      cross join lateral (select ${we(e)} label) l
    ) t where prev is distinct from label group by session_id)`;async function Rt(e){let t=R(e),s=Math.min(8,Math.max(2,+e.searchParams.get("depth")||5)),n=e.searchParams.get("start")||null,a=await d(`with ${Fe(t.grouped)},
    trimmed as (
      select conv, case when $5::text is null then labels else labels[array_position(labels, $5::text):] end labels
      from seqs where $5::text is null or array_position(labels, $5::text) is not null)
    select labels[1:${s}] path, (cardinality(labels) > ${s}) more, conv, count(*)::int n
    from trimmed group by 1, 2, 3 order by 4 desc limit 5000`,[t.site,t.from,t.to,t.device,n]);return u({depth:s,rows:a})}async function Mt(e){let t=R(e),s=[];try{s=JSON.parse(e.searchParams.get("steps")||"[]").map(String).slice(0,12)}catch{}if(s.length<2)return p("informe pelo menos 2 etapas");if(s.slice(0,-1).includes("__goal__"))return p("a convers\xE3o precisa ser a \xFAltima etapa");let n=s[s.length-1]==="__goal__",a=n?s.slice(0,-1):s,[o,i]=await Promise.all([d(`with ${Fe(t.grouped)} select hm_funnel_level(labels, $5::text[]) lvl, conv, count(*)::int n from seqs group by 1, 2`,[t.site,t.from,t.to,t.device,a]),g(`with ${x} select count(*)::int n from s`,[t.site,t.from,t.to,t.device])]),r=a.map((l,m)=>o.filter(_=>_.lvl>=m+1).reduce((_,h)=>_+h.n,0));return n&&r.push(o.filter(l=>l.lvl>=a.length&&l.conv).reduce((l,m)=>l+m.n,0)),u({steps:s,counts:r,total:i.n})}async function Ct(e){let t=R(e),s=await d(`with ${x} select ${we(t.grouped)} label, count(*)::int n
    from hm_pageviews pv join s on s.id = pv.session_id group by 1 order by 2 desc limit 400`,[t.site,t.from,t.to,t.device]);return u({rows:s})}var me="id, name, domains, site_key, replay_sample, mask_text, replay_days, data_days, goal, goal_label, created_at";function ze(e){let t=(Array.isArray(e.domains)?e.domains:String(e.domains||"").split(/[\s,]+/)).map(s=>String(s).trim().toLowerCase().replace(/^https?:\/\//,"").replace(/\/.*$/,"").replace(/^www\./,"")).filter(Boolean).slice(0,20);return[String(e.name||"Novo site").slice(0,80),t,Math.min(1,Math.max(0,Number(e.replay_sample??1))),!!e.mask_text,Math.min(365,Math.max(1,parseInt(e.replay_days??30))),Math.min(730,Math.max(7,parseInt(e.data_days??180))),String(e.goal??"").slice(0,300),String(e.goal_label||"Clicou no link de convers\xE3o").slice(0,60)]}async function Lt(e,t,s){if(e.method==="GET")return u({rows:await d(`select ${me},
      (select max(started_at) from hm_sessions x where x.site_id = hm_sites.id) last_seen
      from hm_sites order by created_at`)});if(e.method==="POST"){let n=await e.json(),a=await g(`insert into hm_sites (name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${me}`,ze(n));return await te(),u(a)}if(!y.test(s||""))return p("id inv\xE1lido");if(e.method==="PUT"){let n=await e.json(),a=await g(`update hm_sites set name=$2, domains=$3, replay_sample=$4, mask_text=$5, replay_days=$6, data_days=$7, goal=$8, goal_label=$9
      where id=$1 returning ${me}`,[s,...ze(n)]);return await te(),u(a)}if(e.method==="DELETE"){let n=await d("select blob_key from hm_replay where site_id = $1",[s]);return await ve(n.map(a=>a.blob_key)),await d("delete from hm_sites where id = $1",[s]),await te(),u({ok:!0})}return p("m\xE9todo",405)}async function Nt(e,t,s){if(e.method==="GET"){let n=t.searchParams.get("site");return y.test(n||"")?u({rows:await d("select * from hm_page_groups where site_id = $1 order by position, id",[n])}):p("site inv\xE1lido")}if(e.method==="POST"){let n=await e.json();if(!y.test(n.site_id||"")||!n.name||!n.pattern)return p("campos obrigat\xF3rios");let a=["exact","prefix","contains","regex"].includes(n.match_type)?n.match_type:"prefix";return u(await g(`insert into hm_page_groups (site_id, name, match_type, pattern, position)
      values ($1,$2,$3,$4, coalesce((select max(position)+1 from hm_page_groups where site_id=$1),0)) returning *`,[n.site_id,String(n.name).slice(0,80),a,String(n.pattern).slice(0,300)]))}return e.method==="DELETE"&&/^\d+$/.test(s||"")?(await d("delete from hm_page_groups where id = $1",[s]),u({ok:!0})):p("m\xE9todo",405)}async function qt(e){if(!y.test(e||""))return p("id inv\xE1lido");let t=await d("select blob_key from hm_replay where session_id = $1",[e]);return await ve(t.map(s=>s.blob_key)),await d("delete from hm_sessions where id = $1",[e]),u({ok:!0})}var Ie=20*36e5,Be=36e5,Ue=0;function zt(){if(Date.now()-Ue<Be)return;Ue=Date.now();let e=s=>d("insert into hm_meta (k, v) values ('last_cleanup', $1) on conflict (k) do update set v = excluded.v",[new Date(s).toISOString()]),t=(async()=>{let s=await g("select v from hm_meta where k = 'last_cleanup'");if(s&&Date.now()-new Date(s.v).getTime()<Ie)return;await e(Date.now()),(await Ye()).done||await e(Date.now()-Ie+Be)})().catch(s=>console.error("cleanup",s));globalThis.EdgeRuntime?.waitUntil?.(t)}var ve=async e=>{if(!e.length)return;let t=W();if(t.deleteMany)return t.deleteMany(e);for(let s of e)await t.delete(s)};async function Ye({batch:e=1e3,budgetMs:t=25e3}={}){let s=Date.now(),n=()=>Date.now()-s<t,a=async r=>{let l=0;for(;n();){let m=await d(r,[e]);if(!m.length)return{n:l,done:!0};if(await ve(m.map(_=>_.blob_key)),await d("delete from hm_replay where id = any($1::bigint[])",[m.map(_=>_.id)]),l+=m.length,m.length<e)return{n:l,done:!0}}return{n:l,done:!1}},o=await a(`select r.id, r.blob_key from hm_replay r join hm_sites s on s.id = r.site_id
                           where r.ts < now() - make_interval(days => s.replay_days) order by r.id limit $1`);await d("update hm_sessions ss set has_replay = false where has_replay and not exists (select 1 from hm_replay r where r.session_id = ss.id)");let i=o.done?await a(`select r.id, r.blob_key from hm_replay r join hm_sessions ss on ss.id = r.session_id join hm_sites s on s.id = ss.site_id
                           where ss.started_at < now() - make_interval(days => s.data_days) order by r.id limit $1`):{n:0,done:!1};return i.done&&await d(`delete from hm_sessions ss using hm_sites s where ss.site_id = s.id and ss.started_at < now() - make_interval(days => s.data_days)
                          and not exists (select 1 from hm_replay r where r.session_id = ss.id)`),{replays:o.n+i.n,done:o.done&&i.done}}async function It(e,t){let s=t.searchParams.get("site");if(!y.test(s||""))return p("site inv\xE1lido");let n=await g("select id, name, domains from hm_sites where id = $1",[s]);if(!n)return p("site n\xE3o encontrado",404);let a="seo:"+s,o=await g("select v from hm_meta where k = $1",[a]),i={};try{i=o?JSON.parse(o.v):{}}catch{}if(e.method==="PUT"){let r=await e.json().catch(()=>({}));if("gbp"in r&&(i.gbp=!!r.gbp),"gsc"in r&&(i.gsc=!!r.gsc),"keyword"in r&&(i.keyword=String(r.keyword||"").slice(0,80)),r.speed&&typeof r.speed=="object"){let l=m=>m==null||isNaN(+m)?null:Math.max(0,Math.min(100,Math.round(+m)));i.speed={mobile:l(r.speed.mobile),desktop:l(r.speed.desktop),at:new Date().toISOString()}}return await d("insert into hm_meta (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v",[a,JSON.stringify(i)]),u({ok:!0,manual:i})}if(e.method==="POST"&&t.searchParams.get("speed")==="1"){let r=N("PAGESPEED_KEY");if(!r)return p("sem chave do PageSpeed no servidor",503);let l=(n.domains||[])[0];if(!l)return p("site sem dom\xEDnio");let m=async w=>{let S=await fetch(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent("https://"+l+"/")}&strategy=${w}&category=performance&key=${encodeURIComponent(r)}`),v=await S.json().catch(()=>({}));if(!S.ok)throw new j(502,"PageSpeed: "+(v.error?.message||"erro "+S.status));return Math.round((v.lighthouseResult?.categories?.performance?.score??0)*100)},[_,h]=await Promise.all([m("mobile"),m("desktop")]);return i.speed={mobile:_,desktop:h,at:new Date().toISOString()},await d("insert into hm_meta (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v",[a,JSON.stringify(i)]),u({ok:!0,speed:i.speed})}return e.method!=="GET"?p("m\xE9todo",405):u({...await Ne({site:n,q:d,manual:i}),manual:i})}function Bt(e){let t=String(N("RASTRO_READ_KEY")||"").split(",").map(n=>n.trim()).filter(n=>n.length>=24);if(!t.length)throw new j(503,"API de leitura desativada (defina RASTRO_READ_KEY)");let s=A.from(se(e.headers.get("x-rastro-key")||""));return t.some(n=>{let a=A.from(se(n));return ge(s,a)})}async function Ut(e){if(!e)throw new j(400,"informe ?site= (id ou nome do site)");let t=y.test(e)?await g("select id, name, domains from hm_sites where id = $1",[e]):await g("select id, name, domains from hm_sites where lower(name) = lower($1)",[e]);if(!t)throw new j(404,"site n\xE3o encontrado");return t}var He=e=>e&&{sessions:e.sessions,visitors:e.visitors,pageviews:e.pageviews,conversion:e.conversion,conversions:e.conversions,avg_duration_ms:e.avg_duration==null?null:Math.round(e.avg_duration),bounce:e.bounce,scroll_pct:e.scroll,activity:e.activity,rage_sessions:e.rage,error_sessions:e.errors,new_visitors:e.new_visitors,pages_per_session:e.pps};async function Ht(e,t,s){if(e.method!=="GET")return p("use GET",405);if(!Bt(e))return await new Promise(n=>setTimeout(n,400)),p("chave inv\xE1lida",401);if(s==="sites")return u({sites:await d("select id, name, domains from hm_sites order by name")});if(s==="overview"){let n=await Ut(t.searchParams.get("site"));t.searchParams.set("site",n.id);let a=R(t),o=new Date(new Date(a.from)-a.span).toISOString(),[i,r]=await Promise.all([g(_e,[a.site,a.from,a.to,a.device]),g(_e,[a.site,o,a.from,a.device])]),l=await g("select goal, goal_label from hm_sites where id = $1",[n.id]);return u({site:{id:n.id,name:n.name,domains:n.domains,goal:l?.goal||null,goal_label:l?.goal_label||null},period:{from:a.from,to:a.to,device:a.device||"all"},previous_period:{from:o,to:a.from},kpis:He(i),previous:He(r),generated_at:new Date().toISOString()})}return p("rota n\xE3o encontrada: use /stats/sites ou /stats/overview",404)}async function ps(e){let t=await Gt(e);for(let[s,n]of Object.entries(k))t.headers.has(s)||t.headers.set(s,n);return t}async function Gt(e){let t=new URL(e.url),s=t.pathname.replace(/^\/(\.netlify\/functions\/api|api|functions\/v1\/rastro|rastro)/,"").replace(/\/+$/,"")||"/",[,n,a]=s.split("/");try{if(e.method==="OPTIONS")return new Response(null,{status:204,headers:k});if(n==="collect"&&e.method==="POST")return await yt(e);if(n==="config")return await kt(t);if(n==="stats")return await Ht(e,t,a);if(n==="health")return await de(),u({ok:!0,auth:!!fe()});if(n==="login"&&e.method==="POST"){if(await de(),!O.pw)return p("Senha do painel n\xE3o configurada no servidor",503);let{password:o}=await e.json().catch(()=>({})),i=A.from(se(String(o||""))),r=A.from(O.pw);return i.length!==r.length||!ge(i,r)?(await new Promise(l=>setTimeout(l,600)),p("Senha incorreta",401)):u({token:gt()})}if(await de(),!wt(e))return p("n\xE3o autenticado",401);switch(n){case"sites":return await Lt(e,t,a);case"groups":return await Nt(e,t,a);case"overview":return await $t(t);case"pages":return await St(t);case"heatmap":return await Et(t);case"snapshot":return await Pt(t);case"sessions":return await Tt(t);case"session":return e.method==="DELETE"?await qt(a):await At(t);case"chunk":return await jt(t);case"export":return await Ot(t);case"journey":return await Rt(t);case"funnel":return await Mt(t);case"labels":return await Ct(t);case"seo":return await It(e,t);case"cleanup":return u(await Ye());case"flush":return u(H()?{processed:0,failed:0,remaining:0,at:new Date().toISOString()}:await xt(Math.min(2e4,+t.searchParams.get("budget")||7e3)));case"status":{if(H())return u({pending:0,oldest:null,last:{at:new Date().toISOString()},backend:"direto"});let[o,i]=await Promise.all([V().list(),Q(B(),"last_flush",null)]);return u({pending:o.length,oldest:o[0]?new Date(+o[0].split("-")[0]).toISOString():null,last:i,backend:T})}}return p("rota n\xE3o encontrada",404)}catch(o){if(o instanceof j)return p(o.message,o.status);console.error(o);let i=n==="collect"||n==="config";return p("erro interno: "+(o.message||o),500,i?k:{})}}export{Ye as cleanup,xt as flush,ps as handle,gt as makeToken,te as syncSitesConfig};
