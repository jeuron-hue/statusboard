-- statusboard 0018: the limits the local model works under, on the LLM tab (Gary, 01/01/27: "combine
-- these?", of Local LLM's list of nine limits and the sessions tab).
-- For the travelboard project (ref nnnnonspfljdkrxstslw), where its migration name is
-- board_0018_llm_limits. Applied 01/01/27.
--
-- In plain words:
--   * Local LLM's page keeps limits.json beside the session files: which limits are on, their values
--     for each kind of session and since when. tools/rig_llm.py sends it along with the sessions.
--   * board.llm_limits holds the newest one, in one row. Show only: nothing here is read by the rig,
--     and no call lets the page change it.
--   * The rig's door from migration 0017 takes the limits as one more, optional, argument. So it is
--     made anew and the old form goes. No sender used the old form yet. A send without limits (no
--     file) clears the row, so the page never shows limits that are gone.
--   * public.board_llm() returns them too. Members only, as before, since they tell which are off.
begin;

create table board.llm_limits (
  id      smallint primary key default 1 check (id = 1),
  written timestamptz not null,
  data    jsonb not null check (jsonb_typeof(data) = 'object' and jsonb_typeof(data->'limits') = 'array' and length(data::text) <= 6000)
);
alter table board.llm_limits enable row level security;
revoke all on board.llm_limits from public, anon, authenticated;
comment on table board.llm_limits is 'statusboard LLM tab: the limits the local model works under, as limits.json on the rig last had them. Show only. Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.llm_limits.written is 'When Local LLM''s page last wrote the file. It does so every 5 minutes while it runs, so an old time means the limits are not known now.';

drop function public.board_llm_push_token(text, jsonb, integer, integer);
create function public.board_llm_push_token(p_token text, p_sessions jsonb, p_unread integer default 0, p_more integer default 0, p_limits jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer; v_sessions integer; v_limits boolean := p_limits is not null and jsonb_typeof(p_limits) <> 'null';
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
  if p_sessions is null or jsonb_typeof(p_sessions) <> 'array' or jsonb_array_length(p_sessions) > 300 then
    raise exception 'sessions must be an array of at most 300' using errcode = '22023';
  end if;
  delete from board.llm_sessions where true; -- the API refuses a delete with no where clause
  -- The two clocks can differ a little: a time just ahead of the server's is cut to now. least()
  -- skips nulls, so a missing time has to stay out of it or it would turn into now.
  insert into board.llm_sessions (id, kind, status, how, model, who, device, started, ended, last_seen, progress, calls, files_changed, tokens, tokens_per_s)
  select distinct on (j->>'id') j->>'id', j->>'kind', j->>'status',
         case when j->>'status' = 'ended' then j->>'how' end,
         nullif(left(j->>'model', 60), ''), j->>'who', j->>'device',
         case when j->>'start' is not null then least((j->>'start')::timestamptz, now()) end,
         case when j->>'end' is not null and j->>'status' = 'ended' then least((j->>'end')::timestamptz, now()) end,
         case when j->>'last_seen' is not null then least((j->>'last_seen')::timestamptz, now()) end,
         nullif(left(j->>'progress', 60), ''),
         (j->>'calls')::bigint, (j->>'files_changed')::bigint, (j->>'tokens')::bigint, (j->>'tokens_per_s')::numeric
    from jsonb_array_elements(p_sessions) j
   order by j->>'id', (j->>'last_seen')::timestamptz desc nulls last;
  get diagnostics v_sessions = row_count;
  if v_limits then
    insert into board.llm_limits as l (id, written, data)
    values (1, case when p_limits->>'written' is not null then least((p_limits->>'written')::timestamptz, now()) end, p_limits - 'written')
    on conflict (id) do update set written = excluded.written, data = excluded.data;
  else
    delete from board.llm_limits where id = 1;
  end if;
  update board.rig_writer set llm_at = now(), llm_unread = greatest(0, coalesce(p_unread, 0)), llm_more = greatest(0, coalesce(p_more, 0)) where id = 1;
  return jsonb_build_object('sessions', v_sessions, 'limits', v_limits, 'received_at', now());
end;
$$;
revoke all on function public.board_llm_push_token(text, jsonb, integer, integer, jsonb) from public;
grant execute on function public.board_llm_push_token(text, jsonb, integer, integer, jsonb) to anon, authenticated;
comment on function public.board_llm_push_token(text, jsonb, integer, integer, jsonb) is 'statusboard: the rig sends the local model''s sessions and limits with its rig token. Replaces those two only.';

create or replace function public.board_llm()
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
    'sessions', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', id, 'kind', kind, 'status', status, 'how', how, 'model', model, 'who', who, 'device', device,
        'start', started, 'end', ended, 'last_seen', last_seen, 'progress', progress,
        'calls', calls, 'files_changed', files_changed, 'tokens', tokens, 'tokens_per_s', tokens_per_s)) order by started, id)
      from board.llm_sessions), '[]'::jsonb),
    'limits', (select data || jsonb_build_object('written', written) from board.llm_limits where id = 1),
    'writer', (select jsonb_build_object('sent_at', llm_at, 'unread', llm_unread, 'more', llm_more) from board.rig_writer where id = 1),
    'now', now());
end;
$$;

commit;
notify pgrst, 'reload schema';
