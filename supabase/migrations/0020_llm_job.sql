-- statusboard 0020: a session of the local model names its booking, so that the page shows the two as
-- one row of the Rig tab (Gary, 01/01/27, of the LLM tab and the Rig tab: "U can combine them").
-- For the travelboard project (ref nnnnonspfljdkrxstslw), where its migration name is
-- board_0020_llm_job. Applied 01/01/27.
--
-- In plain words: two new columns and the two functions that write and read them. job is the name of
-- the booking, quiet_min how many minutes after the last message a chat lets go of the rig, which he
-- sets in Local LLM's page ("please put in 2 switches so I can adjust the amount of time"). Nothing is
-- removed, and the sender that is on the rig now still gets in: its sessions just have neither.
begin;

alter table board.llm_sessions add column job text check (char_length(job) <= 60), add column quiet_min integer check (quiet_min between 1 and 1440);
comment on column board.llm_sessions.job is 'The name under which the session booked the rig, as in board.rig (project localllm).';
comment on column board.llm_sessions.quiet_min is 'How many minutes after the last message an open chat lets go of the rig, as set in Local LLM''s page.';
comment on table board.llm_limits is 'statusboard Rig tab: the local model''s rails (limits.json on the rig), on or off and since when. Shown on the rig only. Owned by statusboard (jeuron-hue/statusboard).';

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
  insert into board.llm_sessions (id, job, kind, status, how, model, who, device, started, ended, until, quiet_min, last_seen, progress)
  select distinct on (j->>'id') j->>'id', nullif(left(j->>'job', 60), ''), j->>'kind', j->>'status',
         case when j->>'status' = 'ended' then j->>'how' end,
         nullif(left(j->>'model', 60), ''), j->>'who', j->>'device',
         case when j->>'start' is not null then least((j->>'start')::timestamptz, now()) end,
         case when j->>'end' is not null and j->>'status' = 'ended' then least((j->>'end')::timestamptz, now()) end,
         case when j->>'status' <> 'ended' then (j->>'until')::timestamptz end,
         case when j->>'status' <> 'ended' then (j->>'quiet_min')::integer end,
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

create or replace function public.board_llm(p_rails boolean default false)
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
        'id', id, 'job', job, 'kind', kind, 'status', status, 'how', how, 'model', model, 'who', who, 'device', device,
        'start', started, 'end', ended, 'until', until, 'quiet_min', quiet_min, 'last_seen', last_seen, 'progress', progress)) order by started, id)
      from board.llm_sessions), '[]'::jsonb),
    'writer', (select jsonb_build_object('sent_at', llm_at, 'unread', llm_unread, 'more', llm_more) from board.rig_writer where id = 1),
    'now', now())
    || case when p_rails then jsonb_build_object('rails', (select data || jsonb_build_object('written', written) from board.llm_limits where id = 1)) else '{}'::jsonb end;
end;
$$;
revoke all on function public.board_llm(boolean) from public, anon;
grant execute on function public.board_llm(boolean) to authenticated;
comment on function public.board_llm(boolean) is 'statusboard Rig tab: the local model''s sessions, and its rails when asked. Members only.';

commit;
notify pgrst, 'reload schema';
