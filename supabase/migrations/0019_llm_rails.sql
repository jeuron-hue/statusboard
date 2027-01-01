-- statusboard 0019: the LLM tab becomes a quick look, and the model's limits become rails (Gary,
-- 01/01/27: "statusboard can have some values for ease of checking for example is the rig free? are
-- there jobs running and so on", and of the rails "on or off").
-- For the travelboard project (ref nnnnonspfljdkrxstslw), where its migration name is
-- board_0019_llm_rails. Applied 01/01/27.
--
-- In plain words:
--   * board.llm_sessions loses its four figures (calls, files changed, tokens, tokens a second). They
--     are for Local LLM's own page. The table has held no row yet, so nothing is lost. It gains until,
--     the time a session is expected to end, where the rig gives one.
--   * The rig's door keeps its form, so the sender that is on the rig now still gets in. It takes until,
--     passes over the figures and drops a rail's numbers.
--   * public.board_llm() gets one optional argument. The rails go along only when the page asks for
--     them, which it does only on the rig, so they never reach the phone. Members only, as before.
begin;

alter table board.llm_sessions add column until timestamptz;
alter table board.llm_sessions drop column calls, drop column files_changed, drop column tokens, drop column tokens_per_s;
comment on column board.llm_sessions.until is 'When an open session is expected to end, where Local LLM''s page knows it. Not a promise: it can pass while the session still runs.';
comment on table board.llm_limits is 'statusboard LLM tab: the local model''s rails (limits.json on the rig), on or off and since when. Shown on the rig only. Owned by statusboard (jeuron-hue/statusboard).';

create or replace function public.board_llm_push_token(p_token text, p_sessions jsonb, p_unread integer default 0, p_more integer default 0, p_limits jsonb default null)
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
  insert into board.llm_sessions (id, kind, status, how, model, who, device, started, ended, until, last_seen, progress)
  select distinct on (j->>'id') j->>'id', j->>'kind', j->>'status',
         case when j->>'status' = 'ended' then j->>'how' end,
         nullif(left(j->>'model', 60), ''), j->>'who', j->>'device',
         case when j->>'start' is not null then least((j->>'start')::timestamptz, now()) end,
         case when j->>'end' is not null and j->>'status' = 'ended' then least((j->>'end')::timestamptz, now()) end,
         case when j->>'status' <> 'ended' then (j->>'until')::timestamptz end,
         case when j->>'last_seen' is not null then least((j->>'last_seen')::timestamptz, now()) end,
         nullif(left(j->>'progress', 60), '')
    from jsonb_array_elements(p_sessions) j
   order by j->>'id', (j->>'last_seen')::timestamptz desc nulls last;
  get diagnostics v_sessions = row_count;
  if v_limits then
    -- on, off and since when: a number that an older sender still gives is dropped here
    insert into board.llm_limits as l (id, written, data)
    values (1, case when p_limits->>'written' is not null then least((p_limits->>'written')::timestamptz, now()) end,
            jsonb_set(p_limits - 'written', '{limits}', coalesce((select jsonb_agg(case when jsonb_typeof(e) = 'object' then e - 'values' else e end order by o)
              from jsonb_array_elements(p_limits->'limits') with ordinality x(e, o)), '[]'::jsonb)))
    on conflict (id) do update set written = excluded.written, data = excluded.data;
  else
    delete from board.llm_limits where id = 1;
  end if;
  update board.rig_writer set llm_at = now(), llm_unread = greatest(0, coalesce(p_unread, 0)), llm_more = greatest(0, coalesce(p_more, 0)) where id = 1;
  return jsonb_build_object('sessions', v_sessions, 'limits', v_limits, 'received_at', now());
end;
$$;

drop function public.board_llm();
create function public.board_llm(p_rails boolean default false)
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
        'start', started, 'end', ended, 'until', until, 'last_seen', last_seen, 'progress', progress)) order by started, id)
      from board.llm_sessions), '[]'::jsonb),
    'writer', (select jsonb_build_object('sent_at', llm_at, 'unread', llm_unread, 'more', llm_more) from board.rig_writer where id = 1),
    'now', now())
    || case when p_rails then jsonb_build_object('rails', (select data || jsonb_build_object('written', written) from board.llm_limits where id = 1)) else '{}'::jsonb end;
end;
$$;
revoke all on function public.board_llm(boolean) from public, anon;
grant execute on function public.board_llm(boolean) to authenticated;
comment on function public.board_llm(boolean) is 'statusboard LLM tab: the local model''s sessions, and its rails when asked. Members only.';

commit;
notify pgrst, 'reload schema';
