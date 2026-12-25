-- statusboard 0009: failures stay visible on the Rig tab.
-- Applied 25/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_rig_failures.
--
-- In plain words:
--   * board.rig gains rc, the exit code on a job's end line: 0 went well, anything else failed,
--     null means the rig gave none. bigint, since Windows gives codes such as 3221225786.
--   * board.rig_push stores rc, and fills it in on an end line that was stored without one, so
--     the jobs already here get theirs from the rig's next send. A stored rc never changes.
--   * board.rig_session_fails keeps each failed attempt of a Claude session. The rig keeps one
--     file per session, so a restart under the same name wipes the failed state there. An
--     attempt is known by project, session and the time it failed, as the rig wrote it: the same
--     failure sent again and again stays one row, and a second failure is a second row.
--   * An attempt is dropped 8 days after it failed, as finished jobs are, but never while the
--     rig still sends it.
--   * public.board_rig() returns rc with the lines. Its sessions are the rig's set as before,
--     with every failed row taken from board.rig_session_fails, so none shows twice.
--   * The rig's doors keep their names, arguments and token check, so the sender in place goes on
--     working, with or without rc.
begin;

alter table board.rig add column rc bigint check (rc is null or event = 'end');
comment on column board.rig.rc is 'Exit code of a job, on its end line only. 0 went well, anything else failed, null not given.';

create or replace function board.rig_push(p_lines jsonb, p_file_mtime timestamptz default null)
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
  -- New lines and lines stored before rc was sent are filled in the same way.
  update board.rig r set rc = x.rc
    from (select left(l->>'project', 40) project, left(l->>'job', 120) job, (l->>'ts')::timestamptz ts,
                 case when l->>'rc' ~ '^-?[0-9]{1,12}$' then (l->>'rc')::bigint end rc
            from jsonb_array_elements(p_lines) l
           where l->>'event' = 'end' and jsonb_typeof(l->'rc') = 'number') x
   where r.event = 'end' and r.rc is null and x.rc is not null
     and r.project = x.project and r.job = x.job and r.ts = x.ts;
  v_pruned := board.rig_prune();
  insert into board.rig_writer (id, pushed_at, file_mtime, lines_sent) values (1, now(), p_file_mtime, jsonb_array_length(p_lines))
  on conflict (id) do update set pushed_at = excluded.pushed_at, file_mtime = excluded.file_mtime, lines_sent = excluded.lines_sent;
  return jsonb_build_object('new', v_new, 'pruned', v_pruned, 'received_at', now());
end;
$$;

create table board.rig_session_fails (
  project   text not null check (length(project) between 1 and 40),
  session   text not null check (length(session) between 1 and 60),
  failed_at timestamptz not null,
  step      text check (length(step) between 1 and 60),
  started   timestamptz,
  ts        timestamptz not null,
  ended     timestamptz,
  progress  text check (length(progress) between 1 and 60),
  waits_for text check (length(waits_for) between 1 and 120),
  next      text check (length(next) between 1 and 120),
  seen_at   timestamptz not null default now(),
  primary key (project, session, failed_at)
);
alter table board.rig_session_fails enable row level security;
revoke all on board.rig_session_fails from public, anon, authenticated;
comment on table board.rig_session_fails is 'statusboard Rig tab: failed attempts of Claude sessions on the rig, kept 8 days after they failed, also when the session starts again. Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.rig_session_fails.failed_at is 'The rig''s own ended time, or ts when it gave none, uncut: it tells one attempt from another.';
comment on column board.rig_session_fails.seen_at is 'When the rig last sent this attempt.';

insert into board.rig_session_fails (project, session, failed_at, step, started, ts, ended, progress, waits_for, next)
select project, session, coalesce(ended, ts), step, started, ts, ended, progress, waits_for, next
  from board.rig_sessions where state = 'failed';

