-- statusboard 0008: the Relay tab. The relay is Gary's message service between his chat
-- projects, Duet channels and Code projects: schema relay in this same Supabase project.
-- Applied 24/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration
-- statusboard_relay, with the unread rule below settled the same evening as migration
-- statusboard_relay_unread. This file is the result of both.
--
-- In plain words:
--   * public.board_relay is the page's read: members only, like board_rig. It adds no table and
--     only ever reads schema relay, which statusboard does not own and never changes.
--   * It returns every name on the relay with its side (chat, duet or code), every pair that may
--     message each other, and for each sender and receiver with a message still kept: when the
--     newest was sent, how many wait unread and when the oldest of those was sent.
--   * No message text, topic or id leaves through this door, and it marks nothing as read.
--   * Unread is the relay's own rule: read_at is null and expires_at is still ahead.
begin;

create function public.board_relay()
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
    'members', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'side', side) order by name) from relay.member), '[]'::jsonb),
    'pairs', coalesce((select jsonb_agg(jsonb_build_object('a', a, 'b', b) order by a, b) from relay.pair), '[]'::jsonb),
    'flow', coalesce((select jsonb_agg(jsonb_build_object(
        'from', f.sender, 'to', f.recipient, 'last', f.last, 'waiting', f.waiting, 'oldest', f.oldest) order by f.sender, f.recipient)
      from (select sender, recipient, max(sent_at) as last,
                   count(*) filter (where read_at is null and expires_at > now()) as waiting,
                   min(sent_at) filter (where read_at is null and expires_at > now()) as oldest
              from relay.msg group by sender, recipient) f), '[]'::jsonb),
    'now', now());
end;
$$;
revoke all on function public.board_relay() from public, anon;
grant execute on function public.board_relay() to authenticated;
comment on function public.board_relay() is 'statusboard: who may message whom on the relay, last use and unread counts, members only. Never message text, topics or ids.';

commit;
notify pgrst, 'reload schema';
