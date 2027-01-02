-- statusboard 0021: one Progress card for each project, with several matters on it (Gary, 02/01/27:
-- "my proposal is for each projectg to only write one card. if there are 2 things to do updated by either
-- one chat or 2 separate chats, each gets a done button and each chat signs with its chat name").
--
-- In plain words:
--   * A matter is one thing on a card: its text, whose move it is, when it is due, and the chat that wrote
--     it. Each is a row of its own in board.progress_matters, with its own Done and Drop on the page.
--   * A chat writes with one call, board.matters_put: "these are all of my matters now". It gives its
--     project's name and its own, and the database finds the card, since a card's title is not the
--     project's name (Gary, same evening: "the projects will have to know which title to write to as these
--     are not project titles"). It replaces that chat's own matters and nobody else's. An empty list clears
--     them. A chat that follows a closed one names it in takes_over, and its list then stands for both.
--   * Which project has which card is a list in board.progress_projects. It is data, as the apps of the Apps tab are:
--     a new project is one insert, and none of their names is in this file.
--   * The call answers with what the chat has to know: what Gary marked done, dropped or put back, and what
--     other chats have on the card. So there is nothing else to read or to mark afterwards. board.matters
--     reads the same without writing.
--   * The old way still works. board.progress_put, board.drops and board.drops_seen do what they did, and a
--     card's old line (next) shows as one matter signed with its source. An old write never touches a new
--     matter. A new write takes the old line off when it stands for it: signed with the chat's or the
--     project's name, named in takes_over, or the same words.
--   * Presses stay in board.progress_drops, one row for each text, with two columns more: the chat, and the
--     project where a card is for several. The same text sent again after a press stays off the lists,
--     whichever chat sends it and whichever way.
--   * No row is changed or removed here. Applied 02/01/27, before the page of v0.25.0 went live.
begin;

-- A project's name as it is compared: letters and digits only, so capitals, spaces and brackets don't count.
create function board.project_key(p text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$ select regexp_replace(lower(replace(coalesce(p, ''), '&', 'and')), '[^a-z0-9]', '', 'g'); $$;
revoke all on function board.project_key(text) from public, anon, authenticated;

create table board.progress_projects (
  name  text not null check (length(name) between 1 and 60 and board.project_key(name) <> ''),
  card  text not null,
  label text not null default '' check (length(label) <= 40)
);
create unique index progress_projects_name on board.progress_projects (board.project_key(name));
alter table board.progress_projects enable row level security;
revoke all on board.progress_projects from public, anon, authenticated;
comment on table board.progress_projects is 'statusboard Progress tab: which card each project writes on. One row for each name a project goes by. To add one: insert into board.progress_projects (name, card) values (''Name of the project'', ''id of its card''); on a card for several projects also label, the name its matters show. A card that is not there yet is made first, with board.progress_put. Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.progress_projects.label is 'Only on a card for several projects: the name shown on this project''s matters. Two names of one project have the same label.';

-- The card and label for a project's name: that name, or else the start of one, 4 characters or more, when all
-- names that begin so are the same project. Nothing when it is not known.
create function board.project_card(p_name text)
returns table (card text, label text)
language sql
stable
set search_path = board, pg_temp
as $$
  with known as (select x.card, x.label, board.project_key(x.name) as key from board.progress_projects x),
  hit as (select distinct k.card, k.label from known k where k.key = board.project_key(p_name)),
  starts as (select distinct k.card, k.label from known k
              where length(board.project_key(p_name)) >= 4 and starts_with(k.key, board.project_key(p_name)) and not exists (select 1 from hit))
  select h.card, h.label from hit h
  union all select s.card, s.label from starts s where (select count(*) from starts) = 1;
$$;
revoke all on function board.project_card(text) from public, anon, authenticated;

create table board.progress_matters (
  id         bigint generated always as identity primary key,
  card       text not null references board.progress (id),
  chat       text not null check (length(chat) between 1 and 60 and board.notice_key(chat) <> ''),
  project    text not null default '' check (length(project) <= 40),
  words      text not null check (length(words) <= 240 and board.notice_key(words) <> ''),
  detail     text not null default '' check (length(detail) <= 240),
  whose      text not null check (whose in ('gary', 'claude')),
  state      text not null check (state in ('needs_you', 'blocked', 'on_track')),
  due        text check (due ~ '^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z))?$'),
  updated_at timestamptz not null default now(),
  check (state <> 'needs_you' or whose = 'gary')
);
create unique index progress_matters_one on board.progress_matters (card, board.notice_key(chat), board.notice_key(project), board.notice_key(words));
alter table board.progress_matters enable row level security;
revoke all on board.progress_matters from public, anon, authenticated;
comment on table board.progress_matters is 'statusboard Progress tab: the matters on each card, one row each, written by board.matters_put. Owned by statusboard (jeuron-hue/statusboard).';
comment on column board.progress_matters.chat is 'The chat that wrote it. Only a call in this name, or one that takes it over, changes the row.';
comment on column board.progress_matters.project is 'Only on a card for several projects: the label of the one whose chat wrote it. A chat is known by this and its name.';
comment on column board.progress_matters.updated_at is 'When its chat last sent its list with this matter in it.';

alter table board.progress_drops add column chat text, add column project text not null default '';
comment on column board.progress_drops.chat is 'The chat whose matter he pressed on. Null for a card''s old line, whose writers read board.drops().';
comment on column board.progress_drops.project is 'The matter''s project, where its card is for several. Two projects on one card can have the same words.';
drop index board.progress_drops_notice;
create unique index progress_drops_notice on board.progress_drops (card, board.notice_key(project), board.notice_key(words));

-- True while these words stand on the card, as its old line or as a matter.
create function board.notice_on_card(p_card text, p_project text, p_words text)
returns boolean
language sql
stable
set search_path = board, pg_temp
as $$
  select (board.notice_key(p_project) = '' and exists (select 1 from board.progress p where p.id = p_card and board.notice_key(p.next) = board.notice_key(p_words)))
      or exists (select 1 from board.progress_matters m where m.card = p_card
                  and board.notice_key(m.project) = board.notice_key(p_project) and board.notice_key(m.words) = board.notice_key(p_words));
$$;
revoke all on function board.notice_on_card(text, text, text) from public, anon, authenticated;

create or replace function board.drops_prune()
returns void
language sql
set search_path = board, pg_temp
as $$
  delete from board.progress_drops d
   where d.at < now() - interval '60 days' and not board.notice_on_card(d.card, d.project, d.words);
$$;
revoke all on function board.drops_prune() from public, anon, authenticated;

-- ---------- the old way: the writers' read, as before ----------
-- Only presses on a card's old line. board.matters_put tells the chats of those on their matters, and a
-- writer of the old way could otherwise mark one as seen that its chat has not heard of.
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
   where d.chat is null
   order by d.seen_at is not null, d.at desc, d.id desc;
$$;
revoke all on function board.drops() from public, anon, authenticated;

-- ---------- the chats' call ----------

-- A time as Gary reads it.
create function board.sgt(p timestamptz)
returns text
language sql
stable
set search_path = pg_catalog, pg_temp
as $$ select to_char(p at time zone 'Asia/Singapore', 'DD/MM/YY HH24MI" hrs"'); $$;
revoke all on function board.sgt(timestamptz) from public, anon, authenticated;

create function board.matters_put(project text, chat text, matters jsonb, takes_over text[] default '{}')
returns json
language plpgsql
set search_path = board, pg_temp
as $$
#variable_conflict use_column
declare
  c_most constant integer := 6;
  v_card text;
  v_label text;                   -- the project's name on a card for several, else empty
  v_chat text := btrim(regexp_replace(coalesce(matters_put.chat, ''), '\s+', ' ', 'g'));
  v_names text[];                 -- the chats this list stands for, as they are compared
  v_signed text[];                -- the project's own names: what was written the old way is often signed so
  v_bad text[] := '{}';
  v_list jsonb := '[]';           -- the matters, checked and tidied
  v_keys text[] := '{}';
  v_one jsonb;
  v_field text;
  v_at text;                      -- "Matter 2", for the messages
  v_text text; v_detail text; v_whose text; v_state text; v_due text; v_key text;
  v_old boolean;                  -- this list stands for the card's old line too
  v_pressed json; v_removed json; v_others json; v_tell bigint[];
  v_unknown text;
  v_tip boolean;                  -- something in v_others could be taken over
  p board.progress;
  i integer := 0;
begin
  -- 1. Who writes, and on which card.
  if board.notice_key(v_chat) = '' or length(v_chat) > 60 then
    raise exception 'chat is missing or over 60 characters. Give the name of the chat you are in, for example chat => ''Chat 50''.';
  end if;
  select c.card, c.label into v_card, v_label from board.project_card(matters_put.project) c;
  if v_card is null then
    raise exception 'there is no project "%" on the list. Give the name of the project your chat is in, as one of these: %.', coalesce(matters_put.project, ''),
      (select string_agg(x.name, ', ' order by lower(x.name)) from board.progress_projects x);
  end if;
  if matters_put.matters is null or jsonb_typeof(matters_put.matters) <> 'array' then
    raise exception 'matters has to be a list, [ {...}, {...} ], with all of your matters on this card. Send [] when you have none.';
  end if;
  if jsonb_array_length(matters_put.matters) > c_most then
    raise exception 'you sent % matters and a card takes % from one chat. Keep those that Gary has to see first, and put small steps in the detail of one.', jsonb_array_length(matters_put.matters), c_most;
  end if;
  v_names := array(select distinct board.notice_key(x) from unnest(array_append(coalesce(matters_put.takes_over, '{}'), v_chat)) x where board.notice_key(x) <> '');
  v_signed := array(select board.project_key(x.name) from board.progress_projects x where x.card = v_card and x.label = v_label and starts_with(board.project_key(x.name), board.project_key(matters_put.project)));

  -- 2. The matters. All that is wrong is said at once.
  for v_one in select value from jsonb_array_elements(matters_put.matters) loop
    i := i + 1;
    v_at := 'Matter ' || i;
    if jsonb_typeof(v_one) <> 'object' then
      v_bad := v_bad || (v_at || ' has to be an object, {"text": "...", "whose": "gary"}');
      continue;
    end if;
    select string_agg(k, ', ' order by k) into v_field from jsonb_object_keys(v_one) k where k not in ('text', 'whose', 'due', 'detail', 'state');
    if v_field is not null then
      v_bad := v_bad || format('%s has a field that is not known: %s. The fields are text, whose, due, detail and state', v_at, v_field);
    end if;
    v_text := btrim(regexp_replace(coalesce(v_one->>'text', ''), '\s+', ' ', 'g'));
    v_detail := btrim(regexp_replace(coalesce(v_one->>'detail', ''), '\s+', ' ', 'g'));
    v_whose := lower(btrim(coalesce(v_one->>'whose', '')));
    v_state := lower(btrim(coalesce(v_one->>'state', '')));
    v_due := nullif(btrim(coalesce(v_one->>'due', '')), '');
    if board.notice_key(v_text) = '' then
      v_bad := v_bad || (v_at || ' has no text. Write in one sentence what has to be done');
    elsif length(v_text) > 240 then
      v_bad := v_bad || format('%s has a text of %s characters and the card takes 240. Cut it, or move part of it to detail', v_at, length(v_text));
    end if;
    if length(v_detail) > 240 then
      v_bad := v_bad || format('%s has a detail of %s characters and the card takes 240', v_at, length(v_detail));
    end if;
    if position(chr(8212) in v_text || v_detail) > 0 then
      v_bad := v_bad || (v_at || ' has an em dash. Write it without');
    end if;
    if v_whose not in ('gary', 'claude') then
      v_bad := v_bad || (v_at || ' needs whose: "gary" when the next move is his, "claude" when it is not');
    end if;
    if v_state = '' then
      v_state := case when v_whose = 'gary' then 'needs_you' else 'on_track' end;
    elsif v_state not in ('needs_you', 'blocked', 'on_track') then
      v_bad := v_bad || format('%s has the state "%s". Leave state out, or use blocked when it is stuck, or on_track for a move of his that can wait. A matter that is over is left out of the list', v_at, v_state);
    elsif v_state = 'needs_you' and v_whose = 'claude' then
      v_bad := v_bad || (v_at || ' says needs_you and whose claude. If Gary has to act, whose is "gary"');
    end if;
    if v_due is not null then
      -- A time with no offset is Singapore time.
      if v_due ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$' then v_due := v_due || '+08:00'; end if;
      begin
        if v_due !~ '^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?([+-]\d{2}:\d{2}|Z))?$' then raise exception 'form'; end if;
        perform v_due::timestamptz;
      exception when others then
        v_bad := v_bad || format('%s has the due date "%s". Write 2027-01-15, or 2027-01-15T18:30 with a time in Singapore', v_at, v_due);
      end;
    end if;
    v_key := board.notice_key(v_text);
    if v_key = any (v_keys) then
      v_bad := v_bad || (v_at || ' has the same text as one above it. Send it once');
    end if;
    v_keys := v_keys || v_key;
    v_list := v_list || jsonb_build_object('words', v_text, 'detail', v_detail, 'whose', v_whose, 'state', v_state, 'due', v_due);
  end loop;
  if cardinality(v_bad) > 0 then
    raise exception 'Nothing was saved. %.', array_to_string(v_bad, '. ');
  end if;

  -- 3. The card. The lock makes two chats, and Gary's presses, take turns.
  select * into p from board.progress x where x.id = v_card for update;
  if not found then
    raise exception 'the project "%" is down for the card "%", which is not there. Tell Gary that statusboard''s list is wrong.', matters_put.project, v_card;
  end if;
  v_old := (p.state <> 'idle' or p.next <> '' or p.detail <> '')
    and (board.notice_key(p.source) = any (v_names) or board.project_key(p.source) = any (v_signed) or board.notice_key(p.next) = any (array(select board.notice_key(x->>'words') from jsonb_array_elements(v_list) x)));

  -- 4. What he pressed: all that these chats have not been told yet, and each press on a text in this list.
  select array_agg(d.id) into v_tell from board.progress_drops d
   where d.card = v_card and case
      when d.chat is null then (d.seen_at is null and (board.notice_key(d.source) = any (v_names) or board.project_key(d.source) = any (v_signed))) or (v_label = '' and board.notice_key(d.words) = any (v_keys))
      else d.project = v_label and ((d.seen_at is null and board.notice_key(d.chat) = any (v_names)) or board.notice_key(d.words) = any (v_keys)) end;
  select json_agg(json_build_object(
      'what', case when d.put_back then 'put back' when d.done then 'done' else 'dropped' end, 'text', d.words, 'when', board.sgt(d.at),
      'do', case
        when d.put_back and board.notice_key(d.words) = any (v_keys) then 'He wants it after all. It is on the card.'
        when d.put_back then 'He wants it after all. Put it in your list again if it is still open.'
        when d.done then 'He did it. Treat it as finished, leave it out of your next list and don''t raise it again in other words.'
        else 'He doesn''t want it. Leave it out of your next list and don''t raise it again in other words, unless something new happens.' end)
      order by d.seen_at is not null, d.at desc, d.id desc)
    into v_pressed from board.progress_drops d where d.id = any (v_tell);

  -- 5. This list in place of what these chats had. What goes off with no word from him is told, and the small
  -- text of an old line always, since the old way put other matters in there.
  select json_agg(json_build_object('text', case when g.news then g.words end, 'detail', nullif(g.detail, ''), 'chat', g.chat) order by g.updated_at desc) into v_removed
    from (select o.*, not board.notice_key(o.words) = any (v_keys) and not exists (select 1 from board.progress_drops d where d.card = v_card and not d.put_back
                   and d.project = o.project and board.notice_key(d.words) = board.notice_key(o.words)) as news
            from (select m.words, m.detail, m.project, m.chat, m.updated_at, false as old from board.progress_matters m where m.card = v_card and m.project = v_label and board.notice_key(m.chat) = any (v_names)
                  union all select p.next, p.detail, '', p.source, p.updated_at, true where v_old and (p.next <> '' or p.detail <> '')) o) g
   where g.news or (g.old and g.detail <> '');
  select string_agg('"' || btrim(x) || '"', ', ') into v_unknown from unnest(coalesce(matters_put.takes_over, '{}')) x
   where board.notice_key(x) <> '' and board.notice_key(x) <> board.notice_key(p.source)
     and not exists (select 1 from board.progress_matters m where m.card = v_card and m.project = v_label and board.notice_key(m.chat) = board.notice_key(x))
     and not exists (select 1 from board.progress_drops d where d.card = v_card and board.notice_key(coalesce(d.chat, d.source)) = board.notice_key(x));
  delete from board.progress_matters m
   where m.card = v_card and m.project = v_label and board.notice_key(m.chat) = any (v_names)
     and (board.notice_key(m.chat) <> board.notice_key(v_chat) or not board.notice_key(m.words) = any (v_keys));
  insert into board.progress_matters (card, chat, project, words, detail, whose, state, due)
    select v_card, v_chat, v_label, x->>'words', x->>'detail', x->>'whose', x->>'state', x->>'due' from jsonb_array_elements(v_list) x
    on conflict (card, board.notice_key(chat), board.notice_key(project), board.notice_key(words)) do update
      set chat = excluded.chat, words = excluded.words, detail = excluded.detail, whose = excluded.whose,
          state = excluded.state, due = excluded.due, updated_at = now();
  -- The card's own row says who wrote last, unless an old line is still on it.
  if v_old or (p.state = 'idle' and p.next = '' and p.detail = '') then
    update board.progress x set state = 'idle', next = '', detail = '', whose = null, due = null, source = v_chat, updated_at = now(), written_at = now() where x.id = v_card;
  end if;
  delete from board.progress_drops d where d.id = any (v_tell) and d.put_back;
  update board.progress_drops d set seen_by = v_chat, seen_at = now() where d.id = any (v_tell) and d.seen_at is null;
  perform board.drops_prune();

  -- 6. The rest of the card, for its information.
  select json_agg(json_build_object('text', o.matter, 'project', o.project, 'whose', o.whose, 'due', o.due, 'chat', o.chat, 'last_written', board.sgt(o.updated_at), 'gary_pressed', o.pressed)
      order by o.pressed is not null, o.updated_at desc), bool_or(coalesce(o.project, '') in ('', v_label)) into v_others, v_tip
    from board.matters(v_card) o where o.on_card and (board.notice_key(o.chat) <> board.notice_key(v_chat) or coalesce(o.project, '') <> v_label);
  return json_strip_nulls(json_build_object(
    'saved', format('%s %s of %s on the card %s', jsonb_array_length(v_list), case when jsonb_array_length(v_list) = 1 then 'matter' else 'matters' end, concat_ws(', ', nullif(v_label, ''), v_chat), p.name),
    'gary_pressed', v_pressed,
    'taken_off', v_removed,
    'other_chats', v_others,
    'note', nullif(concat_ws(' ',
      case when v_removed is not null then 'taken_off was on the card and is not in your list. If one of them is still open, send your whole list again with it.' end,
      case when v_tip then 'other_chats stays as it is. If one of those names is you, or a closed chat whose work you go on with, send your whole list again with takes_over => array[''that name'']: its matters go and your list stands for both.' end,
      case when v_unknown is not null then format('takes_over: nothing of this project on this card is by %s.', v_unknown) end), '')));
end;
$$;
revoke all on function board.matters_put(text, text, jsonb, text[]) from public, anon, authenticated;
comment on function board.matters_put(text, text, jsonb, text[]) is 'statusboard Progress tab: a chat sends all of its matters, and the board finds its project''s card. Replaces that chat''s own matters, and those of the closed chats of the same project named in takes_over; [] clears them. Each matter: text (at most 240 characters) and whose (gary or claude), and if wanted due (2027-01-15 or 2027-01-15T18:30), detail (240) and state (blocked, or on_track for a move of his that can wait). Read the answer: gary_pressed says what he marked done, dropped or put back. Example: select board.matters_put(project => ''Filter'', chat => ''Chat 12'', matters => $m$[{"text": "Pick a day for the test", "whose": "gary", "due": "2027-01-15"}]$m$);';

-- Every matter and every press of the last 60 days, to read without writing. Nothing is marked by it.
create function board.matters(p_of text default null)
returns table (card text, project text, matter text, detail text, whose text, state text, due text, chat text, updated_at timestamptz, on_card boolean, pressed text, pressed_at timestamptz)
language sql
stable
set search_path = board, pg_temp
as $$
  with here as (
    select m.card, m.project, m.words, m.detail, m.whose, m.state, m.due, m.chat, m.updated_at from board.progress_matters m
    union all
    select p.id, '', p.next, p.detail, p.whose, p.state, p.due, p.source, p.updated_at from board.progress p where p.state <> 'idle' and p.next <> ''
  ), list as (
    select h.card, h.project, h.words, h.detail, h.whose, h.state, h.due, h.chat, h.updated_at, true as on_card,
           case when d.put_back then 'put back' when d.done then 'done' when not d.done then 'dropped' end as pressed, d.at as pressed_at
      from here h left join board.progress_drops d on d.card = h.card and board.notice_key(d.project) = board.notice_key(h.project) and board.notice_key(d.words) = board.notice_key(h.words)
    union all
    select d.card, d.project, d.words, d.detail, null, d.state, null, coalesce(d.chat, d.source), null, false,
           case when d.put_back then 'put back' when d.done then 'done' else 'dropped' end, d.at
      from board.progress_drops d
     where not exists (select 1 from here h where h.card = d.card and board.notice_key(d.project) = board.notice_key(h.project) and board.notice_key(d.words) = board.notice_key(h.words))
  )
  select l.card, nullif(l.project, ''), l.words, nullif(l.detail, ''), l.whose, l.state, l.due, l.chat, l.updated_at, l.on_card, l.pressed, l.pressed_at
    from list l
   where p_of is null or l.card = coalesce((select c.card from board.project_card(p_of) c), lower(btrim(p_of)))
   order by l.card, l.pressed is not null, not l.on_card, coalesce(l.pressed_at, l.updated_at) desc;
$$;
revoke all on function board.matters(text) from public, anon, authenticated;
comment on function board.matters(text) is 'statusboard Progress tab: what is on a project''s card (its name, or the card''s id), or on all of them, by which chat, and what Gary pressed in the last 60 days. Open matters have on_card true and pressed null or put back. Only reads; a chat is told of its presses by board.matters_put.';

-- ---------- the page ----------

-- As before, with a field more on each card: matters, all that is on it and not idle, the old line among
-- them (old, id 0). press is the id of the press that takes a matter off the lists. The old line is left out when a
-- matter has the same words. Each drop also says its project.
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
      'matters', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', m.id, 'old', m.id = 0, 'text', m.words, 'detail', m.detail, 'project', m.project, 'chat', m.chat, 'whose', m.whose,
          'state', m.state, 'due', m.due, 'updated_at', m.updated_at,
          'press', (select d.id from board.progress_drops d where d.card = p.id and not d.put_back
                     and board.notice_key(d.project) = board.notice_key(m.project) and board.notice_key(d.words) = board.notice_key(m.words))) order by m.id), '[]'::jsonb)
        from (select x.id, x.words, x.detail, x.project, x.chat, x.whose, x.state, x.due, x.updated_at from board.progress_matters x where x.card = p.id
              union all
              select 0, p.next, p.detail, '', p.source, p.whose, p.state, p.due, p.updated_at
               where p.state <> 'idle' and not exists (select 1 from board.progress_matters x where x.card = p.id
                 and board.notice_key(x.project) = '' and board.notice_key(x.words) = board.notice_key(p.next))) m),
      'drops', (select coalesce(jsonb_agg(jsonb_build_object(
          'id', d.id, 'words', d.words, 'source', d.source, 'at', d.at, 'done', d.done, 'put_back', d.put_back, 'project', d.project,
          'seen_by', d.seen_by, 'seen_at', d.seen_at, 'on_card', d.here) order by d.at desc, d.id desc), '[]'::jsonb)
        from (select x.*, board.notice_on_card(x.card, x.project, x.words) as here from board.progress_drops x where x.card = p.id) d
        where d.here or d.seen_at is null or d.at > now() - interval '7 days')
      ) order by p.sort_order, p.id)
    from board.progress p), '[]'::jsonb);
