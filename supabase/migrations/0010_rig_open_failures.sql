-- statusboard 0010: tell a failed Claude session that still waits on Gary from an old failure.
-- For the travelboard project (ref nnnnonspfljdkrxstslw), where its migration name is
-- statusboard_rig_open_failures. The page works before and after it.
--
-- In plain words:
--   * public.board_rig() adds open: true to a failed session row while the rig's last send still
--     held that failure. It is gone once the session runs again under the same name, or once
--     Local LLM's side removes the file.
--   * The sessions door stamps a failure's seen_at and the writer's sessions_at with the same
--     moment, so the two are equal for exactly the failures in the last send. A rig that stops
--     sending changes neither, so silence never counts as dealt with.
--   * Only this read function is replaced. No table, row or door changes, and nothing is removed.
begin;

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
        'ended', ended, 'progress', progress, 'waits_for', waits_for, 'next', next, 'open', is_open)) order by project, session, ts)
      from (select project, session, step, state, started, ts, ended, progress, waits_for, next, null::boolean as is_open
              from board.rig_sessions where state <> 'failed'
            union all
            -- open: the rig's last send still held this failure
            select project, session, step, 'failed', started, ts, ended, progress, waits_for, next,
                   case when seen_at = (select sessions_at from board.rig_writer where id = 1) then true end as is_open
              from board.rig_session_fails) s), '[]'::jsonb),
    'last_received', (select max(received_at) from board.rig),
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb, 'alive_at', alive_at, 'sessions_at', sessions_at) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
