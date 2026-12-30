-- statusboard 0015: Gary drops a notice on the Progress tab (his ask, 29/12/26: "another button to
-- indicate to whichever channel is putting up the notice to drop it. that way they will see it on
-- the next day's scan. dropped items get shifted to 3rd section below").
-- Applied 30/12/26 by the localllm-worldsim channel, before the page of v0.18.0 went live.
--
-- In plain words:
--   * A notice is the big line of a Progress card (next). The small text (detail) is not dropped: a
--     copy goes along, so the writer can see what else stood there and may still count.
--   * board.progress_drops holds one row for each dropped notice. It is a table of its own, since the
--     writers rebuild the cards several times a day and would write over a mark on the card itself.
--     Nothing here changes board.progress or board.progress_put.
--   * A card counts as dropped while it still has the dropped words. Capitals, spaces and a full stop
--     at the end make no difference. A writer that puts up another line makes the card live again.
--   * public.board_drop and public.board_drop_back are the page's two writes, for members only. A drop
--     is refused when the card has got other words since he read it, so he never drops a notice that
--     he has not seen. Taking a drop back is a row too, once a writer has seen the drop.
--   * The writers use two calls through the Supabase connector: board.drops() to read, and
--     board.drops_seen(writer, ids) once they have acted on it.
--   * Every change of mind gets a new id. So a writer that marks what it read a minute ago can't mark
--     something it has not read.
--   * A row goes 60 days after its press, unless its words are still on the card.
begin;

-- The words as they are compared, never as they are shown.
create function board.notice_key(p text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$ select lower(regexp_replace(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g'), '^ | ?\.? ?$', '', 'g')); $$;
revoke all on function board.notice_key(text) from public, anon, authenticated;

create table board.progress_drops (
  id        bigint generated always as identity primary key,
  card      text not null,
  name      text not null,
  state     text not null,
  words     text not null check (board.notice_key(words) <> ''),
  detail    text not null default '',
  source    text not null default '',
  put_back  boolean not null default false,
  at        timestamptz not null default now(),
  seen_by   text check (length(seen_by) between 1 and 60),
  seen_at   timestamptz,
  check ((seen_by is null) = (seen_at is null)),
  check (not put_back or seen_at is null)
);
create unique index progress_drops_notice on board.progress_drops (card, board.notice_key(words));
alter table board.progress_drops enable row level security;
revoke all on board.progress_drops from public, anon, authenticated;
comment on table board.progress_drops is 'statusboard Progress tab: notices Gary dropped, one row each, written by public.board_drop and public.board_drop_back. The writers of the cards read it with board.drops() and mark it with board.drops_seen(). Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.progress_drops.words is 'The card''s next line as it stood when he dropped it.';
comment on column board.progress_drops.detail is 'The card''s small text at that moment. Not dropped: other matters in it may still count.';
comment on column board.progress_drops.put_back is 'True when he took back a drop that a writer had already seen, until a writer has seen that too.';
comment on column board.progress_drops.at is 'When he pressed, Drop or Put back.';

create function board.drops_prune()
returns void
language sql
set search_path = board, pg_temp
as $$
  delete from board.progress_drops d
   where d.at < now() - interval '60 days'
     and not exists (select 1 from board.progress p where p.id = d.card and board.notice_key(p.next) = board.notice_key(d.words));
$$;
revoke all on function board.drops_prune() from public, anon, authenticated;

-- ---------- the writers' two calls ----------

-- What Gary dropped, or put back, in the last 60 days: what no writer has seen yet first, then the
-- newest. Read all of it before a scan, not only the new ones, since another run may have seen a drop first.
create function board.drops()
returns table (id bigint, card text, what text, words text, small_text text, posted_by text, pressed_at timestamptz, on_card boolean, seen_by text, seen_at timestamptz)
language sql
stable
set search_path = board, pg_temp
as $$
  select d.id, d.card, case when d.put_back then 'put back' else 'dropped' end, d.words, d.detail, d.source, d.at,
         exists (select 1 from board.progress p where p.id = d.card and board.notice_key(p.next) = board.notice_key(d.words)),
         d.seen_by, d.seen_at
    from board.progress_drops d
   order by d.seen_at is not null, d.at desc, d.id desc;
$$;
revoke all on function board.drops() from public, anon, authenticated;
comment on function board.drops() is 'For whoever writes Progress cards. dropped: do not raise that matter again in any words, unless something new has happened in it; small_text was not dropped and may still count. put back: he wants it after all, so raise it again if it is still open. on_card: the card still has those words, so give it its next line. Then call board.drops_seen.';

-- Marks what a writer has read and acted on, so the page can tell Gary. The first to see it is kept.
create function board.drops_seen(writer text, ids bigint[])
returns text
language plpgsql
set search_path = board, pg_temp
as $$
declare
  v_by text := btrim(drops_seen.writer);
  v_marked integer;
  v_back integer;
  v_gone text;
begin
  if coalesce(v_by, '') = '' or length(v_by) > 60 then
    raise exception 'say who you are, as in the source of your cards, for example ''morning brief''.';
  end if;
  if drops_seen.ids is null or cardinality(drops_seen.ids) = 0 then
    return 'nothing to mark';
  end if;
  select string_agg(x::text, ', ' order by x) into v_gone
    from (select distinct unnest(drops_seen.ids) x) i where not exists (select 1 from board.progress_drops d where d.id = i.x);
  -- Seen and put back: nothing is left to remember.
  delete from board.progress_drops d where d.id = any (drops_seen.ids) and d.put_back;
  get diagnostics v_back = row_count;
  update board.progress_drops d set seen_by = v_by, seen_at = now() where d.id = any (drops_seen.ids) and d.seen_at is null;
  get diagnostics v_marked = row_count;
  perform board.drops_prune();
  return format('%s marked as seen by %s', v_marked + v_back, v_by)
    || case when v_gone is null then '' else format('. No longer on the list: %s. Gary changed his mind or it was dealt with, so read board.drops() again before you act on it', v_gone) end;
end;
$$;
revoke all on function board.drops_seen(text, bigint[]) from public, anon, authenticated;
comment on function board.drops_seen(text, bigint[]) is 'For whoever writes Progress cards: mark the ids you read with board.drops() and acted on, those of your own cards only. writer is your name as in the source of your cards.';

-- ---------- the page ----------

-- The page's read, as before, with one field more on each card: drops, the notices of that card that
-- he dropped. Only those the page shows: still on the card, not seen by a writer yet, or from the last 7
-- days. An older page takes no notice of the field. All of a card and its drops come from one moment.
create or replace function public.board_progress()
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
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', p.id, 'name', p.name, 'state', p.state, 'next', p.next, 'whose', p.whose,
      'updated_at', p.updated_at, 'source', p.source, 'due', p.due, 'detail', p.detail,
      'order', p.sort_order, 'link', p.link,
      'drops', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', d.id, 'words', d.words, 'source', d.source, 'at', d.at, 'put_back', d.put_back,
          'seen_by', d.seen_by, 'seen_at', d.seen_at, 'on_card', d.here) order by d.at desc, d.id desc), '[]'::jsonb)
        from (select x.*, board.notice_key(x.words) = board.notice_key(p.next) as here from board.progress_drops x where x.card = p.id) d
        where d.here or d.seen_at is null or d.at > now() - interval '7 days')
      ) order by p.sort_order, p.id)
    from board.progress p), '[]'::jsonb);
