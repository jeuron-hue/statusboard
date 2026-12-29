-- statusboard 0012: the Apps tab. One tile for each app, list and page of Gary's: its name, a
-- link that opens it, and one or two sentences on how it stands (Gary, 29/12/26).
-- NOT APPLIED when this file was written: the localllm-worldsim channel applies it, and then
-- adds the rows. This repo is public, so it holds no private link and no status text.
--
-- In plain words:
--   * board.apps is the list itself, one row per tile. A new app is a new row, never a release.
--   * A tile gets its words from up to three places:
--       line     one or two sentences written by the project that looks after the app (writer).
--       live     the page asks the app's own tables through board_apps: shop, travel or aichat.
--                news is worked out by the page from the News tab's own read, board_news.
--       card     the id of a Progress card. The page shows that card's next line. It is read by
--                the page from board_progress; nothing here writes board.progress.
--   * board.app_line is the one way to write a line. It changes that line only, stamps the time
--     itself and refuses anything it does not recognise, saying what to do.
--   * board.app_lines is for the morning check: who wrote which line, when, for which version.
--   * public.board_apps is the page's read: members only, like the other board_* functions.
--     It only ever reads schemas shop, travel and ac, which statusboard does not own. Each is
--     read on its own, so when one fails only that tile goes dark.
--   * What leaves: Market list counts and the three newest names left to buy, from the signed-in
--     member's own list and the Shared list, never another person's list. Travelboard counts and
--     dates of the member's own entries, never their text, photos or places. AI chat counts and
--     the time of the last reply, never any chat text.
begin;

