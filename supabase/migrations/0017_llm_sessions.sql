-- statusboard 0017: the local model's own sessions (Gary, 01/01/27: "You can start your half of UI-7").
-- Applied 01/01/27 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- board_0017_llm_sessions.
--
-- In plain words:
--   * Local LLM's page will keep one small file for each session of the model (a chat, a task, a
--     work order or an image) in E:\rig-board\llm-sessions. tools/rig_llm.py sends the set here.
--   * board.llm_sessions holds that set as it stood at the last send. Each send replaces it, so a
--     file that Local LLM removed goes from the page too. Counts, times and states only: there is no
--     column for a prompt, a reply, a file name or a folder name, and an id can't hold a space.
--   * board.rig_writer gains llm_at (when the rig last sent this set, an empty one counts; null until
--     the first send), llm_unread (files that could not be used at that send) and llm_more (ended
--     sessions left out of it because there were too many).
--   * public.board_llm_push_token is the rig's door, checked with the same rig token as the others.
--     It replaces this set and nothing else, and reads nothing back.
--   * public.board_llm() is the page's read, for members only.
--   * These sessions are not Claude's sessions (board.rig_sessions) and not bookings. No table,
--     function or row that is there today is changed but for the three new columns.
begin;

create table board.llm_sessions (
  id            text primary key check (id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$'),
  kind          text not null check (kind in ('chat','task','order','image')),
  status        text not null check (status in ('queued','running','waiting','idle','ended')),
  how           text check (how is null or (status = 'ended' and how in ('done','loop','time','stopped','context full','error'))),
  model         text check (length(model) between 1 and 60),
  who           text not null check (who in ('Gary','Eric','Automatic')),
  device        text check (device in ('Rig','Phone','Laptop','Eric''s phone','Eric''s laptop','Automatic')),
  started       timestamptz check (started is not null or status = 'queued'),
  ended         timestamptz check (ended is null or status = 'ended'),
  last_seen     timestamptz not null,
  progress      text check (length(progress) between 1 and 60),
  calls         bigint check (calls >= 0),
  files_changed bigint check (files_changed >= 0),
  tokens        bigint check (tokens >= 0),
  tokens_per_s  numeric(8,1) check (tokens_per_s >= 0)
);
alter table board.llm_sessions enable row level security;
revoke all on board.llm_sessions from public, anon, authenticated;
comment on table board.llm_sessions is 'statusboard LLM tab: the local model''s own sessions, replaced on each send by tools/rig_llm.py. Counts and states only. Owned by statusboard (jeuron-hue/statusboard).';

alter table board.rig_writer
  add column llm_at     timestamptz,
  add column llm_unread integer not null default 0 check (llm_unread >= 0),
  add column llm_more   integer not null default 0 check (llm_more >= 0);
comment on column board.rig_writer.llm_at is 'When the rig last sent the local model''s sessions (an empty set counts). Null until the first send.';
comment on column board.rig_writer.llm_unread is 'Session files that could not be used at that send.';
comment on column board.rig_writer.llm_more is 'Session files left out of that send because there were too many.';

create function public.board_llm_push_token(p_token text, p_sessions jsonb, p_unread integer default 0, p_more integer default 0)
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
  update board.rig_writer set llm_at = now(), llm_unread = greatest(0, coalesce(p_unread, 0)), llm_more = greatest(0, coalesce(p_more, 0)) where id = 1;
  return jsonb_build_object('sessions', v_sessions, 'received_at', now());
end;
$$;
revoke all on function public.board_llm_push_token(text, jsonb, integer, integer) from public;
grant execute on function public.board_llm_push_token(text, jsonb, integer, integer) to anon, authenticated;
comment on function public.board_llm_push_token(text, jsonb, integer, integer) is 'statusboard: the rig sends the local model''s sessions with its rig token. Replaces that set only.';

create function public.board_llm()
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
    'writer', (select jsonb_build_object('sent_at', llm_at, 'unread', llm_unread, 'more', llm_more) from board.rig_writer where id = 1),
    'now', now());
end;
$$;
revoke all on function public.board_llm() from public, anon;
grant execute on function public.board_llm() to authenticated;
comment on function public.board_llm() is 'statusboard: the page reads the local model''s sessions. Members only.';

commit;
notify pgrst, 'reload schema';