end;
$$;
revoke all on function public.board_progress() from public, anon;
grant execute on function public.board_progress() to authenticated;

-- Drops the notice he saw on a card. p_next is the line he saw. Both writes answer with ok and the
-- cards as they stand afterwards, and the page goes by those alone. Pressing twice changes nothing.
create function public.board_drop(p_card text, p_next text)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare
  v_ok boolean := false;
  p board.progress;
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- the lock holds off a writer until the drop is in
  select * into p from board.progress where id = p_card for share;
  if found and board.notice_key(p_next) <> '' and board.notice_key(p.next) = board.notice_key(p_next) then
    delete from board.progress_drops d where d.card = p.id and board.notice_key(d.words) = board.notice_key(p.next) and d.put_back;
    insert into board.progress_drops (card, name, state, words, detail, source) values (p.id, p.name, p.state, p.next, p.detail, p.source)
      on conflict (card, board.notice_key(words)) do nothing;
    v_ok := true;
    perform board.drops_prune();
  end if;
  return jsonb_build_object('ok', v_ok, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_drop(text, text) from public, anon;
grant execute on function public.board_drop(text, text) to authenticated;
comment on function public.board_drop(text, text) is 'statusboard Progress tab: the Drop button. Members only. ok is false when the card has other words than he saw; then nothing is dropped.';

-- Takes a drop back. When no writer has seen it, it is as if he never pressed. When one has, the row
-- stays under a new id as put back, so the next scan knows that he wants it after all.
create function public.board_drop_back(p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare
  d board.progress_drops;
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  delete from board.progress_drops where id = p_id and not put_back returning * into d;
  if d.seen_at is not null then
    insert into board.progress_drops (card, name, state, words, detail, source, put_back)
      values (d.card, d.name, d.state, d.words, d.detail, d.source, true);
  end if;
  return jsonb_build_object('ok', true, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_drop_back(bigint) from public, anon;
grant execute on function public.board_drop_back(bigint) to authenticated;
comment on function public.board_drop_back(bigint) is 'statusboard Progress tab: Undo and Put back. Members only. Changes no card.';

commit;
notify pgrst, 'reload schema';