create table board.apps (
  id           text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name         text not null check (length(name) between 1 and 40),
  section      text not null check (length(section) between 1 and 40),
  sort_order   integer not null default 99,
  link         text check (length(link) <= 300 and link ~ '^https://[a-z0-9.-]+/[^\s@%]*$'),
  no_link      text check (length(no_link) between 1 and 20),
  live         text check (live in ('shop', 'travel', 'aichat', 'news')),
  card         text check (card ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  writer       text check (length(writer) between 1 and 40),
  line         text check (length(line) between 1 and 200),
  line_version text check (line_version ~ '^v\d+\.\d+\.\d+$'),
  to_test      boolean not null default false,
  line_by      text,
  line_at      timestamptz,
  check ((line is null) = (line_at is null) and (line is null) = (line_by is null)),
  check (line is null or writer is not null)
);
alter table board.apps enable row level security;
revoke all on board.apps from public, anon, authenticated;
comment on table board.apps is 'statusboard Apps tab: one row per tile. Add an app with an insert, no release needed. Write its line only with board.app_line. Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.apps.link is 'Where the tile opens. Null while there is nothing to open; no_link then says why in a word or two.';
comment on column board.apps.live is 'Which of the app''s own tables board_apps reads for this tile: shop, travel or aichat. news: the page uses the News tab''s read.';
comment on column board.apps.card is 'Id of the board.progress card whose next line this tile shows. Read only.';
comment on column board.apps.writer is 'The project that writes this tile''s line, by its relay name. Null when nobody does.';
comment on column board.apps.to_test is 'True when the line is about a test that waits for Gary.';

-- Gary signs in to Travelboard with another account than aichat, Market list and statusboard.
-- It is set by hand on his row, so his entries are never matched by a name.
alter table board.members add column travel_uid uuid references auth.users(id) on delete set null;
comment on column board.members.travel_uid is 'This member''s Travelboard sign-in, whose entries the Apps tab counts.';

-- Write one tile's line. Meant for the Supabase connector, one statement:
--   select board.app_line(app => 'retouch', writer => 'Retouch', version => 'v0.0.0', to_test => true, line => 'One or two sentences.');
-- The writer is the app's own; Duet localllm-worldsim may correct any line.
create function board.app_line(app text, writer text, line text, to_test boolean, version text default null)
returns text
language plpgsql
set search_path = board, pg_temp
as $$
declare
  c_corrector constant text := 'Duet localllm-worldsim';
  v_row board.apps;
  v_by text;
  v_line text := btrim(app_line.line);
  v_version text := 'v' || ltrim(btrim(app_line.version), 'vV');
begin
  select * into v_row from board.apps a where a.id = lower(btrim(app_line.app));
  if not found then
    raise exception 'no app with id "%". Use one of: %', app_line.app,
      (select coalesce(string_agg(a.id, ', ' order by a.id), 'none yet') from board.apps a where a.writer is not null);
  end if;
  if v_row.writer is null then
    raise exception '% has no written line: its tile reads % by itself. Nothing to write.', v_row.name,
      case when v_row.card is not null then 'the Progress card ' || v_row.card else 'the app''s own data' end;
  end if;
  select w into v_by from (values (v_row.writer), (c_corrector)) x(w) where lower(w) = lower(btrim(app_line.writer)) limit 1;
  if v_by is null then
    raise exception '"%" does not write the line of %. Its writer is "%": use that name if you are that project, or ask it to write the line.', app_line.writer, v_row.name, v_row.writer;
  end if;
  if coalesce(v_line, '') = '' then
    raise exception 'the line is empty. Write one or two sentences; when no test is left, say so and set to_test => false.';
  end if;
  if length(v_line) > 200 then
    raise exception 'the line has % characters, the tile fits 200. Cut it to one or two short sentences.', length(v_line);
  end if;
  if v_line ~ '[\n\r\t]' or position(chr(8212) in v_line) > 0 then
    raise exception 'write the line as plain sentences: no line breaks, tabs or em dashes.';
  end if;
  if app_line.to_test is null then
    raise exception 'set to_test => true when a test waits for Gary, false when none does.';
  end if;
  if v_version !~ '^v\d+\.\d+\.\d+$' then
    raise exception 'version "%" is not like v1.2.3. Leave version out if there is none.', app_line.version;
  end if;
  update board.apps a
     set line = v_line, line_version = v_version, to_test = app_line.to_test, line_by = v_by, line_at = now()
   where a.id = v_row.id;
  return format('%s: line saved %s hrs', v_row.name, to_char(now() at time zone 'Asia/Singapore', 'DD/MM/YY HH24MI'));
end;
$$;
revoke all on function board.app_line(text, text, text, boolean, text) from public, anon, authenticated;
comment on function board.app_line(text, text, text, boolean, text) is 'statusboard Apps tab: write one tile''s line. Refuses an unknown app or writer and an empty or overlong text, and says what to do.';

-- For the morning check: every tile that has a writer, with its line as it stands.
create function board.app_lines()
returns table (id text, name text, version text, line text, to_test boolean, writer text, written_by text, written_at timestamptz)
language sql
stable
set search_path = board, pg_temp
as $$
  select a.id, a.name, a.line_version, a.line, a.to_test, a.writer, a.line_by, a.line_at
    from board.apps a where a.writer is not null order by a.sort_order, a.id;
$$;
revoke all on function board.app_lines() from public, anon, authenticated;

-- The three reads of other apps' tables. Counts, dates and, for Market list, the newest names.
create function board.app_live_shop(p_uid uuid)
returns jsonb
language sql
stable
set search_path = board, pg_temp
as $$
  with mine as (
    select i.text, i.created_at, i.ticked_at, l.owner is null as shared,
           i.removed_at is null and i.bought_at is null as on_list,
           greatest(i.created_at, i.ticked_at, i.removed_at, i.bought_at) as changed
      from shop.items i join shop.lists l on l.id = i.list_id
     where l.closed_at is null and (l.owner = p_uid or l.owner is null)
  )
  select jsonb_build_object(
    'left', count(*) filter (where on_list and ticked_at is null),
    'shared', count(*) filter (where on_list and ticked_at is null and shared),
    'basket', count(*) filter (where on_list and ticked_at is not null),
    'newest', (select coalesce(jsonb_agg(n.text order by n.created_at desc), '[]'::jsonb)
                 from (select m.text, m.created_at from mine m where m.on_list and m.ticked_at is null
                        order by m.created_at desc limit 3) n),
    'changed', max(changed))
  from mine;
$$;
revoke all on function board.app_live_shop(uuid) from public, anon, authenticated;

create function board.app_live_travel(p_uid uuid)
returns jsonb
language sql
stable
set search_path = board, pg_temp
as $$
  select jsonb_build_object(
    'entries', count(*),
    'week', count(*) filter (where captured_at > now() - interval '7 days'),
    'newest', max(local_date))
  from travel.captures where owner = p_uid and deleted_at is null;
$$;
revoke all on function board.app_live_travel(uuid) from public, anon, authenticated;

create function board.app_live_aichat(p_uid uuid)
returns jsonb
language sql
stable
set search_path = board, pg_temp
as $$
  select jsonb_build_object(
    'week', count(*) filter (where at > now() - interval '7 days'),
    'models', count(distinct model) filter (where at > now() - interval '7 days'),
    'last', max(at))
  from ac.usage where owner = p_uid;
$$;
revoke all on function board.app_live_aichat(uuid) from public, anon, authenticated;

-- The page's read. Each live read is tried on its own: one that fails comes back as
-- {"failed": true}, and only its tile goes dark.
create function public.board_apps()
returns jsonb
language plpgsql
stable
security definer
set search_path = board, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_travel uuid;
  v_live jsonb := '{}'::jsonb;
begin
  select travel_uid into v_travel from board.members where uid = v_uid;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  begin v_live := v_live || jsonb_build_object('shop', board.app_live_shop(v_uid));
  exception when others then v_live := v_live || '{"shop": {"failed": true}}'; end;
  begin
    if v_travel is null then raise exception 'no Travelboard sign-in set'; end if;
    v_live := v_live || jsonb_build_object('travel', board.app_live_travel(v_travel));
  exception when others then v_live := v_live || '{"travel": {"failed": true}}'; end;
  begin v_live := v_live || jsonb_build_object('aichat', board.app_live_aichat(v_uid));
  exception when others then v_live := v_live || '{"aichat": {"failed": true}}'; end;
  return jsonb_build_object(
    'apps', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'section', section, 'link', link, 'no_link', no_link, 'live', live, 'card', card,
        'line', line, 'version', line_version, 'to_test', to_test, 'by', line_by, 'at', line_at) order by sort_order, id)
      from board.apps), '[]'::jsonb),
    'live', v_live,
    'now', now());
end;
$$;
revoke all on function public.board_apps() from public, anon;
grant execute on function public.board_apps() to authenticated;
comment on function public.board_apps() is 'statusboard Apps tab: the tiles, their written lines and three live reads, members only.';

commit;
notify pgrst, 'reload schema';
