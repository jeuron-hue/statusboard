-- statusboard 0006: when each rig job was last seen alive.
-- Applied 24/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_rig_alive.
--
-- In plain words:
--   * The rig's job runner keeps one small file per job, queued jobs too, in E:\rig-board\alive
--     and rewrites it every 5 minutes. tools/rig_alive.py sends the whole set here.
--   * board.rig_alive holds that set as it stood at the last send: one row per job with its
--     state (waiting or running), when it was last seen, and an optional progress text.
--     Each send replaces the set, so a file the runner removed goes from the page too.
--   * board.rig_writer gains alive_at: when the rig last sent the set, even an empty one. With
--     it the page can tell one dead job from a rig that has stopped sending. It stays null
--     until the rig sends its first set.
--   * public.board_rig_alive_push_token is the rig's door, checked with the same rig token as
--     the booking lines. It replaces the alive set and nothing else; it reads nothing back.
--   * public.board_rig() also returns the set and alive_at. Still members only.
--   * public.board_rig_push_token, which the rig calls every minute, is not touched.
begin;

create table board.rig_alive (
  project  text not null check (length(project) between 1 and 40),
  job      text not null check (length(job) between 1 and 120),
  state    text not null check (state in ('waiting','running')),
  ts       timestamptz not null,
  progress text check (length(progress) between 1 and 60),
  primary key (project, job)
);
alter table board.rig_alive enable row level security;
revoke all on board.rig_alive from public, anon, authenticated;
comment on table board.rig_alive is 'statusboard Rig tab: last alive signal of each rig job, replaced on each send by tools/rig_alive.py. Owned by statusboard (jeuron-hue/statusboard).';

alter table board.rig_writer add column alive_at timestamptz;
comment on column board.rig_writer.alive_at is 'When the rig last sent its alive signals (an empty set counts). Null until the first send.';

create function public.board_rig_alive_push_token(p_token text, p_jobs jsonb)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer; v_jobs integer;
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
  if p_jobs is null or jsonb_typeof(p_jobs) <> 'array' or jsonb_array_length(p_jobs) > 50 then
    raise exception 'jobs must be an array of at most 50' using errcode = '22023';
  end if;
  delete from board.rig_alive where true; -- the API refuses a delete with no where clause
  -- the two clocks can differ a little: a time just ahead of the server's is cut to now
  insert into board.rig_alive (project, job, state, ts, progress)
  select distinct on (1, 2) left(j->>'project', 40), left(j->>'job', 120), j->>'state',
         least((j->>'ts')::timestamptz, now()), nullif(left(j->>'progress', 60), '')
    from jsonb_array_elements(p_jobs) j
   order by 1, 2, 4 desc;
  get diagnostics v_jobs = row_count;
  update board.rig_writer set alive_at = now() where id = 1;
  return jsonb_build_object('jobs', v_jobs, 'received_at', now());
end;
$$;
revoke all on function public.board_rig_alive_push_token(text, jsonb) from public;
grant execute on function public.board_rig_alive_push_token(text, jsonb) to anon, authenticated;
comment on function public.board_rig_alive_push_token(text, jsonb) is 'statusboard: the rig sends its alive signals with its rig token. Replaces the alive set only.';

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
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb, 'alive_at', alive_at) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
