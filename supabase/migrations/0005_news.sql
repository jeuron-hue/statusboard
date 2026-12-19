-- statusboard 0005: the News tab. The rig news feeder writes E:\rig-board\news.json each
-- morning; tools/rig_news.py (run by rig_push.py every minute) sends it here when it changes.
-- Applied 19/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_news.
--
-- In plain words:
--   * board.news keeps one row per run_date (the day the feeder ran) with the whole news.json
--     as it came. A second send for the same day replaces that day's row. Rows older than
--     30 days are dropped on each send.
--   * public.board_news_push_token is the rig's door, checked with the same rig token as the
--     booking lines (board.rig_tokens). It only adds or replaces a news row; it reads nothing.
--     It refuses anything that is not a JSON object with a run_date, or is over 512 KB.
--   * public.board_news is the page's read: members only, like board_rig. It returns the
--     newest row and the time on the server.
begin;

create table board.news (
  run_date    date primary key,
  data        jsonb not null check (jsonb_typeof(data) = 'object'),
  file_mtime  timestamptz,
  received_at timestamptz not null default now()
);
alter table board.news enable row level security;
revoke all on board.news from public, anon, authenticated;
comment on table board.news is 'statusboard News tab: the rig news feeder''s news.json, one row per run_date. Owned by statusboard.';

create function public.board_news_push_token(p_token text, p_news jsonb, p_file_mtime timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer; v_date date;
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
  if p_news is null or jsonb_typeof(p_news) <> 'object' then
    raise exception 'news must be a JSON object' using errcode = '22023';
  end if;
  if octet_length(p_news::text) > 524288 then
    raise exception 'news is over 512 KB' using errcode = '22023';
  end if;
  if coalesce(p_news->>'run_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'run_date must be YYYY-MM-DD' using errcode = '22023';
  end if;
  v_date := (p_news->>'run_date')::date;
  insert into board.news (run_date, data, file_mtime, received_at)
  values (v_date, p_news, p_file_mtime, now())
  on conflict (run_date) do update set data = excluded.data, file_mtime = excluded.file_mtime, received_at = now();
  delete from board.news where run_date < current_date - 30;
  return jsonb_build_object('run_date', v_date, 'rows', (select count(*) from board.news));
end;
$$;
revoke all on function public.board_news_push_token(text, jsonb, timestamptz) from public;
grant execute on function public.board_news_push_token(text, jsonb, timestamptz) to anon, authenticated;
comment on function public.board_news_push_token(text, jsonb, timestamptz) is 'statusboard: the rig sends news.json with its rig token. Adds or replaces one news row only.';

create function public.board_news()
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
    'latest', (select jsonb_build_object('run_date', run_date, 'data', data, 'file_mtime', file_mtime, 'received_at', received_at)
                 from board.news order by run_date desc limit 1),
    'now', now());
end;
$$;
revoke all on function public.board_news() from public, anon;
grant execute on function public.board_news() to authenticated;
comment on function public.board_news() is 'statusboard: the newest news row, members only.';

commit;
notify pgrst, 'reload schema';
