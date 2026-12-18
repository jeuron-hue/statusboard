-- statusboard 0004: the page reads the D: and E: free space.
-- Applied 18/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_rig_read_free_space (version 20261218125136). Copied here from the live record.
--
-- In plain words: public.board_rig() now also returns free_d_gb and free_e_gb inside its
-- 'writer' object. Still members only; nothing else changes.
CREATE OR REPLACE FUNCTION public.board_rig()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'board', 'pg_temp'
AS $function$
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
    'writer', (select jsonb_build_object('pushed_at', pushed_at, 'file_mtime', file_mtime, 'lines_sent', lines_sent, 'free_d_gb', free_d_gb, 'free_e_gb', free_e_gb) from board.rig_writer where id = 1),
    'now', now());
end;
$function$;
notify pgrst, 'reload schema';
