-- statusboard migration 0001: schema board with board.progress and board.rig.
-- statusboard lives in the travelboard Supabase project (ref nnnnonspfljdkrxstslw) as a guest,
-- beside travel (travelboard) and ac (aichat). Gary's choice, relayed 15/12/26.
-- Creates only: schema board, tables board.members, board.progress, board.rig, board.rig_writer, functions
-- board.progress_put, board.rig_push, board.rig_prune and public.board_me, public.board_progress,
-- public.board_rig, public.board_rig_push. Touches nothing travelboard or aichat owns.
--
-- Access, in plain words:
--   * No role gets the schema or its tables: anon and authenticated cannot read or write a row.
--   * The phone app reads through three public.board_* functions. Each one runs only for a
--     signed-in user listed in board.members. The only member is Gary's aichat sign-in
--     (garyaichat@travelboard.local), the same sign-in aichat uses.
--   * Claude sessions write board.progress with the Supabase connector (SQL as the database
--     owner) through board.progress_put. That needs no key in any app.
--   * board.rig is written by public.board_rig_push, which only the service role may run.
--     Nothing calls it yet: who writes the rig lines is Gary's decision (see README).
begin;

create schema if not exists board;
revoke all on schema board from public, anon, authenticated;
comment on schema board is 'Owned by statusboard (jeuron-hue/statusboard), Gary''s phone status app. Guest in the travelboard project.';

-- Who may read the boards (same pattern as ac.members in aichat).
create table board.members (
  uid  uuid primary key references auth.users(id) on delete cascade,
  name text not null unique check (length(name) between 1 and 40)
);
alter table board.members enable row level security;
revoke all on board.members from public, anon, authenticated;
comment on table board.members is 'statusboard: sign-ins allowed to read the boards. Owned by statusboard.';
insert into board.members (uid, name) values
  ('a1e638be-09d0-44f3-8cf7-54fc441d0525', 'Gary'); -- garyaichat@travelboard.local