end;
$$;
revoke all on function public.board_progress() from public, anon;
grant execute on function public.board_progress() to authenticated;

-- Puts a press down for the matter he saw, or for the card's old line. True when it is now down as p_done
-- says. Only the page's functions below call it, and they ask first who is signed in.
create function board.matter_press(p_card text, p_project text, p_words text, p_done boolean)
returns boolean
language plpgsql
set search_path = board, pg_temp
as $$
declare
  p board.progress;
  m board.progress_matters;
  v_told boolean;
begin
  -- the lock holds off a writer until the press is in
  select * into p from board.progress where id = p_card for share;
  if not found or board.notice_key(p_words) = '' or p_done is null then
    return false;
  end if;
  select * into m from board.progress_matters x where x.card = p.id
     and board.notice_key(x.project) = board.notice_key(p_project) and board.notice_key(x.words) = board.notice_key(p_words)
   order by x.updated_at desc, x.id desc limit 1;
  if not found then
    if board.notice_key(p_project) <> '' or board.notice_key(p.next) <> board.notice_key(p_words) then
      return false;
    end if;
    m.words := p.next; m.detail := p.detail; m.state := p.state; m.project := '';
  end if;
  delete from board.progress_drops d
   where d.card = p.id and board.notice_key(d.project) = board.notice_key(m.project) and board.notice_key(d.words) = board.notice_key(m.words)
     and (d.put_back or d.done <> p_done)
  returning d.put_back or d.told or d.seen_at is not null into v_told;
  insert into board.progress_drops (card, name, state, words, detail, source, done, told, chat, project)
    values (p.id, p.name, m.state, m.words, m.detail, coalesce(m.chat, p.source), p_done, coalesce(v_told, false), m.chat, m.project)
    on conflict (card, board.notice_key(project), board.notice_key(words)) do nothing;
  perform board.drops_prune();
  return true;
