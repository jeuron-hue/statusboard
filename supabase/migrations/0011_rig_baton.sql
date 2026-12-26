-- statusboard 0011: who has the baton on the rig (Local LLM and World Sim, 26/12/26).
-- For the travelboard project (ref nnnnonspfljdkrxstslw), where its migration name is
-- statusboard_rig_baton. The page and the rig sender in place work before and after it.
--
-- In plain words:
--   * board.rig_sessions gains worker (who does the work), since (when the baton last passed),
--     start_by (when a queued line should have started) and signs (false when nothing rewrites
--     its time every 5 minutes; null means it is signed). All may be missing, as in the lines
--     the rig sends today. board.rig_session_fails gains worker and since.
--   * board.rig_workers holds, for each worker that looks for work by itself, when it last
--     looked and when it looks next, so the page can say it is idle. Each send replaces the set.
--     board.rig_writer gains workers_at: when the rig last sent that set.
--   * public.board_rig_workers_push_token is its door, checked with the same rig token. It
--     replaces that set and nothing else, and reads nothing back.
--   * The sessions door stores the new fields, and public.board_rig() returns them. Both keep
--     their names, arguments and checks.
--   * No stored row changes and nothing is removed.
--   * holds in board.rig needs no change: it takes any words, so heavy and heavy-ok fit.
begin;

alter table board.rig_sessions
  add column worker   text check (length(worker) between 1 and 40),
  add column since    timestamptz,
  add column start_by timestamptz check (start_by is null or state = 'queued'),
  add column signs    boolean;
comment on column board.rig_sessions.worker is 'Who does the work: claude-rig, claude-rig window or World Sim rig. Null on lines written the older way.';
comment on column board.rig_sessions.since is 'When the baton last passed. The state and waits_for say to whom.';
comment on column board.rig_sessions.start_by is 'Queued lines only: when it should have started.';
comment on column board.rig_sessions.signs is 'false when nothing rewrites ts every 5 minutes, so an old ts says nothing. Null means it is signed.';
alter table board.rig_session_fails
  add column worker text check (length(worker) between 1 and 40),
  add column since  timestamptz;

create table board.rig_workers (
  project   text not null check (length(project) between 1 and 40),
  worker    text not null check (length(worker) between 1 and 40),
  ts        timestamptz not null,
  next_look timestamptz,
  primary key (project, worker)
);
alter table board.rig_workers enable row level security;
revoke all on board.rig_workers from public, anon, authenticated;
comment on table board.rig_workers is 'statusboard Rig tab: when each worker on the rig last looked for work, replaced on each send by tools/rig_alive.py. Owned by statusboard (jeuron-hue/statusboard).';

alter table board.rig_writer add column workers_at timestamptz;
comment on column board.rig_writer.workers_at is 'When the rig last sent its workers (an empty set counts). Null until the first send.';

create function public.board_rig_workers_push_token(p_token text, p_workers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer; v_workers integer;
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
  if p_workers is null or jsonb_typeof(p_workers) <> 'array' or jsonb_array_length(p_workers) > 50 then
    raise exception 'workers must be an array of at most 50' using errcode = '22023';
  end if;
  delete from board.rig_workers where true; -- the API refuses a delete with no where clause
  insert into board.rig_workers (project, worker, ts, next_look)
  select distinct on (1, 2) left(j->>'project', 40), left(j->>'worker', 40),
         case when j->>'ts' is not null then least((j->>'ts')::timestamptz, now()) end, (j->>'next_look')::timestamptz
    from jsonb_array_elements(p_workers) j
   order by 1, 2, 3 desc nulls last;
  get diagnostics v_workers = row_count;
  update board.rig_writer set workers_at = now() where id = 1;
  return jsonb_build_object('workers', v_workers, 'received_at', now());
end;
$$;
revoke all on function public.board_rig_workers_push_token(text, jsonb) from public;
grant execute on function public.board_rig_workers_push_token(text, jsonb) to anon, authenticated;
comment on function public.board_rig_workers_push_token(text, jsonb) is 'statusboard: the rig sends when its workers last looked for work, with its rig token. Replaces that set only.';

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
  insert into board.rig_sessions (project, session, step, state, started, ts, ended, progress, waits_for, next, worker, since, start_by, signs)
  select distinct on (left(j->>'project', 40), left(j->>'session', 60))
         left(j->>'project', 40), left(j->>'session', 60), nullif(left(j->>'step', 60), ''), j->>'state',
         (j->>'started')::timestamptz,
         case when j->>'ts' is not null then least((j->>'ts')::timestamptz, now()) end,
         case when j->>'ended' is not null and j->>'state' in ('finished','failed') then least((j->>'ended')::timestamptz, now()) end,
         nullif(left(j->>'progress', 60), ''), nullif(left(j->>'waits_for', 120), ''), nullif(left(j->>'next', 120), ''),
         nullif(left(j->>'worker', 40), ''),
         case when j->>'since' is not null then least((j->>'since')::timestamptz, now()) end,
         case when j->>'state' = 'queued' then (j->>'start_by')::timestamptz end,
         case when j->'signs' = 'false'::jsonb then false end
    from jsonb_array_elements(p_sessions) j
   order by left(j->>'project', 40), left(j->>'session', 60), (j->>'ts')::timestamptz desc nulls last;
  get diagnostics v_sessions = row_count;
  -- Keep each failure. The key is the rig's own time, uncut: a cut one moves with each send.
  insert into board.rig_session_fails as f (project, session, failed_at, step, started, ts, ended, progress, waits_for, next, worker, since, seen_at)
  select s.project, s.session, x.failed_at, s.step, s.started, s.ts, s.ended, s.progress, s.waits_for, s.next, s.worker, s.since, now()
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
    progress = excluded.progress, waits_for = excluded.waits_for, next = excluded.next,
    worker = excluded.worker, since = excluded.since, seen_at = excluded.seen_at;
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
        'ended', ended, 'progress', progress, 'waits_for', waits_for, 'next', next, 'open', is_open,
        'worker', worker, 'since', since, 'start_by', start_by, 'signs', signs)) order by project, session, ts)
      from (select project, session, step, state, started, ts, ended, progress, waits_for, next, null::boolean as is_open,
                   worker, since, start_by, signs
              from board.rig_sessions where state <> 'failed'
            union all
            -- open: the rig's last send still held this failure
            select project, session, step, 'failed', started, ts, ended, progress, waits_for, next,
                   case when seen_at = (select sessions_at from board.rig_writer where id = 1) then true end as is_open,
                   worker, since, null::timestamptz, null::boolean
              from board.rig_session_fails) s), '[]'::jsonb),
    'workers', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'worker', worker, 'ts', ts, 'next_look', next_look)) order by project, worker)
      from board.rig_workers), '[]'::jsonb),
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb, 'alive_at', alive_at, 'sessions_at', sessions_at, 'workers_at', workers_at) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
