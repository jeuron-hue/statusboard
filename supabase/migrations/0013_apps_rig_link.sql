-- statusboard 0013: a tile with a second address, for the rig, and the kind rig for its line
-- (Local LLM's chat page, Gary's ask of 29/12/26).
-- NOT APPLIED when this file was written: the localllm-worldsim channel applies it, before the
-- release that uses it is merged, and then adds the row. This repo is public, so neither address
-- is in it.
--
-- In plain words:
--   * board.apps.rig_link is the address the tile opens on a Windows computer; link stays the
--     address everywhere else. It is the one place where plain http is allowed, and only to
--     localhost with a port and nothing after it: a program on that very computer. The page checks
--     the same again (L.rigLink). Every other address on the board stays https.
--   * An https address, in link or rig_link, may now name a port. Still no user name or password.
--   * live = 'rig': the page says who has the rig's card, worked out from the Rig tab's own read,
--     board_rig. Nothing here reads the rig's tables.
--   * public.board_apps passes rig_link on. Nothing else in it changes, and its grants stay.
begin;

alter table board.apps add column rig_link text
  constraint apps_rig_link_check check (length(rig_link) <= 300 and (rig_link ~ '^http://localhost:[1-9][0-9]{1,4}/$' or rig_link ~ '^https://[a-z0-9.-]+(:[1-9][0-9]{0,4})?/[^\s@%]*$'));
comment on column board.apps.rig_link is 'Where the tile opens on a Windows computer: http://localhost:<port>/ or an https address. Null when link is right everywhere.';

alter table board.apps drop constraint apps_link_check;
alter table board.apps add constraint apps_link_check check (length(link) <= 300 and link ~ '^https://[a-z0-9.-]+(:[1-9][0-9]{0,4})?/[^\s@%]*$');

alter table board.apps drop constraint apps_live_check;
alter table board.apps add constraint apps_live_check check (live in ('shop', 'travel', 'aichat', 'news', 'rig'));
comment on column board.apps.live is 'Which of the app''s own tables board_apps reads for this tile: shop, travel or aichat. news and rig: the page uses the News or Rig tab''s read.';

create or replace function public.board_apps()
returns jsonb
language plpgsql
stable
security definer
set search_path = board, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_travel uuid;
  v_live jsonb := '{}'::jsonb;
begin
  select travel_uid into v_travel from board.members where uid = v_uid;
  if not found then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  begin v_live := v_live || jsonb_build_object('shop', board.app_live_shop(v_uid));
  exception when others then v_live := v_live || '{"shop": {"failed": true}}'; end;
  begin
    if v_travel is null then raise exception 'no Travelboard sign-in set'; end if;
    v_live := v_live || jsonb_build_object('travel', board.app_live_travel(v_travel));
  exception when others then v_live := v_live || '{"travel": {"failed": true}}'; end;
  begin v_live := v_live || jsonb_build_object('aichat', board.app_live_aichat(v_uid));
  exception when others then v_live := v_live || '{"aichat": {"failed": true}}'; end;
  return jsonb_build_object(
    'apps', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'section', section, 'link', link, 'rig_link', rig_link, 'no_link', no_link, 'live', live, 'card', card,
        'line', line, 'version', line_version, 'to_test', to_test, 'by', line_by, 'at', line_at) order by sort_order, id)
      from board.apps), '[]'::jsonb),
    'live', v_live,
    'now', now());
end;
$$;
revoke all on function public.board_apps() from public, anon;
grant execute on function public.board_apps() to authenticated;

commit;
notify pgrst, 'reload schema';
