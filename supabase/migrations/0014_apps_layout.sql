-- statusboard 0014: Gary arranges the tiles of the Apps tab himself (his ask, 29/12/26: "a grid that
-- i can rearrange the cards on the apps tab myself. so the cards snap into place").
-- Applied 29/12/26 by the localllm-worldsim channel, before the page of v0.16.0 went live.
--
-- In plain words:
--   * board.apps_layout holds one layout for each member: the sections in order, how many tiles go
--     across in each on a wide screen, and which tile ids sit in which row. The rig and the phone
--     read the same one.
--   * It is a table of its own, so nothing about a tile (its name, link or line) can change through it,
--     and a hand-written section or sort_order in board.apps never overwrites his order. Those two
--     now only place a tile that his layout does not have yet: at the end of its section.
--   * public.board_apps_arrange is the page's only write. It is for members only, writes the signed-in
--     member's own row and nothing else, and refuses anything that is not a layout.
--   * public.board_apps passes his layout on. Nothing else in it changes, and its grants stay.
--   * To go back to the order in board.apps: delete from board.apps_layout where uid = <member>;
begin;

-- True for a list of 1 to 12 sections, each {name, across, rows} and nothing more: a name of its own,
-- 4, 5 or 6 across, and at most 60 rows of 1 to that many tile ids, no id twice. An id that board.apps
-- does not know is let through, since a tile may go while he is moving others; the page skips it.
create function board.apps_layout_ok(p jsonb)
returns boolean
language plpgsql
immutable
set search_path = board, pg_temp
as $$
declare
  s jsonb;
  r jsonb;
  v_names text[] := '{}';
  v_ids text[] := '{}';
  v_row text[];
begin
  if jsonb_typeof(p) is distinct from 'array' or jsonb_array_length(p) not between 1 and 12 or length(p::text) > 20000 then return false; end if;
  for s in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(s) <> 'object' or (select array_agg(k order by k) from jsonb_object_keys(s) k) is distinct from array['across', 'name', 'rows'] then return false; end if;
    if jsonb_typeof(s->'name') <> 'string' or length(s->>'name') not between 1 and 40 or s->>'name' = any (v_names) then return false; end if;
    v_names := v_names || (s->>'name');
    if s->'across' not in ('4'::jsonb, '5'::jsonb, '6'::jsonb) then return false; end if;
    if jsonb_typeof(s->'rows') <> 'array' or jsonb_array_length(s->'rows') > 60 then return false; end if;
    for r in select * from jsonb_array_elements(s->'rows') loop
      if jsonb_typeof(r) <> 'array' or jsonb_array_length(r) not between 1 and (s->>'across')::int then return false; end if;
      if exists (select 1 from jsonb_array_elements(r) x where jsonb_typeof(x) <> 'string' or x #>> '{}' !~ '^[a-z0-9][a-z0-9_-]{0,39}$') then return false; end if;
      select array_agg(x) into v_row from jsonb_array_elements_text(r) x;
      v_ids := v_ids || v_row;
    end loop;
  end loop;
  return cardinality(v_ids) = (select count(distinct x) from unnest(v_ids) x);
end;
$$;
revoke all on function board.apps_layout_ok(jsonb) from public, anon, authenticated;

create table board.apps_layout (
  uid      uuid primary key references board.members(uid) on delete cascade,
  layout   jsonb not null check (board.apps_layout_ok(layout)),
  saved_at timestamptz not null default now()
);
alter table board.apps_layout enable row level security;
revoke all on board.apps_layout from public, anon, authenticated;
comment on table board.apps_layout is 'statusboard Apps tab: where each member put the tiles, written by public.board_apps_arrange only. A tile it does not have goes to the end of its board.apps section.';

-- The page's one write. It answers with the layout as kept, and the page shows an order as saved only
-- when that is the order it sent.
create function public.board_apps_arrange(p_layout jsonb)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_kept jsonb;
begin
  if not exists (select 1 from board.members where uid = v_uid) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if board.apps_layout_ok(p_layout) is not true then
    raise exception 'not a layout' using errcode = '22023';
  end if;
  insert into board.apps_layout as l (uid, layout, saved_at) values (v_uid, p_layout, now())
    on conflict (uid) do update set layout = excluded.layout, saved_at = excluded.saved_at
    returning l.layout into v_kept;
  return v_kept;
end;
$$;
revoke all on function public.board_apps_arrange(jsonb) from public, anon;
grant execute on function public.board_apps_arrange(jsonb) to authenticated;
comment on function public.board_apps_arrange(jsonb) is 'statusboard Apps tab: keeps the signed-in member''s own order of the tiles. Members only. Changes no tile.';

create or replace function public.board_apps()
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
        'id', id, 'name', name, 'section', section, 'link', link, 'rig_link', rig_link, 'no_link', no_link, 'live', live, 'card', card,
        'line', line, 'version', line_version, 'to_test', to_test, 'by', line_by, 'at', line_at) order by sort_order, id)
      from board.apps), '[]'::jsonb),
    'live', v_live,
    'layout', (select layout from board.apps_layout where uid = v_uid),
    'now', now());
end;
$$;
revoke all on function public.board_apps() from public, anon;
grant execute on function public.board_apps() to authenticated;

commit;
notify pgrst, 'reload schema';
