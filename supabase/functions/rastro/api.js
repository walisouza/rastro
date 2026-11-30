var be=Object.create;var te=Object.defineProperty;var xe=Object.getOwnPropertyDescriptor;var $e=Object.getOwnPropertyNames;var ke=Object.getPrototypeOf,Se=Object.prototype.hasOwnProperty;var T=(e,t)=>()=>{try{return t||e((t={exports:{}}).exports,t),t.exports}catch(s){throw t=0,s}};var Ee=(e,t,s,a)=>{if(t&&typeof t=="object"||typeof t=="function")for(let n of $e(t))!Se.call(e,n)&&n!==s&&te(e,n,{get:()=>t[n],enumerable:!(a=xe(t,n))||a.enumerable});return e};var D=(e,t,s)=>(s=e!=null?be(ke(e)):{},Ee(t||!e||!e.__esModule?te(s,"default",{value:e,enumerable:!0}):s,e));var ne=T(()=>{throw new Error("indispon\xEDvel na Edge Function: npm:postgres@3.4.5")});var ae=T(()=>{throw new Error("indispon\xEDvel na Edge Function: pg")});var ie=T(()=>{throw new Error("indispon\xEDvel na Edge Function: @netlify/database")});var oe=T(()=>{throw new Error("indispon\xEDvel na Edge Function: @neondatabase/serverless")});var ce=T(()=>{throw new Error("indispon\xEDvel na Edge Function: @netlify/blobs")});import{createHmac as Te,createHash as De,timingSafeEqual as Q,randomBytes as K}from"node:crypto";import{Buffer as x}from"node:buffer";var se=["create table if not exists hm_meta (k text primary key, v text)",`create table if not exists hm_sites (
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
   $f$`,"create index if not exists hm_events_session_click on hm_events(session_id) where type = 'click' and meta ? 'href'"];var R=e=>globalThis.Netlify?.env?.get?.(e)??globalThis.Deno?.env?.get?.(e)??globalThis.process?.env?.[e],je=e=>"{"+e.map(t=>t==null?"NULL":'"'+String(t).replace(/\\/g,"\\\\").replace(/"/g,'\\"')+'"').join(",")+"}",v=null,M=null,b=null;async function le(){if(v)return v;if(globalThis.__HM_TEST_DB){let s=globalThis.__HM_TEST_DB;return b="pglite",v=async(a,n=[])=>(await s.query(a,n)).rows,v}let e=R("DATABASE_URL"),t=R("SUPABASE_DB_URL");if(globalThis.Deno&&(e||t)){let a=(globalThis.__RASTRO_POSTGRES||(await Promise.resolve().then(()=>D(ne(),1))).default)(e||t,{max:Number(R("RASTRO_PG_MAX"))||2,prepare:!1,idle_timeout:20,connect_timeout:10});return b="supabase",v=async(n,i=[])=>{let o=new Set([...n.matchAll(/\$(\d+)::jsonb/g)].map(l=>+l[1]-1)),r=i.map((l,_)=>Array.isArray(l)?je(l):o.has(_)&&typeof l=="string"?JSON.parse(l):l);return[...await a.unsafe(n,r)]},v}if(e){let{default:s}=await Promise.resolve().then(()=>D(ae(),1)),a=new s.Pool({connectionString:e,max:3,idleTimeoutMillis:1e4,ssl:/sslmode=disable|localhost|127\.0\.0\.1/.test(e)?!1:{rejectUnauthorized:!1}});return b="postgres",v=async(n,i=[])=>(await a.query(n,i)).rows,v}try{let{getDatabase:s}=await Promise.resolve().then(()=>D(ie(),1)),a=s();return b="netlify-database",v=async(n,i=[])=>(await a.pool.query(n,i)).rows,v}catch{let a=R("NETLIFY_DATABASE_URL");if(a){let{neon:i}=await Promise.resolve().then(()=>D(oe(),1)),o=i(a);return b="netlify-db-legacy",v=(r,l=[])=>o.query(r,l),v}let n=new Error("Banco de dados n\xE3o configurado. Crie um em Netlify > Data & Storage > Database, ou defina a vari\xE1vel DATABASE_URL com um Postgres (ex.: Supabase).");throw n.code="NO_DB",n}}async function c(e,t=[]){return await Pe(),(await le())(e,t)}async function p(e,t=[]){return(await c(e,t))[0]||null}function Pe(){return M||(M=(async()=>{let e=await le();if(b==="netlify-database"||b==="supabase")return;let t=0;try{let s=await e("select v from hm_meta where k = 'schema'");t=s.length?Number(s[0].v):0}catch{t=0}if(!(t>=4)){for(let s of se)await e(s);await e("insert into hm_meta (k, v) values ('schema', $1) on conflict (k) do update set v = excluded.v",[String(4)])}})().catch(e=>{throw M=null,e})),M}var C=new Map,U=e=>globalThis.Deno?.env?.get?.(e);function de(e){let t=U("SUPABASE_URL")+"/storage/v1/object",s=U("SUPABASE_SERVICE_ROLE_KEY"),a=(i={})=>({authorization:"Bearer "+s,apikey:s,...i}),n=i=>i.split("/").map(encodeURIComponent).join("/");return{set:async(i,o)=>{let r=await fetch(`${t}/${e}/${n(i)}`,{method:"POST",headers:a({"content-type":"application/octet-stream","x-upsert":"true"}),body:o});if(!r.ok)throw new Error("storage set "+r.status+" "+(await r.text()).slice(0,200))},get:async(i,o)=>{let r=await fetch(`${t}/${e}/${n(i)}`,{headers:a()});if(r.status===404||r.status===400)return null;if(!r.ok)throw new Error("storage get "+r.status);return o==="text"?r.text():new Uint8Array(await r.arrayBuffer())},delete:async i=>de(e).deleteMany([i]),deleteMany:async i=>{for(let o=0;o<i.length;o+=100){let r=await fetch(`${t}/${e}`,{method:"DELETE",headers:a({"content-type":"application/json"}),body:JSON.stringify({prefixes:i.slice(o,o+100)})});if(!r.ok)throw new Error("storage delete "+r.status+" "+(await r.text()).slice(0,200))}},list:async()=>[]}}function H(e){if(C.has(e))return C.get(e);let t;if(globalThis.Deno&&U("SUPABASE_URL"))t=de(e);else if(globalThis.__HM_TEST_BLOBS){let s=globalThis.__HM_TEST_BLOBS;s.has(e)||s.set(e,new Map);let a=s.get(e);t={set:async(n,i)=>{a.set(n,typeof i=="string"?i:Buffer.from(i))},get:async(n,i)=>{if(!a.has(n))return null;let o=a.get(n);return i==="text"?String(o):Buffer.from(o)},delete:async n=>{a.delete(n)},list:async(n="")=>[...a.keys()].filter(i=>i.startsWith(n)).sort()}}else{let s=null,a=async()=>{if(!s){let{getStore:n}=await Promise.resolve().then(()=>D(ce(),1));s=n({name:e,consistency:e==="rastro-replay"?"eventual":"strong"})}return s};t={set:async(n,i)=>(await a()).set(n,typeof i=="string"?i:new Blob([i])),get:async(n,i)=>{let o=await a();if(i==="text")return o.get(n,{type:"text"});let r=await o.get(n,{type:"arrayBuffer"});return r?Buffer.from(r):null},delete:async n=>(await a()).delete(n),list:async(n="")=>(await(await a()).list(n?{prefix:n}:{})).blobs.map(o=>o.key).sort()}}return C.set(e,t),t}var z=()=>H("rastro-replay"),q=()=>H("rastro-inbox"),A=()=>H("rastro-meta");async function B(e,t,s=null){try{let a=await e.get(t,"text");return a?JSON.parse(a):s}catch{return s}}async function J(e,t,s){return e.set(t,JSON.stringify(s))}var j=e=>globalThis.Netlify?.env?.get?.(e)??globalThis.Deno?.env?.get?.(e)??globalThis.process?.env?.[e],O=()=>!!globalThis.Deno||j("HM_DIRECT")==="1",w={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,PUT,DELETE,OPTIONS","access-control-allow-headers":"content-type, authorization, x-rastro-key","access-control-max-age":"86400"},d=(e,t=200,s={})=>new Response(JSON.stringify(e),{status:t,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store",...s}}),m=(e,t=400,s={})=>d({error:e},t,s),g=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,$={pw:null,secret:""},me=0,I=e=>De("sha256").update(String(e)).digest("hex");async function F(){if(j("HM_PASSWORD"))return $={pw:I(j("HM_PASSWORD")),secret:j("HM_SECRET")||j("HM_PASSWORD")},$;if(Date.now()-me<3e5)return $;try{let e=await c("select k, v from hm_meta where k in ('auth_pw_sha256', 'auth_secret')"),t=Object.fromEntries(e.map(s=>[s.k,s.v]));$={pw:t.auth_pw_sha256||null,secret:t.auth_secret||t.auth_pw_sha256||""},me=Date.now()}catch{}return $}function X(){return $.secret||""}function ge(e){return Te("sha256",X()).update(e).digest("base64url")}function Ae(e=30){let t=x.from(JSON.stringify({exp:Date.now()+e*864e5,n:K(6).toString("hex")})).toString("base64url");return t+"."+ge(t)}function Oe(e){if(!e||!X())return!1;let[t,s]=e.split(".");if(!t||!s)return!1;let a=x.from(ge(t)),n=x.from(s);if(a.length!==n.length||!Q(a,n))return!1;try{return JSON.parse(x.from(t,"base64url").toString()).exp>Date.now()}catch{return!1}}function Re(e){let t=e.headers.get("authorization")||"";return Oe(t.replace(/^Bearer\s+/i,""))}var E=null,G=0;async function N(){if(O())return E=null,W.clear(),{};let e=await c("select id, site_key, domains, replay_sample, mask_text from hm_sites"),t=Object.fromEntries(e.map(s=>[s.site_key,{id:s.id,domains:s.domains,replay_sample:s.replay_sample,mask_text:s.mask_text}]));return await J(A(),"sites",t),E=t,G=Date.now(),t}var W=new Map;async function we(e){if(O()){let t=W.get(e);if(t&&Date.now()-t.t<6e4)return t.site;let s=await p("select id, domains, replay_sample, mask_text from hm_sites where site_key = $1",[e]);return W.set(e,{site:s,t:Date.now()}),s}return(!E||Date.now()-G>6e4)&&(E=await B(A(),"sites",null),G=Date.now(),E||(E=await N().catch(()=>({})))),E[e]||null}function Me(e,t){let s=(e.domains||[]).map(i=>i.trim().toLowerCase()).filter(Boolean);if(!s.length)return!0;let a=t.headers.get("origin")||t.headers.get("referer")||"",n="";try{n=new URL(a).hostname.toLowerCase()}catch{return!1}return s.some(i=>n===i||n.endsWith("."+i))}async function ze(e){let t=await e.text();if(t.length>55e5)return m("payload too large",413,w);let s;try{s=JSON.parse(t)}catch{return m("bad json",400,w)}if(!s||typeof s.k!="string"||!s.s||!g.test(s.s.id||""))return m("bad payload",400,w);let a=await we(s.k);if(!a)return m("unknown site",404,w);if(!Me(a,e))return m("origin not allowed",403,w);let n=Array.isArray(s.r)?s.r.slice(0,20):[];s.r=[];for(let o of n){if(!o||typeof o.d!="string"||!g.test(o.pv||""))continue;let r=x.from(o.d,"base64");if(!r.length||r.length>5e6)continue;let l=`${a.id}/${s.s.id}/${Date.now()}-${o.seq|0}-${K(3).toString("hex")}`;await z().set(l,r),s.r.push({pv:o.pv,seq:o.seq|0,ts:o.ts,snap:!!o.snap,enc:o.enc==="raw"?"raw":"gz",size:r.length,key:l})}if(s.p=(Array.isArray(s.p)?s.p:[]).filter(o=>o&&g.test(o.id||"")).slice(0,5),s.e=(Array.isArray(s.e)?s.e:[]).filter(o=>o&&(!o.pv||g.test(o.pv))).slice(0,3e3),!s.p.length&&!s.e.length&&!s.r.length)return d({ok:!0},200,w);if(O())return await p("select hm_ingest($1::jsonb, $2::uuid) as r",[JSON.stringify(s),a.id]),et(),d({ok:!0},202,w);let i=`${String(Date.now()).padStart(15,"0")}-${K(4).toString("hex")}`;return await q().set(i,JSON.stringify({site:a.id,p:s})),d({ok:!0},202,w)}var qe=150;async function Be(e=8e3){let t=Date.now(),s=q(),a=await s.list(),n=0,i=0,o=0;for(;o<a.length&&Date.now()-t<e;){let l=a.slice(o,o+qe);o+=l.length;let _=[];for(let u=0;u<l.length;u+=25){let y=await Promise.all(l.slice(u,u+25).map(P=>B(s,P,null)));_.push(...y)}let h=_.filter(u=>u&&u.site&&u.p);if(h.length){let u=await p("select hm_ingest_many($1::jsonb) as r",[JSON.stringify(h)]);n+=u?.r?.ok||0,i+=u?.r?.failed||0}for(let u=0;u<l.length;u+=25)await Promise.all(l.slice(u,u+25).map(y=>s.delete(y)))}let r=new Date().toISOString();return await J(A(),"last_flush",{at:r,processed:n,failed:i}),{processed:n,failed:i,remaining:a.length-o,at:r}}async function Ne(e){let t=await we(e.searchParams.get("k")||"");return t?d({rs:t.replay_sample,mt:t.mask_text},200,{...w,"cache-control":"public, max-age=300"}):m("unknown site",404,w)}function S(e){let t=e.searchParams.get("site");if(!g.test(t||""))throw new k(400,"site inv\xE1lido");let s=e.searchParams.get("to")?new Date(e.searchParams.get("to")):new Date,a=e.searchParams.get("from")?new Date(e.searchParams.get("from")):new Date(s-30*864e5);if(isNaN(a)||isNaN(s))throw new k(400,"datas inv\xE1lidas");let n=["desktop","tablet","mobile"].includes(e.searchParams.get("device"))?e.searchParams.get("device"):null,i=e.searchParams.get("grouped")==="1",o=e.searchParams.get("tz")||"America/Sao_Paulo";return{site:t,from:a.toISOString(),to:s.toISOString(),device:n,grouped:i,tz:o,span:s-a}}var k=class extends Error{constructor(t,s){super(s),this.status=t}},f=`s as (select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv
  from hm_sessions ss join hm_sites st on st.id = ss.site_id
  where ss.site_id = $1 and ss.started_at >= $2 and ss.started_at < $3 and ($4::text is null or ss.device = $4))`,Z=e=>e?"hm_label($1, pv.path)":"pv.path",V=`with ${f}
  select count(*)::int sessions, count(distinct visitor_id)::int visitors, coalesce(sum(pageviews),0)::int pageviews,
    avg((pageviews <= 1 and not conv)::int)::float bounce, avg(visible_ms)::float avg_duration, avg(pageviews)::float pps,
    avg(conv::int)::float conversion, count(*) filter (where conv)::int conversions,
    avg((rage_clicks > 0)::int)::float rage, avg((dead_clicks > 0)::int)::float dead, avg((errors > 0)::int)::float errors,
    avg(is_new::int)::float new_visitors, count(*) filter (where has_replay)::int replays,
    (select avg(least(100, pv.max_scroll_px * 100.0 / nullif(pv.doc_h, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float scroll,
    (select avg(least(1, pv.active_ms * 1.0 / nullif(pv.duration_ms, 0))) from hm_pageviews pv join s on s.id = pv.session_id)::float activity
  from s`;async function Ie(e){let t=S(e),s=[t.site,t.from,t.to,t.device],a=new Date(new Date(t.from)-t.span).toISOString(),n=t.span<=2.1*864e5?"hour":"day",i=V,[o,r,l,_,h,u,y,P,L]=await Promise.all([p(i,s),p(i,[t.site,a,t.from,t.device]),c(`with ${f}, b as (
        select generate_series(date_trunc('${n}', $2::timestamptz at time zone $5), date_trunc('${n}', $3::timestamptz at time zone $5), interval '1 ${n}') b)
       select to_char(b.b, 'YYYY-MM-DD"T"HH24:MI') b, count(s.id)::int sessions, coalesce(sum(s.pageviews),0)::int pageviews,
         count(s.id) filter (where s.conv)::int converted,
         count(s.id) filter (where s.rage_clicks > 0 or s.dead_clicks > 0 or s.errors > 0)::int frustrated
       from b left join s on date_trunc('${n}', s.started_at at time zone $5) = b.b group by b.b order by b.b`,[...s,t.tz]),c(`with ${f} select coalesce(device,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur from s group by 1 order by 2 desc`,s),c(`with ${f}, c as (select *, case
          when coalesce(utm_medium,'') ~* '(cpc|ppc|paid|ads)' then 'M\xEDdia paga'
          when coalesce(utm_medium,'') ~* 'email' then 'E-mail'
          when coalesce(utm_source,'') <> '' and coalesce(utm_medium,'') ~* 'social' then 'Social'
          when coalesce(utm_source,'') <> '' then 'Campanha (UTM)'
          when coalesce(referrer,'') = '' then 'Direto'
          when referrer ~* '(google|bing|yahoo|duckduckgo|ecosia|yandex)\\.' then 'Busca org\xE2nica'
          when referrer ~* '(facebook|instagram|t\\.co|twitter|x\\.com|linkedin|tiktok|youtube|pinterest|whatsapp|threads)' then 'Social'
          else 'Refer\xEAncia' end ch from s)
        select ch k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv from c group by 1 order by 2 desc`,s),c(`with ${f} select coalesce(nullif(substring(referrer from '^[a-z]+://([^/:]+)'),''), '(direto)') k, count(*)::int n
       from s group by 1 order by 2 desc limit 10`,s),c(`with ${f} select coalesce(landing_path,'?') k, count(*)::int n, avg((pageviews<=1 and not conv)::int)::float bounce, avg(conv::int)::float conv, avg(visible_ms)::float dur
       from s group by 1 order by 2 desc limit 10`,s),c(`with ${f} select e.txt k, count(*)::int n, count(distinct e.session_id)::int sessions, max(e.path) path
       from hm_events e join s on s.id = e.session_id where e.site_id = $1 and e.type = 'error' group by 1 order by 3 desc limit 10`,s),c(`with ${f} select coalesce(browser,'?') || ' \xB7 ' || coalesce(os,'?') k, count(*)::int n from s group by 1 order by 2 desc limit 8`,s)]);return d({kpis:o,prev:r,bucket:n,series:l,devices:_,channels:h,refs:u,landings:y,errors:P,browsers:L})}async function Le(e){let t=S(e),s=await c(`with ${f},
    pv as (
      select pv.*, s.conv, ${Z(t.grouped)} label,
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
    group by label order by views desc limit 500`,[t.site,t.from,t.to,t.device]);return d({rows:s})}async function Ce(e){let t=S(e),s=e.searchParams.get("page")||"/",a=t.device||"desktop",n=[t.site,t.from,t.to,a,s],i=`${f}, pvs as (
      select pv.* from hm_pageviews pv join s on s.id = pv.session_id
      where pv.site_id = $1 and ${t.grouped?"hm_label($1, pv.path)":"pv.path"} = $5)`,[o,r,l,_,h,u,y,P]=await Promise.all([p(`with ${i} select count(*)::int pageviews, count(distinct session_id)::int sessions,
          percentile_disc(0.5) within group (order by vw) vw, avg(vh)::int vh, avg(doc_h)::int doc_h,
          avg(duration_ms)::float avg_time, avg(clicks)::float clicks
         from pvs`,n),c(`with ${i} select least(100, round(greatest(max_scroll_px, vh) * 100.0 / nullif(doc_h, 0)))::int r from pvs where doc_h > 0 limit 20000`,n),c(`with ${i} select e.sel, e.ox, e.oy, e.x, e.y, e.w from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' order by e.id desc limit 40000`,n),c(`with ${i} select e.type, e.sel, e.ox, e.oy, e.x, e.y, e.w, e.txt from hm_events e join pvs on pvs.id = e.pageview_id where e.type in ('rage','dead') order by e.id desc limit 10000`,n),c(`with ${i} select e.x, e.y, e.w, sum(e.val)::int v from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'move' group by 1,2,3 order by 4 desc limit 40000`,n),c(`with ${i} select e.sel, count(*)::int clicks, count(distinct e.pageview_id)::int pv, max(e.txt) txt,
          min(e.y) y
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'click' group by 1 order by 2 desc limit 2000`,n),c(`with ${i} select e.sel, sum(e.val)::bigint ms, count(distinct e.pageview_id)::int pv, max(e.txt) txt
         from hm_events e join pvs on pvs.id = e.pageview_id where e.type = 'hover' group by 1 order by 2 desc limit 2000`,n),c(`with ${i} select r.pageview_id pv, pvs.vw, pvs.vh, pvs.doc_h, pvs.url, r.ts
         from hm_replay r join pvs on pvs.id = r.pageview_id where r.has_snapshot order by r.ts desc limit 8`,n)]);return d({device:a,page:s,summary:o,reach:r.map(L=>L.r),clicks:l,frust:_,moves:h,zones:u,hovers:y,snaps:P})}async function Ue(e){let t=e.searchParams.get("pv");if(!g.test(t||""))return m("pv inv\xE1lido");let s=await c("select blob_key key, enc, seq, ts from hm_replay where pageview_id = $1 order by seq, ts limit 12",[t]);return d({chunks:s})}async function He(e){let t=S(e),s=e.searchParams,a=[t.site,t.from,t.to,t.device],n=[],i=(u,y)=>{a.push(y),n.push(u.replaceAll("$?","$"+a.length))};s.get("replay")==="1"&&n.push("s.has_replay"),s.get("frustration")==="1"&&n.push("(s.rage_clicks > 0 or s.dead_clicks > 0)"),s.get("rage")==="1"&&n.push("s.rage_clicks > 0"),s.get("errors")==="1"&&n.push("s.errors > 0"),s.get("bounce")==="1"&&n.push("(s.pageviews <= 1 and not s.conv)"),s.get("converted")==="1"&&n.push("s.conv"),s.get("notconverted")==="1"&&n.push("not s.conv"),s.get("new")==="1"&&n.push("s.is_new"),+s.get("min_dur")>0&&i("s.visible_ms >= $?",+s.get("min_dur")*1e3),s.get("page")&&i("exists (select 1 from hm_pageviews x where x.session_id = s.id and x.path ilike $?)","%"+s.get("page")+"%"),s.get("landing")&&i("s.landing_path ilike $?","%"+s.get("landing")+"%"),s.get("source")&&i("(s.utm_source ilike $? or s.referrer ilike $?)","%"+s.get("source")+"%"),s.get("visitor")&&i("s.visitor_id = $?",s.get("visitor")),s.get("ids")&&i("s.id = any($?::uuid[])",s.get("ids").split(",").filter(u=>g.test(u)));let o=Math.min(200,+s.get("limit")||50),r=Math.max(0,+s.get("offset")||0),l=n.length?" and "+n.join(" and "):"",[_,h]=await Promise.all([c(`with ${f} select s.id, s.visitor_id, s.started_at, s.visible_ms duration_ms, s.pageviews, s.device, s.browser, s.os,
          s.referrer, s.utm_source, s.utm_campaign, s.landing_path, s.exit_path, s.clicks, s.rage_clicks, s.dead_clicks,
          s.errors, s.is_new, s.has_replay, s.screen_w, s.screen_h, s.lang, s.conv,
          (select array_agg(path order by seq) from (select path, seq from hm_pageviews x where x.session_id = s.id order by seq limit 10) t) paths
        from s where true ${l} order by s.started_at desc limit ${o} offset ${r}`,a),p(`with ${f} select count(*)::int n from s where true ${l}`,a)]);return d({rows:_,total:h.n})}async function Je(e){let t=e.searchParams.get("id");if(!g.test(t||""))return m("id inv\xE1lido");let[s,a,n,i]=await Promise.all([p(`select ss.*, exists(select 1 from hm_events e where e.session_id = ss.id and e.type = 'click' and hm_is_goal(e.meta, st.goal)) conv,
           st.goal, st.goal_label from hm_sessions ss join hm_sites st on st.id = ss.site_id where ss.id = $1`,[t]),c("select id, seq, url, path, title, ts, vw, vh, doc_h, max_scroll_px, duration_ms, active_ms, clicks from hm_pageviews where session_id = $1 order by seq",[t]),c("select type, ts, pageview_id pv, path, sel, txt, x, y, meta from hm_events where session_id = $1 and type in ('click','rage','dead','error') order by ts limit 3000",[t]),c("select blob_key key, enc, seq, ts, pageview_id pv, has_snapshot snap, size from hm_replay where session_id = $1 order by ts, seq, id",[t])]);return s?(s.wall_ms=s.duration_ms,s.duration_ms=s.visible_ms,d({session:s,pageviews:a,events:n,chunks:i})):m("sess\xE3o n\xE3o encontrada",404)}async function Fe(e){let t=e.searchParams.get("key")||"";if(!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[\w-]+$/i.test(t))return m("key inv\xE1lida");let s=await z().get(t);return s?new Response(s,{headers:{"content-type":"application/octet-stream","cache-control":"private, max-age=86400"}}):m("n\xE3o encontrado",404)}var Ye={sessions:{t:"hm_sessions",uuid:!0},pageviews:{t:"hm_pageviews",uuid:!0},events:{t:"hm_events",uuid:!1},replays:{t:"hm_replay",uuid:!1}};async function Ke(e){let t=e.searchParams.get("site");if(!g.test(t||""))return m("site inv\xE1lido");let s=e.searchParams.get("part");if(s==="site"){let[_,h]=await Promise.all([p("select id, name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label, created_at from hm_sites where id = $1",[t]),c("select name, match_type, pattern, position from hm_page_groups where site_id = $1 order by position, id",[t])]);if(!_)return m("site n\xE3o encontrado",404);let u=await p(`select (select count(*) from hm_sessions where site_id = $1)::int sessions, (select count(*) from hm_pageviews where site_id = $1)::int pageviews,
      (select count(*) from hm_events where site_id = $1)::int events, (select count(*) from hm_replay where site_id = $1)::int replays,
      (select coalesce(sum(size), 0) from hm_replay where site_id = $1)::bigint replay_bytes`,[t]);return d({site:_,groups:h,counts:u})}let a=Ye[s];if(!a)return m("part inv\xE1lido (site, sessions, pageviews, events, replays)");let n=Math.max(1,Math.min(1e4,+e.searchParams.get("limit")||5e3)),i=e.searchParams.get("after"),o;a.uuid?o=g.test(i||"")?i:"00000000-0000-0000-0000-000000000000":o=/^\d{1,19}$/.test(i||"")?i:"0";let r=await c(`select * from ${a.t} where site_id = $1 and id > $2::${a.uuid?"uuid":"bigint"} order by id limit $3`,[t,o,n]),l=r.length===n?String(r[r.length-1].id):null;return d({rows:r,next:l})}var ve=e=>`${f}, seqs as (
    select session_id, bool_or(conv) conv, array_agg(label order by seq) labels from (
      select pv.session_id, s.conv, pv.seq, l.label, lag(l.label) over (partition by pv.session_id order by pv.seq) prev
      from hm_pageviews pv join s on s.id = pv.session_id
      cross join lateral (select ${Z(e)} label) l
    ) t where prev is distinct from label group by session_id)`;async function Ge(e){let t=S(e),s=Math.min(8,Math.max(2,+e.searchParams.get("depth")||5)),a=e.searchParams.get("start")||null,n=await c(`with ${ve(t.grouped)},
    trimmed as (
      select conv, case when $5::text is null then labels else labels[array_position(labels, $5::text):] end labels
      from seqs where $5::text is null or array_position(labels, $5::text) is not null)
    select labels[1:${s}] path, (cardinality(labels) > ${s}) more, conv, count(*)::int n
    from trimmed group by 1, 2, 3 order by 4 desc limit 5000`,[t.site,t.from,t.to,t.device,a]);return d({depth:s,rows:n})}async function We(e){let t=S(e),s=[];try{s=JSON.parse(e.searchParams.get("steps")||"[]").map(String).slice(0,12)}catch{}if(s.length<2)return m("informe pelo menos 2 etapas");if(s.slice(0,-1).includes("__goal__"))return m("a convers\xE3o precisa ser a \xFAltima etapa");let a=s[s.length-1]==="__goal__",n=a?s.slice(0,-1):s,[i,o]=await Promise.all([c(`with ${ve(t.grouped)} select hm_funnel_level(labels, $5::text[]) lvl, conv, count(*)::int n from seqs group by 1, 2`,[t.site,t.from,t.to,t.device,n]),p(`with ${f} select count(*)::int n from s`,[t.site,t.from,t.to,t.device])]),r=n.map((l,_)=>i.filter(h=>h.lvl>=_+1).reduce((h,u)=>h+u.n,0));return a&&r.push(i.filter(l=>l.lvl>=n.length&&l.conv).reduce((l,_)=>l+_.n,0)),d({steps:s,counts:r,total:o.n})}async function Ve(e){let t=S(e),s=await c(`with ${f} select ${Z(t.grouped)} label, count(*)::int n
    from hm_pageviews pv join s on s.id = pv.session_id group by 1 order by 2 desc limit 400`,[t.site,t.from,t.to,t.device]);return d({rows:s})}var Y="id, name, domains, site_key, replay_sample, mask_text, replay_days, data_days, goal, goal_label, created_at";function ue(e){let t=(Array.isArray(e.domains)?e.domains:String(e.domains||"").split(/[\s,]+/)).map(s=>String(s).trim().toLowerCase().replace(/^https?:\/\//,"").replace(/\/.*$/,"").replace(/^www\./,"")).filter(Boolean).slice(0,20);return[String(e.name||"Novo site").slice(0,80),t,Math.min(1,Math.max(0,Number(e.replay_sample??1))),!!e.mask_text,Math.min(365,Math.max(1,parseInt(e.replay_days??30))),Math.min(730,Math.max(7,parseInt(e.data_days??180))),String(e.goal??"").slice(0,300),String(e.goal_label||"Clicou no link de convers\xE3o").slice(0,60)]}async function Qe(e,t,s){if(e.method==="GET")return d({rows:await c(`select ${Y},
      (select max(started_at) from hm_sessions x where x.site_id = hm_sites.id) last_seen
      from hm_sites order by created_at`)});if(e.method==="POST"){let a=await e.json(),n=await p(`insert into hm_sites (name, domains, replay_sample, mask_text, replay_days, data_days, goal, goal_label)
      values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${Y}`,ue(a));return await N(),d(n)}if(!g.test(s||""))return m("id inv\xE1lido");if(e.method==="PUT"){let a=await e.json(),n=await p(`update hm_sites set name=$2, domains=$3, replay_sample=$4, mask_text=$5, replay_days=$6, data_days=$7, goal=$8, goal_label=$9
      where id=$1 returning ${Y}`,[s,...ue(a)]);return await N(),d(n)}if(e.method==="DELETE"){let a=await c("select blob_key from hm_replay where site_id = $1",[s]);return await ee(a.map(n=>n.blob_key)),await c("delete from hm_sites where id = $1",[s]),await N(),d({ok:!0})}return m("m\xE9todo",405)}async function Xe(e,t,s){if(e.method==="GET"){let a=t.searchParams.get("site");return g.test(a||"")?d({rows:await c("select * from hm_page_groups where site_id = $1 order by position, id",[a])}):m("site inv\xE1lido")}if(e.method==="POST"){let a=await e.json();if(!g.test(a.site_id||"")||!a.name||!a.pattern)return m("campos obrigat\xF3rios");let n=["exact","prefix","contains","regex"].includes(a.match_type)?a.match_type:"prefix";return d(await p(`insert into hm_page_groups (site_id, name, match_type, pattern, position)
      values ($1,$2,$3,$4, coalesce((select max(position)+1 from hm_page_groups where site_id=$1),0)) returning *`,[a.site_id,String(a.name).slice(0,80),n,String(a.pattern).slice(0,300)]))}return e.method==="DELETE"&&/^\d+$/.test(s||"")?(await c("delete from hm_page_groups where id = $1",[s]),d({ok:!0})):m("m\xE9todo",405)}async function Ze(e){if(!g.test(e||""))return m("id inv\xE1lido");let t=await c("select blob_key from hm_replay where session_id = $1",[e]);return await ee(t.map(s=>s.blob_key)),await c("delete from hm_sessions where id = $1",[e]),d({ok:!0})}var _e=20*36e5,pe=36e5,he=0;function et(){if(Date.now()-he<pe)return;he=Date.now();let e=s=>c("insert into hm_meta (k, v) values ('last_cleanup', $1) on conflict (k) do update set v = excluded.v",[new Date(s).toISOString()]),t=(async()=>{let s=await p("select v from hm_meta where k = 'last_cleanup'");if(s&&Date.now()-new Date(s.v).getTime()<_e)return;await e(Date.now()),(await ye()).done||await e(Date.now()-_e+pe)})().catch(s=>console.error("cleanup",s));globalThis.EdgeRuntime?.waitUntil?.(t)}var ee=async e=>{if(!e.length)return;let t=z();if(t.deleteMany)return t.deleteMany(e);for(let s of e)await t.delete(s)};async function ye({batch:e=1e3,budgetMs:t=25e3}={}){let s=Date.now(),a=()=>Date.now()-s<t,n=async r=>{let l=0;for(;a();){let _=await c(r,[e]);if(!_.length)return{n:l,done:!0};if(await ee(_.map(h=>h.blob_key)),await c("delete from hm_replay where id = any($1::bigint[])",[_.map(h=>h.id)]),l+=_.length,_.length<e)return{n:l,done:!0}}return{n:l,done:!1}},i=await n(`select r.id, r.blob_key from hm_replay r join hm_sites s on s.id = r.site_id
                           where r.ts < now() - make_interval(days => s.replay_days) order by r.id limit $1`);await c("update hm_sessions ss set has_replay = false where has_replay and not exists (select 1 from hm_replay r where r.session_id = ss.id)");let o=i.done?await n(`select r.id, r.blob_key from hm_replay r join hm_sessions ss on ss.id = r.session_id join hm_sites s on s.id = ss.site_id
                           where ss.started_at < now() - make_interval(days => s.data_days) order by r.id limit $1`):{n:0,done:!1};return o.done&&await c(`delete from hm_sessions ss using hm_sites s where ss.site_id = s.id and ss.started_at < now() - make_interval(days => s.data_days)
                          and not exists (select 1 from hm_replay r where r.session_id = ss.id)`),{replays:i.n+o.n,done:i.done&&o.done}}function tt(e){let t=String(j("RASTRO_READ_KEY")||"").split(",").map(a=>a.trim()).filter(a=>a.length>=24);if(!t.length)throw new k(503,"API de leitura desativada (defina RASTRO_READ_KEY)");let s=x.from(I(e.headers.get("x-rastro-key")||""));return t.some(a=>{let n=x.from(I(a));return Q(s,n)})}async function st(e){if(!e)throw new k(400,"informe ?site= (id ou nome do site)");let t=g.test(e)?await p("select id, name, domains from hm_sites where id = $1",[e]):await p("select id, name, domains from hm_sites where lower(name) = lower($1)",[e]);if(!t)throw new k(404,"site n\xE3o encontrado");return t}var fe=e=>e&&{sessions:e.sessions,visitors:e.visitors,pageviews:e.pageviews,conversion:e.conversion,conversions:e.conversions,avg_duration_ms:e.avg_duration==null?null:Math.round(e.avg_duration),bounce:e.bounce,scroll_pct:e.scroll,activity:e.activity,rage_sessions:e.rage,error_sessions:e.errors,new_visitors:e.new_visitors,pages_per_session:e.pps};async function nt(e,t,s){if(e.method!=="GET")return m("use GET",405);if(!tt(e))return await new Promise(a=>setTimeout(a,400)),m("chave inv\xE1lida",401);if(s==="sites")return d({sites:await c("select id, name, domains from hm_sites order by name")});if(s==="overview"){let a=await st(t.searchParams.get("site"));t.searchParams.set("site",a.id);let n=S(t),i=new Date(new Date(n.from)-n.span).toISOString(),[o,r]=await Promise.all([p(V,[n.site,n.from,n.to,n.device]),p(V,[n.site,i,n.from,n.device])]),l=await p("select goal, goal_label from hm_sites where id = $1",[a.id]);return d({site:{id:a.id,name:a.name,domains:a.domains,goal:l?.goal||null,goal_label:l?.goal_label||null},period:{from:n.from,to:n.to,device:n.device||"all"},previous_period:{from:i,to:n.from},kpis:fe(o),previous:fe(r),generated_at:new Date().toISOString()})}return m("rota n\xE3o encontrada: use /stats/sites ou /stats/overview",404)}async function kt(e){let t=await at(e);for(let[s,a]of Object.entries(w))t.headers.has(s)||t.headers.set(s,a);return t}async function at(e){let t=new URL(e.url),s=t.pathname.replace(/^\/(\.netlify\/functions\/api|api|functions\/v1\/rastro|rastro)/,"").replace(/\/+$/,"")||"/",[,a,n]=s.split("/");try{if(e.method==="OPTIONS")return new Response(null,{status:204,headers:w});if(a==="collect"&&e.method==="POST")return await ze(e);if(a==="config")return await Ne(t);if(a==="stats")return await nt(e,t,n);if(a==="health")return await F(),d({ok:!0,auth:!!X()});if(a==="login"&&e.method==="POST"){if(await F(),!$.pw)return m("Senha do painel n\xE3o configurada no servidor",503);let{password:i}=await e.json().catch(()=>({})),o=x.from(I(String(i||""))),r=x.from($.pw);return o.length!==r.length||!Q(o,r)?(await new Promise(l=>setTimeout(l,600)),m("Senha incorreta",401)):d({token:Ae()})}if(await F(),!Re(e))return m("n\xE3o autenticado",401);switch(a){case"sites":return await Qe(e,t,n);case"groups":return await Xe(e,t,n);case"overview":return await Ie(t);case"pages":return await Le(t);case"heatmap":return await Ce(t);case"snapshot":return await Ue(t);case"sessions":return await He(t);case"session":return e.method==="DELETE"?await Ze(n):await Je(t);case"chunk":return await Fe(t);case"export":return await Ke(t);case"journey":return await Ge(t);case"funnel":return await We(t);case"labels":return await Ve(t);case"cleanup":return d(await ye());case"flush":return d(O()?{processed:0,failed:0,remaining:0,at:new Date().toISOString()}:await Be(Math.min(2e4,+t.searchParams.get("budget")||7e3)));case"status":{if(O())return d({pending:0,oldest:null,last:{at:new Date().toISOString()},backend:"direto"});let[i,o]=await Promise.all([q().list(),B(A(),"last_flush",null)]);return d({pending:i.length,oldest:i[0]?new Date(+i[0].split("-")[0]).toISOString():null,last:o,backend:b})}}return m("rota n\xE3o encontrada",404)}catch(i){if(i instanceof k)return m(i.message,i.status);console.error(i);let o=a==="collect"||a==="config";return m("erro interno: "+(i.message||i),500,o?w:{})}}export{ye as cleanup,Be as flush,kt as handle,Ae as makeToken,N as syncSitesConfig};
