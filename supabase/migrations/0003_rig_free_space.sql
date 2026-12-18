-- statusboard 0003: the rig sends D: and E: free space with each push.
-- Applied 18/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_rig_free_space (version 20261218124701). Copied here from the live record.
--
-- In plain words:
--   * board.rig_writer gains free_d_gb and free_e_gb: GB free on the rig's D: and E: drives,
--     one decimal, null when the rig could not read a drive.
--   * public.board_rig_push_token takes two more arguments, p_free_d_gb and p_free_e_gb, both
--     default null, so an older rig_push.py that sends neither still works. It still adds
--     rig lines only; the two figures go to the one rig_writer row.
alter table board.rig_writer add column if not exists free_d_gb numeric, add column if not exists free_e_gb numeric;

drop function public.board_rig_push_token(text, jsonb, timestamptz);

create function public.board_rig_push_token(p_token text, p_lines jsonb, p_file_mtime timestamptz default null, p_free_d_gb numeric default null, p_free_e_gb numeric default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'board', 'pg_temp'
as $function$
declare v_id integer; v_res jsonb;
begin
  if p_token is null or length(p_token) < 32 or length(p_token) > 200 then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update board.rig_tokens set last_used_at = now()
   where token_sha256 = sha256(convert_to(p_token, 'UTF8'))
   returning id into v_id;
  if v_id is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_res := board.rig_push(p_lines, p_file_mtime);
  update board.rig_writer set free_d_gb = p_free_d_gb, free_e_gb = p_free_e_gb where id = 1;
  return v_res;
end;
$function$;

revoke all on function public.board_rig_push_token(text, jsonb, timestamptz, numeric, numeric) from public;
grant execute on function public.board_rig_push_token(text, jsonb, timestamptz, numeric, numeric) to anon, authenticated;
notify pgrst, 'reload schema';