create or replace function public.board_rig_sessions_push_token(p_token text, p_sessions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer; v_sessions integer;
begin
  if p_token is null or length(p_token) < 32 or length(p_token) > 200 then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- the row lock this takes also makes two sends at once wait for each other
  update board.rig_tokens set last_used_at = now()
   where token_sha256 = sha256(convert_to(p_token, 'UTF8'))
   returning id into v_id;
  if v_id is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_sessions is null or jsonb_typeof(p_sessions) <> 'array' or jsonb_array_length(p_sessions) > 50 then
    raise exception 'sessions must be an array of at most 50' using errcode = '22023';
  end if;
  delete from board.rig_sessions where true; -- the API refuses a delete with no where clause
  -- The two clocks can differ a little: a time just ahead of the server's is cut to now.
  -- least() skips nulls, so a missing ended has to stay out of it or it would turn into now.
  insert into board.rig_sessions (project, session, step, state, started, ts, ended, progress, waits_for, next)
  select distinct on (left(j->>'project', 40), left(j->>'session', 60))
         left(j->>'project', 40), left(j->>'session', 60), nullif(left(j->>'step', 60), ''), j->>'state',
         (j->>'started')::timestamptz,
         case when j->>'ts' is not null then least((j->>'ts')::timestamptz, now()) end,
         case when j->>'ended' is not null and j->>'state' in ('finished','failed') then least((j->>'ended')::timestamptz, now()) end,
         nullif(left(j->>'progress', 60), ''), nullif(left(j->>'waits_for', 120), ''), nullif(left(j->>'next', 120), '')
    from jsonb_array_elements(p_sessions) j
   order by left(j->>'project', 40), left(j->>'session', 60), (j->>'ts')::timestamptz desc nulls last;
  get diagnostics v_sessions = row_count;
  -- Keep each failure. The key is the rig's own time, uncut: a cut one moves with each send.
  insert into board.rig_session_fails as f (project, session, failed_at, step, started, ts, ended, progress, waits_for, next, seen_at)
  select s.project, s.session, x.failed_at, s.step, s.started, s.ts, s.ended, s.progress, s.waits_for, s.next, now()
    from board.rig_sessions s
    join (select distinct on (left(j->>'project', 40), left(j->>'session', 60))
                 left(j->>'project', 40) project, left(j->>'session', 60) session,
                 coalesce((j->>'ended')::timestamptz, (j->>'ts')::timestamptz) failed_at
            from jsonb_array_elements(p_sessions) j
           order by left(j->>'project', 40), left(j->>'session', 60), (j->>'ts')::timestamptz desc nulls last) x
      using (project, session)
   where s.state = 'failed'
  on conflict (project, session, failed_at) do update set
    step = excluded.step, started = excluded.started, ts = excluded.ts, ended = excluded.ended,
    progress = excluded.progress, waits_for = excluded.waits_for, next = excluded.next, seen_at = excluded.seen_at;
  delete from board.rig_session_fails where failed_at < now() - interval '8 days' and seen_at < now();
  update board.rig_writer set sessions_at = now() where id = 1;
  return jsonb_build_object('sessions', v_sessions, 'received_at', now());
end;
$$;
comment on function public.board_rig_sessions_push_token(text, jsonb) is 'statusboard: the rig sends its Claude sessions with its rig token. Replaces the sessions set and keeps the failed ones.';

create or replace function public.board_rig()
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
        'needs_gary', needs_gary, 'approved_ts', approved_ts, 'asked_ts', asked_ts, 'rc', rc)) order by ts, id)
      from board.rig), '[]'::jsonb),
    'alive', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'job', job, 'state', state, 'ts', ts, 'progress', progress)) order by project, job)
      from board.rig_alive), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'session', session, 'step', step, 'state', state, 'started', started, 'ts', ts,
        'ended', ended, 'progress', progress, 'waits_for', waits_for, 'next', next)) order by project, session, ts)
      from (select project, session, step, state, started, ts, ended, progress, waits_for, next
              from board.rig_sessions where state <> 'failed'
            union all
            select project, session, step, 'failed', started, ts, ended, progress, waits_for, next
              from board.rig_session_fails) s), '[]'::jsonb),
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb, 'alive_at', alive_at, 'sessions_at', sessions_at) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
