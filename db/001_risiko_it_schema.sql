-- ═══════════════════════════════════════════════════════════════════════
-- Risiko Italia — schema dedicato `risiko_it` sul progetto Supabase esistente
-- gfglazxhxxplhoteaahr (eu-central-1).
--
-- ✅ ADDITIVO: crea solo lo schema `risiko_it` e LO espone a PostgREST in
--    modo incrementale. NON tocca public / spesa / soundtube / storybook /
--    alcuno schema o tabella esistente.
--
-- Applicazione: Dashboard Supabase → SQL Editor → incolla tutto → RUN.
-- (Rieseguibile senza errori: IF NOT EXISTS / DROP POLICY IF EXISTS.)
-- ═══════════════════════════════════════════════════════════════════════

create schema if not exists risiko_it;

-- ── Partite ────────────────────────────────────────────────────────────
create table if not exists risiko_it.games (
  id            uuid        primary key default gen_random_uuid(),
  code          text        not null unique,
  host_id       uuid        not null references auth.users(id) on delete cascade,
  scope_level   text        not null check (scope_level in ('regioni','province','comuni')),
  scope_key     text        not null,
  label         text        not null,
  player_count  int         not null check (player_count between 2 and 6),
  missions      boolean     not null default false,
  status        text        not null default 'waiting'
                            check (status in ('waiting','active','finished')),
  state         jsonb,
  version       int         not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists games_host_idx on risiko_it.games (host_id, updated_at desc);

-- ── Giocatori (posti / seat) ───────────────────────────────────────────
create table if not exists risiko_it.game_players (
  game_id   uuid  not null references risiko_it.games(id) on delete cascade,
  seat      int   not null check (seat between 0 and 5),
  user_id   uuid  references auth.users(id) on delete cascade,
  name      text  not null,
  color     text  not null,
  is_ai     boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (game_id, seat)
);

create unique index if not exists game_players_user_idx
  on risiko_it.game_players (game_id, user_id) where user_id is not null;
create index if not exists game_players_lookup_idx on risiko_it.game_players (user_id);

-- ── Trigger updated_at ─────────────────────────────────────────────────
create or replace function risiko_it.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end; $$;

drop trigger if exists trg_games_updated_at on risiko_it.games;
create trigger trg_games_updated_at
  before update on risiko_it.games
  for each row execute function risiko_it.set_updated_at();

-- ── RLS: solo RPC possono scrivere; lettura ai partecipanti ────────────
-- Helpers SECURITY DEFINER per evitare ricorsione fra policy incrociate.
create or replace function risiko_it.is_member(p_game_id uuid)
returns boolean language sql security definer stable set search_path = public, risiko_it as $$
  select exists (
    select 1 from risiko_it.game_players
    where game_id = p_game_id and user_id = (select auth.uid())
  );
$$;
revoke all on function risiko_it.is_member from public, anon;
grant execute on function risiko_it.is_member to authenticated;

create or replace function risiko_it.is_host(p_game_id uuid)
returns boolean language sql security definer stable set search_path = public, risiko_it as $$
  select exists (
    select 1 from risiko_it.games
    where id = p_game_id and host_id = (select auth.uid())
  );
$$;
revoke all on function risiko_it.is_host from public, anon;
grant execute on function risiko_it.is_host to authenticated;

alter table risiko_it.games enable row level security;
alter table risiko_it.game_players enable row level security;

drop policy if exists "games_select" on risiko_it.games;
create policy "games_select" on risiko_it.games
  for select to authenticated
  using (status = 'waiting' or risiko_it.is_host(id) or risiko_it.is_member(id));

drop policy if exists "game_players_select" on risiko_it.game_players;
create policy "game_players_select" on risiko_it.game_players
  for select to authenticated
  using (user_id = (select auth.uid()) or risiko_it.is_member(game_id)
         or exists (select 1 from risiko_it.games g
                    where g.id = game_players.game_id
                      and (g.status = 'waiting' or g.host_id = (select auth.uid()))));

-- ── Grants ─────────────────────────────────────────────────────────────
grant usage on schema risiko_it to anon, authenticated, service_role;
grant select on risiko_it.games, risiko_it.game_players to authenticated, service_role;
grant all on risiko_it.games, risiko_it.game_players to service_role;

-- ── RPC: crea partita ──────────────────────────────────────────────────
create or replace function risiko_it.create_game(
  p_code text, p_scope_level text, p_scope_key text, p_label text,
  p_player_count int, p_missions boolean, p_name text, p_color text,
  p_ai_count int default 0
) returns uuid language plpgsql security definer set search_path = public, risiko_it as $$
declare
  uid uuid := (select auth.uid());
  gid uuid;
  i int;
  ai_names text[] := array['PC · Aurelio', 'PC · Bruto', 'PC · Livia', 'PC · Marco', 'PC · Nera'];
  ai_colors text[] := array['rosso','blu','verde','oro','viola','avorio'];
begin
  if uid is null then raise exception 'Login richiesto'; end if;
  if p_ai_count < 0 or p_ai_count > p_player_count - 1 then
    raise exception 'Numero di PC non valido';
  end if;
  insert into risiko_it.games (code, host_id, scope_level, scope_key, label, player_count, missions)
  values (p_code, uid, p_scope_level, p_scope_key, p_label, p_player_count, p_missions)
  returning id into gid;

  insert into risiko_it.game_players (game_id, seat, user_id, name, color, is_ai)
  values (gid, 0, uid, left(coalesce(nullif(trim(p_name),''), 'Comandante'), 32), p_color, false);

  for i in 1..p_ai_count loop
    insert into risiko_it.game_players (game_id, seat, user_id, name, color, is_ai)
    values (gid, i, null, ai_names[i], ai_colors[((coalesce(array_position(ai_colors, p_color), 1) + i - 1) % 6) + 1], true);
  end loop;
  return gid;
end; $$;

revoke all on function risiko_it.create_game from public, anon;
grant execute on function risiko_it.create_game to authenticated;

-- ── RPC: entra in una partita tramite codice ───────────────────────────
create or replace function risiko_it.join_game(
  p_code text, p_name text, p_color text
) returns uuid language plpgsql security definer set search_path = public, risiko_it as $$
declare
  uid uuid := (select auth.uid());
  g risiko_it.games%rowtype;
  seat int;
  taken text[];
begin
  if uid is null then raise exception 'Login richiesto'; end if;
  select * into g from risiko_it.games where upper(code) = upper(trim(p_code)) for update;
  if not found then raise exception 'Codice partita non trovato'; end if;
  if g.status <> 'waiting' then raise exception 'La partita è già iniziata'; end if;
  if exists (select 1 from risiko_it.game_players where game_id = g.id and user_id = uid) then
    return g.id;
  end if;
  select count(*) into seat from risiko_it.game_players where game_id = g.id;
  if seat >= g.player_count then raise exception 'Partita al completo'; end if;
  select coalesce(array_agg(color), '{}') into taken from risiko_it.game_players where game_id = g.id;
  -- Se il colore richiesto è già occupato, assegna il primo colore libero
  if p_color = any(taken) then
    select c into p_color
    from unnest(array['rosso','blu','verde','oro','viola','avorio']) as c
    where not (c = any(taken)) limit 1;
    if p_color is null then raise exception 'Tutti i colori sono già assegnati'; end if;
  end if;
  insert into risiko_it.game_players (game_id, seat, user_id, name, color, is_ai)
  values (g.id, seat, uid, left(coalesce(nullif(trim(p_name),''), 'Comandante'), 32), p_color, false);
  return g.id;
end; $$;

revoke all on function risiko_it.join_game from public, anon;
grant execute on function risiko_it.join_game to authenticated;

-- ── RPC: avvia partita (salva lo stato iniziale generato dal client) ───
create or replace function risiko_it.start_game(
  p_game_id uuid, p_state jsonb
) returns int language plpgsql security definer set search_path = public, risiko_it as $$
declare
  uid uuid := (select auth.uid());
  n int;
begin
  if uid is null then raise exception 'Login richiesto'; end if;
  if not exists (select 1 from risiko_it.game_players where game_id = p_game_id and user_id = uid) then
    raise exception 'Non partecipi a questa partita';
  end if;
  select count(*) into n from risiko_it.game_players where game_id = p_game_id;
  update risiko_it.games
  set state = p_state, status = 'active', version = 1
  where id = p_game_id and status = 'waiting' and n = player_count;
  if not found then raise exception 'Partita non avviabile (posti insufficienti o già attiva)'; end if;
  return 1;
end; $$;

revoke all on function risiko_it.start_game from public, anon;
grant execute on function risiko_it.start_game to authenticated;

-- ── RPC: applica una mossa con blocco ottimistico + controllo turno ────
-- Il motore delle regole gira nel client; qui si garantisce che solo il
-- giocatore di turno (o un partecipante durante il turno del PC) possa
-- sovrascrivere lo stato, e solo sulla versione corrente.
create or replace function risiko_it.apply_move(
  p_game_id uuid, p_version int, p_next_state jsonb
) returns int language plpgsql security definer set search_path = public, risiko_it as $$
declare
  uid uuid := (select auth.uid());
  g risiko_it.games%rowtype;
  cur jsonb;
  cur_is_ai boolean;
  cur_user uuid;
begin
  if uid is null then raise exception 'Login richiesto'; end if;
  select * into g from risiko_it.games where id = p_game_id for update;
  if not found then raise exception 'Partita non trovata'; end if;
  if g.status <> 'active' then raise exception 'Partita non attiva'; end if;
  if g.version <> p_version then raise exception 'Stato aggiornato da un altro giocatore: ricarico'; end if;
  if not exists (select 1 from risiko_it.game_players where game_id = p_game_id and user_id = uid) then
    raise exception 'Non partecipi a questa partita';
  end if;
  cur := g.state -> 'players' -> (coalesce((g.state->>'current')::int, 0));
  cur_is_ai := coalesce((cur->>'isAI')::boolean, false);
  cur_user := nullif(cur->>'userId', '')::uuid;
  if not cur_is_ai and cur_user is distinct from uid then
    raise exception 'Non è il tuo turno';
  end if;
  if cur_is_ai and not exists (
    select 1 from risiko_it.game_players where game_id = p_game_id and user_id = uid and not is_ai
  ) then raise exception 'Non partecipi a questa partita'; end if;

  update risiko_it.games
  set state = p_next_state, version = p_version + 1,
      status = case when p_next_state->>'phase' = 'finished' then 'finished' else 'active' end
  where id = p_game_id;
  return p_version + 1;
end; $$;

revoke all on function risiko_it.apply_move from public, anon;
grant execute on function risiko_it.apply_move to authenticated;

-- ── RPC: abbandona una partita in attesa ───────────────────────────────
create or replace function risiko_it.leave_game(p_game_id uuid)
returns void language plpgsql security definer set search_path = public, risiko_it as $$
declare uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'Login richiesto'; end if;
  delete from risiko_it.game_players
  where game_id = p_game_id and user_id = uid
    and exists (select 1 from risiko_it.games where id = p_game_id and status = 'waiting');
end; $$;

revoke all on function risiko_it.leave_game from public, anon;
grant execute on function risiko_it.leave_game to authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- ESPOSIZIONE API (ADDITIVA: conserva tutti gli schemi già esposti)
-- ═══════════════════════════════════════════════════════════════════════
do $$
declare
  cfg text;
  cur text;
begin
  -- Su Supabase gli schemi esposti vivono in pg_db_role_setting
  -- (database + ruolo authenticator): leggiamo e riappendiamo senza
  -- sovrascrivere quelli già presenti.
  select string_agg(x, '') into cfg
  from (
    select unnest(s.setconfig) as x
    from pg_db_role_setting s
    join pg_roles r on r.oid = s.setrole and r.rolname = 'authenticator'
    where s.setdatabase = (select oid from pg_database where datname = current_database())
  ) t
  where x like 'pgrst.db_schemas=%';
  if cfg is null then
    select string_agg(x, '') into cfg
    from (select unnest(rolconfig) as x from pg_roles where rolname = 'authenticator') t
    where x like 'pgrst.db_schemas=%';
  end if;
  cur := replace(coalesce(cfg, ''), 'pgrst.db_schemas=', '');
  if cur = '' then cur := 'public, graphql_public'; end if;
  if not exists (select 1 from unnest(string_to_array(cur, ',')) s where btrim(s) = 'risiko_it') then
    execute format('alter role authenticator in database %I set pgrst.db_schemas = %L',
                   current_database(), cur || ', risiko_it');
  end if;
end $$;
notify pgrst, 'reload config';

-- ═══════════════════════════════════════════════════════════════════════
-- REALTIME (ADDITIVO: abilita gli aggiornamenti live della partita)
-- ═══════════════════════════════════════════════════════════════════════
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'risiko_it' and tablename = 'games'
  ) then
    alter publication supabase_realtime add table risiko_it.games;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'risiko_it' and tablename = 'game_players'
  ) then
    alter publication supabase_realtime add table risiko_it.game_players;
  end if;
end $$;
