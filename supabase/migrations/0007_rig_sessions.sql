-- statusboard 0007: the Claude sessions that run on the rig with no window.
-- Applied 24/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_rig_sessions.
--
-- In plain words:
--   * claude-rig, the Claude Code account on the rig, starts sessions by itself. Each keeps one
--     small file in E:\rig-board\sessions, and tools/rig_alive.py sends the whole set here.
--   * board.rig_sessions holds that set as it stood at the last send: one row per session with
--     its step, its state, when it started, was last seen and ended, how far it is, which job
--     it waits for and what Gary opens next. Each send replaces the set, so a file removed on
--     the rig goes from the page too. A session is not a booking and never enters board.rig.
--   * board.rig_writer gains sessions_at: when the rig last sent the set, even an empty one.
--     It stays null until the first send.
--   * public.board_rig_sessions_push_token is the rig's door, checked with the same rig token
--     as the booking lines. It replaces the sessions set and nothing else; it reads nothing back.
--   * public.board_rig() also returns the set and sessions_at. Still members only.
--   * public.board_rig_push_token and public.board_rig_alive_push_token are not touched.
begin;

create table board.rig_sessions (
  project   text not null check (length(project) between 1 and 40),
  session   text not null check (length(session) between 1 and 60),
  step      text check (length(step) between 1 and 60),
  state     text not null check (state in ('queued','running','waiting_job','waiting_chat','needs_gary','finished','failed')),
  started   timestamptz,
  ts        timestamptz not null,
  ended     timestamptz check (ended is null or state in ('finished','failed')),
  progress  text check (length(progress) between 1 and 60),
  waits_for text check (length(waits_for) between 1 and 120),
  next      text check (length(next) between 1 and 120),
  primary key (project, session)
);
alter table board.rig_sessions enable row level security;
revoke all on board.rig_sessions from public, anon, authenticated;
comment on table board.rig_sessions is 'statusboard Rig tab: Claude sessions running on the rig, replaced on each send by tools/rig_alive.py. Owned by statusboard (jeuron-hue/statusboard).';

alter table board.rig_writer add column sessions_at timestamptz;
comment on column board.rig_writer.sessions_at is 'When the rig last sent its Claude sessions (an empty set counts). Null until the first send.';

create function public.board_rig_sessions_push_token(p_token text, p_sessions jsonb)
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
  update board.rig_writer set sessions_at = now() where id = 1;
  return jsonb_build_object('sessions', v_sessions, 'received_at', now());
end;
$$;
revoke all on function public.board_rig_sessions_push_token(text, jsonb) from public;
grant execute on function public.board_rig_sessions_push_token(text, jsonb) to anon, authenticated;
comment on function public.board_rig_sessions_push_token(text, jsonb) is 'statusboard: the rig sends its Claude sessions with its rig token. Replaces the sessions set only.';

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
        'needs_gary', needs_gary, 'approved_ts', approved_ts, 'asked_ts', asked_ts)) order by ts, id)
      from board.rig), '[]'::jsonb),
    'alive', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'job', job, 'state', state, 'ts', ts, 'progress', progress)) order by project, job)
      from board.rig_alive), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'project', project, 'session', session, 'step', step, 'state', state, 'started', started, 'ts', ts,
        'ended', ended, 'progress', progress, 'waits_for', waits_for, 'next', next)) order by project, session)
      from board.rig_sessions), '[]'::jsonb),
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb, 'alive_at', alive_at, 'sessions_at', sessions_at) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
