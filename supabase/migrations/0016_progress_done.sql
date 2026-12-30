-- statusboard 0016: Gary marks a notice on the Progress tab as done (his ask, 30/12/26: "i would like
-- to have a button to mark the item done").
-- Applied 30/12/26 by the localllm-worldsim channel, before the page of v0.19.0 went live.
--
-- In plain words:
--   * Drop says: stop raising this, I don't want it. Done says: I did this. Both are the same kind of
--     row in board.progress_drops, told apart by the new column done. So the rules of 0015 hold for
--     both: the same matching of words, a refusal when the card changed since he read it, a new id for
--     each change of mind, one row for each notice.
--   * Every row that is there already is a drop, and stays one.
--   * The writers' two calls keep their names and columns. board.drops() has a third value in "what":
--     done. A notice he put back reads "put back", whichever of the two it was before.
--   * As with Drop, only the big line of the card is marked. The small text can hold other matters.
--   * The newest press counts: Done on a notice that he dropped on another screen makes it done, under
--     a new id, and the other way round.
--   * Mended on the way, for both: a writer has seen a press, he puts the notice back, presses again
--     and then takes that back before the next scan. The row went, so the writer never heard that he
--     wants the notice after all. The new column told keeps that a writer knows of an earlier press.
--   * board.progress and board.progress_put are not touched.
begin;

alter table board.progress_drops add column done boolean not null default false, add column told boolean not null default false;
comment on table board.progress_drops is 'statusboard Progress tab: notices Gary dropped or marked done, one row each, written by public.board_drop, public.board_done and public.board_drop_back. The writers of the cards read it with board.drops() and mark it with board.drops_seen(). Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.progress_drops.done is 'True when he pressed Done (he did it), false when he pressed Drop (he does not want it). Kept on a row he put back.';
comment on column board.progress_drops.told is 'True when a writer has seen an earlier press on this notice, so taking this one back has to reach the writers too.';
comment on column board.progress_drops.words is 'The card''s next line as it stood when he pressed.';
comment on column board.progress_drops.detail is 'The card''s small text at that moment. Not part of the press: other matters in it may still count.';
comment on column board.progress_drops.put_back is 'True when he took back a press that a writer had already seen, until a writer has seen that too.';
comment on column board.progress_drops.at is 'When he pressed: Drop, Done or Put back.';

-- ---------- the writers' read ----------
create or replace function board.drops()
returns table (id bigint, card text, what text, words text, small_text text, posted_by text, pressed_at timestamptz, on_card boolean, seen_by text, seen_at timestamptz)
language sql
stable
set search_path = board, pg_temp
as $$
  select d.id, d.card, case when d.put_back then 'put back' when d.done then 'done' else 'dropped' end, d.words, d.detail, d.source, d.at,
         exists (select 1 from board.progress p where p.id = d.card and board.notice_key(p.next) = board.notice_key(d.words)),
         d.seen_by, d.seen_at
    from board.progress_drops d
   order by d.seen_at is not null, d.at desc, d.id desc;
$$;
revoke all on function board.drops() from public, anon, authenticated;
comment on function board.drops() is 'For whoever writes Progress cards. done: he did it, so treat that matter as finished and don''t raise it again, unless something new has happened in it. dropped: he does not want it, so don''t raise that matter again in any words, unless something new has happened in it. put back: he took his press back, so raise it again if it is still open. small_text is not part of any of these and may still count. on_card: the card still has those words, so give it its next line. Then call board.drops_seen.';

-- ---------- the page ----------

-- As before, with one field more on each of a card's drops: done.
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
          'id', d.id, 'words', d.words, 'source', d.source, 'at', d.at, 'done', d.done, 'put_back', d.put_back,
          'seen_by', d.seen_by, 'seen_at', d.seen_at, 'on_card', d.here) order by d.at desc, d.id desc), '[]'::jsonb)
        from (select x.*, board.notice_key(x.words) = board.notice_key(p.next) as here from board.progress_drops x where x.card = p.id) d
        where d.here or d.seen_at is null or d.at > now() - interval '7 days')
      ) order by p.sort_order, p.id)
    from board.progress p), '[]'::jsonb);
end;
$$;
revoke all on function public.board_progress() from public, anon;
grant execute on function public.board_progress() to authenticated;

-- What Drop and Done have in common. Only the two functions below call it, and they ask first who
-- is signed in. True when the notice he saw is now down as p_done says.
create function board.notice_press(p_card text, p_next text, p_done boolean)
returns boolean
language plpgsql
set search_path = board, pg_temp
as $$
declare
  p board.progress;
  v_told boolean;
begin
  -- the lock holds off a writer until the press is in
  select * into p from board.progress where id = p_card for share;
  if not found or board.notice_key(p_next) = '' or board.notice_key(p.next) <> board.notice_key(p_next) then
    return false;
  end if;
  delete from board.progress_drops d
   where d.card = p.id and board.notice_key(d.words) = board.notice_key(p.next) and (d.put_back or d.done <> p_done)
  returning d.put_back or d.told or d.seen_at is not null into v_told;
  insert into board.progress_drops (card, name, state, words, detail, source, done, told)
    values (p.id, p.name, p.state, p.next, p.detail, p.source, p_done, coalesce(v_told, false))
    on conflict (card, board.notice_key(words)) do nothing;
  perform board.drops_prune();
  return true;
end;
$$;
revoke all on function board.notice_press(text, text, boolean) from public, anon, authenticated;

create or replace function public.board_drop(p_card text, p_next text)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare
  v_ok boolean;
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_ok := board.notice_press(p_card, p_next, false);
  return jsonb_build_object('ok', v_ok, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_drop(text, text) from public, anon;
grant execute on function public.board_drop(text, text) to authenticated;

create function public.board_done(p_card text, p_next text)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare
  v_ok boolean;
begin
  if not exists (select 1 from board.members where uid = auth.uid()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_ok := board.notice_press(p_card, p_next, true);
  return jsonb_build_object('ok', v_ok, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_done(text, text) from public, anon;
grant execute on function public.board_done(text, text) to authenticated;
comment on function public.board_done(text, text) is 'statusboard Progress tab: the Done button. Members only. ok is false when the card has other words than he saw; then nothing is marked.';

-- As before, and also when a writer has seen an earlier press. A row that stays as put back keeps which button it came from, so the page lists it there.
create or replace function public.board_drop_back(p_id bigint)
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
  if d.seen_at is not null or d.told then
    insert into board.progress_drops (card, name, state, words, detail, source, done, put_back)
      values (d.card, d.name, d.state, d.words, d.detail, d.source, d.done, true);
  end if;
  return jsonb_build_object('ok', true, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_drop_back(bigint) from public, anon;
grant execute on function public.board_drop_back(bigint) to authenticated;

commit;
notify pgrst, 'reload schema';
