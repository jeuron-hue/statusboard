-- statusboard 0002: let the rig send its booking lines with a one-purpose token.
-- Applied 15/12/26 to the travelboard project (ref nnnnonspfljdkrxstslw) as migration board_0002_rig_token.
--
-- In plain words:
--   * The rig keeps a long random token in a file of its own and sends it with each push.
--   * The database stores only the token's SHA-256 fingerprint, never the token. A fingerprint
--     cannot be turned back into the token, so it is safe to paste into a chat or a SQL line.
--   * public.board_rig_push_token is the one door: anyone may knock (anon), but it only adds
--     claims lines to board.rig when the token matches a stored fingerprint. It cannot read
--     anything, change progress rows or touch any other schema. A leaked token can only add
--     rig lines; delete its row in board.rig_tokens to shut it out.
--   * board.rig_token_add(label, fingerprint) registers a token. Only the database owner can
--     run it (Claude through the Supabase connector, or the dashboard SQL editor).
begin;

create table board.rig_tokens (
  id           integer generated always as identity primary key,
  label        text not null check (label ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  token_sha256 bytea not null unique check (length(token_sha256) = 32),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
alter table board.rig_tokens enable row level security;
revoke all on board.rig_tokens from public, anon, authenticated;
comment on table board.rig_tokens is 'statusboard Rig tab: SHA-256 fingerprints of the tokens the rig writer may push with. Owned by statusboard.';

create function board.rig_token_add(p_label text, p_sha256_hex text)
returns integer
language plpgsql
set search_path = board, pg_temp
as $$
declare v_id integer;
begin
  if p_sha256_hex !~ '^[0-9a-f]{64}$' then
    raise exception 'fingerprint must be 64 lower-case hex characters';
  end if;
  insert into board.rig_tokens (label, token_sha256) values (p_label, decode(p_sha256_hex, 'hex')) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function board.rig_token_add(text, text) from public, anon, authenticated;

create function public.board_rig_push_token(p_token text, p_lines jsonb, p_file_mtime timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = board, pg_temp
as $$
declare v_id integer;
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
  return board.rig_push(p_lines, p_file_mtime);
end;
$$;
revoke all on function public.board_rig_push_token(text, jsonb, timestamptz) from public;
grant execute on function public.board_rig_push_token(text, jsonb, timestamptz) to anon, authenticated;
comment on function public.board_rig_push_token(text, jsonb, timestamptz) is 'statusboard: the rig writer adds claims lines with its token. Adds rig lines only.';

commit;