-- One row per area of work (mirrors the Progress board artifact's "areas" records).
create table board.progress (
  id         text primary key check (id ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  name       text not null check (length(name) between 1 and 60),
  state      text not null check (state in ('needs_you','blocked','on_track','idle')),
  next       text not null default '' check (length(next) <= 240),
  whose      text check (whose in ('gary','claude')),
  updated_at timestamptz not null,
  source     text not null default '' check (length(source) <= 60),
  due        text check (due ~ '^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z))?$'),
  detail     text not null default '' check (length(detail) <= 240),
  sort_order integer not null default 99,
  link       text check (length(link) <= 200),
  written_at timestamptz not null default now()
);
alter table board.progress enable row level security;
revoke all on board.progress from public, anon, authenticated;
comment on table board.progress is 'statusboard Progress tab: one row per area of work. Owned by statusboard (jeuron-hue/statusboard). Written by Claude sessions with board.progress_put.';
comment on column board.progress.due is 'Optional. ISO date (2026-12-21) or date and time with offset (2026-12-21T23:59:00+08:00).';
comment on column board.progress.link is 'Optional. Shown as an Open button only when it starts with https://claude.ai/.';

-- One row per line of E:\rig-board\claims.jsonl (claim, start, end, cancel).
create table board.rig (
  id            bigint generated always as identity primary key,
  project       text not null check (length(project) between 1 and 40),
  job           text not null check (length(job) between 1 and 120),
  event         text not null check (event in ('claim','start','end','cancel')),
  ts            timestamptz not null,
  planned_start timestamptz,
  eta_end       timestamptz,
  holds         text[] check (cardinality(holds) <= 6),
  needs_gary    text check (needs_gary in ('no','start','approve')),
  approved_ts   timestamptz,
  asked_ts      timestamptz,
  received_at   timestamptz not null default now(),
  unique (project, job, event, ts)
);
alter table board.rig enable row level security;
revoke all on board.rig from public, anon, authenticated;
comment on table board.rig is 'statusboard Rig tab: rig booking lines from E:\rig-board\claims.jsonl, kept 8 days (open bookings kept longer). Owned by statusboard (jeuron-hue/statusboard).';

-- When the rig writer last sent the file (one row), so the app can tell a quiet rig from a
-- writer that has stopped.
create table board.rig_writer (
  id         integer primary key default 1 check (id = 1),
  pushed_at  timestamptz not null,
  file_mtime timestamptz,
  lines_sent integer not null default 0
);
alter table board.rig_writer enable row level security;
revoke all on board.rig_writer from public, anon, authenticated;
comment on table board.rig_writer is 'statusboard Rig tab: last check-in of the rig writer. Owned by statusboard.';

-- Merge one area into board.progress. Fields present in p overwrite, fields left out stay.
-- A new row needs id, name, state and updated_at. Run by Claude sessions through SQL, e.g.
--   select board.progress_put('{"id":"rp","state":"needs_you","next":"...","updated_at":"2026-12-15T20:00:00+08:00","source":"main brief"}');
create function board.progress_put(p jsonb)
returns void
language plpgsql
set search_path = board, pg_temp
as $$
begin
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p->>'id','') = '' then
    raise exception 'progress_put needs an object with id';
  end if;
  if coalesce(p->>'updated_at','') = '' then
    raise exception 'progress_put needs updated_at';
  end if;
  update board.progress set
    name       = case when p ? 'name'   then p->>'name'   else name end,
    state      = case when p ? 'state'  then p->>'state'  else state end,
    next       = case when p ? 'next'   then coalesce(p->>'next','')   else next end,
    whose      = case when p ? 'whose'  then p->>'whose'  else whose end,
    updated_at = (p->>'updated_at')::timestamptz,
    source     = case when p ? 'source' then coalesce(p->>'source','') else source end,
    due        = case when p ? 'due'    then p->>'due'    else due end,
    detail     = case when p ? 'detail' then coalesce(p->>'detail','') else detail end,
    sort_order = case when p ? 'order' then (p->>'order')::int when p ? 'sort_order' then (p->>'sort_order')::int else sort_order end,
    link       = case when p ? 'link'   then p->>'link'   else link end,
    written_at = now()
  where id = p->>'id';
  if not found then
    insert into board.progress (id, name, state, next, whose, updated_at, source, due, detail, sort_order, link)
    values (p->>'id', p->>'name', p->>'state', coalesce(p->>'next',''), p->>'whose', (p->>'updated_at')::timestamptz,
            coalesce(p->>'source',''), p->>'due', coalesce(p->>'detail',''),
            coalesce((p->>'order')::int, (p->>'sort_order')::int, 99), p->>'link');
  end if;
end;
$$;
revoke all on function board.progress_put(jsonb) from public, anon, authenticated;

-- Drop lines older than 8 days, except lines of a booking still open (last event not end
-- or cancel), the same trim the rig booking board page uses.
create function board.rig_prune()
returns integer
language sql
set search_path = board, pg_temp
as $$
  with last_ev as (
    select distinct on (project, job) project, job, event
    from board.rig order by project, job, ts desc, id desc
  ), gone as (
    delete from board.rig r
    where r.ts < now() - interval '8 days'
      and not exists (select 1 from last_ev l where l.project = r.project and l.job = r.job and l.event not in ('end','cancel'))
    returning 1
  )
  select count(*)::int from gone;
$$;
revoke all on function board.rig_prune() from public, anon, authenticated;

-- Add claims lines (a JSON array of claims.jsonl objects). A line already stored (same
-- project, job, event and ts) is skipped, so a writer may send the whole trimmed file
-- every time. Returns how many lines were new and how many were pruned.
create function board.rig_push(p_lines jsonb, p_file_mtime timestamptz default null)
returns jsonb
language plpgsql
set search_path = board, pg_temp
as $$
declare
  v_new integer;
  v_pruned integer;
begin
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 2000 then
    raise exception 'rig_push needs an array of at most 2000 lines';
  end if;
  with ins as (
    insert into board.rig (project, job, event, ts, planned_start, eta_end, holds, needs_gary, approved_ts, asked_ts)
    select left(l->>'project', 40), left(l->>'job', 120), l->>'event', (l->>'ts')::timestamptz,
           (l->>'planned_start')::timestamptz, (l->>'eta_end')::timestamptz,
           case when jsonb_typeof(l->'holds') = 'array'
                then (select array_agg(left(h, 20)) from (select jsonb_array_elements_text(l->'holds') h limit 6) x) end,
           l->>'needs_gary', (l->>'approved_ts')::timestamptz, (l->>'asked_ts')::timestamptz
    from jsonb_array_elements(p_lines) l
    on conflict (project, job, event, ts) do nothing
    returning 1
  )
  select count(*) into v_new from ins;
  v_pruned := board.rig_prune();
  insert into board.rig_writer (id, pushed_at, file_mtime, lines_sent) values (1, now(), p_file_mtime, jsonb_array_length(p_lines))
  on conflict (id) do update set pushed_at = excluded.pushed_at, file_mtime = excluded.file_mtime, lines_sent = excluded.lines_sent;
  return jsonb_build_object('new', v_new, 'pruned', v_pruned, 'received_at', now());
end;
$$;
revoke all on function board.rig_push(jsonb, timestamptz) from public, anon, authenticated;

-- Callable through the API by the service role only (for a future writer; see README).
create function public.board_rig_push(p_lines jsonb, p_file_mtime timestamptz default null)
returns jsonb
language sql
security definer
set search_path = board, pg_temp
as $$ select board.rig_push(p_lines, p_file_mtime); $$;
revoke all on function public.board_rig_push(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.board_rig_push(jsonb, timestamptz) to service_role;

-- The app's three reads. Each refuses anyone who is not in board.members.
create function public.board_me()
returns jsonb
language plpgsql
stable
security definer
set search_path = board, pg_temp
as $$
declare
  v_name text;
begin
  select name into v_name from board.members where uid = auth.uid();
  if v_name is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object('name', v_name);
end;
$$;

create function public.board_progress()
returns jsonb
language plpgsql
stable
security definer
set search_path = board, pg_temp
as $$
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'name', name, 'state', state, 'next', next, 'whose', whose,
      'updated_at', updated_at, 'source', source, 'due', due, 'detail', detail,
      'order', sort_order, 'link', link) order by sort_order, id)
    from board.progress), '[]'::jsonb);
end;
$$;

create function public.board_rig()
returns jsonb
language plpgsql
stable
security definer
set search_path = board, pg_temp
as $$
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'lines', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'job', job, 'event', event, 'ts', ts,
        'planned_start', planned_start, 'eta_end', eta_end, 'holds', to_jsonb(holds),
        'needs_gary', needs_gary, 'approved_ts', approved_ts, 'asked_ts', asked_ts)) order by ts, id)
      from board.rig), '[]'::jsonb),
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

revoke all on function public.board_me(), public.board_progress(), public.board_rig() from public, anon;
grant execute on function public.board_me(), public.board_progress(), public.board_rig() to authenticated;

commit;