end;
$$;
revoke all on function board.matter_press(text, text, text, boolean) from public, anon, authenticated;

-- Pages before v0.25.0 press through public.board_drop and public.board_done, which call this one.
create or replace function board.notice_press(p_card text, p_next text, p_done boolean)
returns boolean
language sql
set search_path = board, pg_temp
as $$ select board.matter_press(p_card, '', p_next, p_done); $$;
revoke all on function board.notice_press(text, text, boolean) from public, anon, authenticated;

create function public.board_press(p_card text, p_project text, p_text text, p_done boolean)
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
  v_ok := board.matter_press(p_card, p_project, p_text, p_done);
  return jsonb_build_object('ok', v_ok, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_press(text, text, text, boolean) from public, anon;
grant execute on function public.board_press(text, text, text, boolean) to authenticated;
comment on function public.board_press(text, text, text, boolean) is 'statusboard Progress tab: Done (p_done true) or Drop on one matter. Members only. ok is false when the card no longer has the text he saw; then nothing is marked.';

-- As before; a row that stays as put back keeps its chat and project too.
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
    insert into board.progress_drops (card, name, state, words, detail, source, done, put_back, chat, project)
      values (d.card, d.name, d.state, d.words, d.detail, d.source, d.done, true, d.chat, d.project);
  end if;
  return jsonb_build_object('ok', true, 'cards', public.board_progress());
end;
$$;
revoke all on function public.board_drop_back(bigint) from public, anon;
grant execute on function public.board_drop_back(bigint) to authenticated;

commit;
notify pgrst, 'reload schema';
