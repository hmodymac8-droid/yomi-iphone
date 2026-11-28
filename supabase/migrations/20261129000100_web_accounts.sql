-- Yomi on the web: optional accounts (a name and a password, nothing else), so someone's follows, place and settings
-- follow them to any device.
--
-- Safety, in short:
--   * Everything is in the schema "web_private", which the internet can't reach: no grants to visitors, row level
--     security on with no policies, and the API only serves "public". The only way in is the functions below.
--   * This doesn't use Supabase's own sign-in (auth.users). Nobody gets the "authenticated" role from it, so an
--     account here gives no access to any other table of the project, and no project setting has to be loosened.
--   * Passwords: the browser sends a long key worked out from the password (src/web/account.ts), never the password.
--     Here that key is hashed again with bcrypt. Codes and sign-in tokens are long and random; only their SHA-256 is
--     kept. A leak of these tables gives nobody a way to sign in with a token or a code.
--   * Every function works out whose account it is from the token alone. No function takes an account id, so there is
--     no way to ask for someone else's things.
--   * A code works once. The same statement that checks it replaces it, so two tries at once can't both succeed.
--   * Tries are limited per visitor, per account and in total. Failures are answers, not errors: an error would undo
--     the count of tries.
--   * Sizes are limited per item and per account, and new data is refused when the database is nearly full.
--   * There is nothing here to compare people by (no scores, no ranks). Changing your own data only affects you.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema web_private;
revoke all on schema web_private from public, anon, authenticated;

create table web_private.accounts (
  id uuid primary key default gen_random_uuid(),
  -- as it was typed; and a fingerprint of its one standard spelling, which is what must be unique
  name text not null check (length(name) between 1 and 200),
  name_key text not null unique check (name_key ~ '^[0-9a-f]{64}$'),
  pass text not null,
  -- goes up by one with every saved change: devices ask for what is newer than the last number they saw
  rev bigint not null default 0,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);

-- 'login': signs in without the password. 'reset': sets a new password.
create table web_private.codes (
  account_id uuid not null references web_private.accounts on delete cascade,
  kind text not null check (kind in ('login', 'reset')),
  slot smallint not null,
  hash bytea not null,
  primary key (account_id, kind, slot)
);

create table web_private.sessions (
  token_hash bytea primary key,
  account_id uuid not null references web_private.accounts on delete cascade,
  created_at timestamptz not null default now(),
  used_at timestamptz not null default now()
);
create index sessions_account on web_private.sessions (account_id, used_at);

create table web_private.items (
  account_id uuid not null references web_private.accounts on delete cascade,
  kind text not null check (kind in ('progress', 'follow', 'settings')),
  key text not null check (length(key) between 1 and 700),
  -- null: removed (kept so other devices remove it too)
  value jsonb,
  size integer not null,
  rev bigint not null,
  primary key (account_id, kind, key)
);
create index items_rev on web_private.items (account_id, rev);

-- how often something was tried lately (the visitor's address only as a fingerprint; old rows are cleared)
create table web_private.tries (
  bucket text primary key,
  n integer not null,
  since timestamptz not null
);
create index tries_since on web_private.tries (since);

alter table web_private.accounts enable row level security;
alter table web_private.codes enable row level security;
alter table web_private.sessions enable row level security;
alter table web_private.items enable row level security;
alter table web_private.tries enable row level security;
revoke all on all tables in schema web_private from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- Helpers (not reachable from outside: the schema is closed, and their execute right is taken away too)
-- ---------------------------------------------------------------------------------------------------------------------

-- Who is asking, as a fingerprint. Cloudflare, in front of Supabase, sets cf-connecting-ip itself, so a visitor can't
-- choose it. One home's IPv6 addresses (a /64) count as one.
create function web_private.visitor() returns text
language plpgsql stable set search_path = ''
as $$
declare
  h jsonb := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  raw text := btrim(coalesce(h ->> 'cf-connecting-ip', split_part(h ->> 'x-forwarded-for', ',', 1), ''));
  a inet;
begin
  begin
    a := raw::inet;
    if family(a) = 6 then a := network(set_masklen(a, 64)); end if;
    raw := host(a);
  exception when others then
    raw := 'unknown';
  end;
  return left(encode(sha256(convert_to('yomi:' || raw, 'UTF8')), 'hex'), 32);
end;
$$;

-- Counts one try. Returns 0 when it is allowed, or how many seconds to wait.
create function web_private.wait_for(p_bucket text, p_limit integer, p_seconds integer) returns integer
language plpgsql set search_path = ''
as $$
declare
  t web_private.tries;
  right_now timestamptz := clock_timestamp();
begin
  insert into web_private.tries as x (bucket, n, since) values (p_bucket, 1, right_now)
  on conflict (bucket) do update
    set n = case when x.since < right_now - make_interval(secs => p_seconds) then 1 else least(x.n + 1, 1000000) end,
        since = case when x.since < right_now - make_interval(secs => p_seconds) then right_now else x.since end
  returning * into t;
  if random() < 0.01 then
    delete from web_private.tries where bucket in (
      select bucket from web_private.tries where since < right_now - interval '1 day' limit 500 for update skip locked);
  end if;
  if t.n <= p_limit then return 0; end if;
  return greatest(1, ceil(extract(epoch from t.since + make_interval(secs => p_seconds) - right_now))::integer);
end;
$$;

-- 25 letters and digits that can't be mistaken for each other, in groups: 125 random bits.
create function web_private.new_code() returns text
language plpgsql volatile set search_path = ''
as $$
declare
  letters constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  b bytea := extensions.gen_random_bytes(25);
  c text := '';
begin
  for i in 0..24 loop
    if i > 0 and i % 5 = 0 then c := c || '-'; end if;
    c := c || substr(letters, (get_byte(b, i) & 31) + 1, 1);
  end loop;
  return c;
end;
$$;

-- A code however it was typed: spaces, dashes and lower case don't matter, and O/I/L are read as 0/1/1.
create function web_private.code_hash(p_code text) returns bytea
language sql immutable set search_path = ''
as $$
  select sha256(convert_to(
    regexp_replace(translate(upper(left(coalesce(p_code, ''), 200)), 'OIL', '011'), '[^0-9A-Z]', '', 'g'), 'UTF8'));
$$;

-- Fresh codes for an account (its earlier ones stop working): five to sign in, two to set a new password.
create function web_private.make_codes(p_account uuid) returns jsonb
language plpgsql volatile set search_path = ''
as $$
declare
  c text;
  login jsonb := '[]';
  reset jsonb := '[]';
begin
  delete from web_private.codes where account_id = p_account;
  for i in 1..5 loop
    c := web_private.new_code();
    insert into web_private.codes values (p_account, 'login', i, web_private.code_hash(c));
    login := login || to_jsonb(c);
  end loop;
  for i in 1..2 loop
    c := web_private.new_code();
    insert into web_private.codes values (p_account, 'reset', i, web_private.code_hash(c));
    reset := reset || to_jsonb(c);
  end loop;
  return jsonb_build_object('login', login, 'reset', reset);
end;
$$;

-- Uses a code: true for exactly one caller, who gets its replacement.
create function web_private.use_code(p_account uuid, p_kind text, p_code text) returns text
language plpgsql volatile set search_path = ''
as $$
declare
  fresh text := web_private.new_code();
begin
  update web_private.codes set hash = web_private.code_hash(fresh)
  where account_id = p_account and kind = p_kind and hash = web_private.code_hash(p_code);
  if not found then return null; end if;
  return fresh;
end;
$$;

-- A new sign-in. An account keeps its 20 latest.
create function web_private.new_session(p_account uuid) returns text
language plpgsql volatile set search_path = ''
as $$
declare
  token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into web_private.sessions (token_hash, account_id) values (sha256(convert_to(token, 'UTF8')), p_account);
  delete from web_private.sessions where token_hash in (
    select token_hash from web_private.sessions where account_id = p_account
    order by used_at desc, created_at desc offset 20);
  update web_private.accounts set seen_at = now() where id = p_account;
  return token;
end;
$$;

-- Whose token this is, or null. Unused for 180 days, it no longer works.
create function web_private.account_of(p_token text) returns uuid
language plpgsql volatile set search_path = ''
as $$
declare
  s web_private.sessions;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into s from web_private.sessions where token_hash = sha256(convert_to(p_token, 'UTF8'));
  if not found then return null; end if;
  if s.used_at < now() - interval '180 days' then
    delete from web_private.sessions where token_hash = s.token_hash;
    return null;
  end if;
  if s.used_at < now() - interval '1 hour' then
    update web_private.sessions set used_at = now() where token_hash = s.token_hash;
    update web_private.accounts set seen_at = now() where id = s.account_id;
  end if;
  return s.account_id;
end;
$$;

-- Takes as long for a name that doesn't exist as for a wrong password.
create function web_private.right_password(p_hash text, p_pass text) returns boolean
language plpgsql stable set search_path = ''
as $$
begin
  return extensions.crypt(p_pass, coalesce(p_hash, '$2a$10$abcdefghijklmnopqrstuu')) = p_hash and p_hash is not null;
end;
$$;

create function web_private.too_full() returns boolean
language sql stable set search_path = ''
as $$ select pg_database_size(current_database()) > 460::bigint * 1024 * 1024 $$;

revoke all on all functions in schema web_private from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- What the website may call. Each answers {"ok": true, …} or {"error": "…", "wait": seconds}.
-- ---------------------------------------------------------------------------------------------------------------------

create function public.web_account_create(p_name text, p_key text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  who text := web_private.visitor();
  w integer;
  new_id uuid;
begin
  if p_name is null or length(p_name) not between 1 and 200
     or p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_pass is null or p_pass !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  w := web_private.wait_for('try-new:' || who, 40, 3600);
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  if exists (select 1 from web_private.accounts where name_key = p_key) then
    return jsonb_build_object('error', 'taken');
  end if;
  w := greatest(web_private.wait_for('new:' || who, 10, 3600), web_private.wait_for('new', 300, 3600));
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  if web_private.too_full() then return jsonb_build_object('error', 'full'); end if;
  insert into web_private.accounts (name, name_key, pass)
  values (p_name, p_key, extensions.crypt(p_pass, extensions.gen_salt('bf', 10)))
  on conflict (name_key) do nothing
  returning id into new_id;
  if new_id is null then return jsonb_build_object('error', 'taken'); end if;
  return jsonb_build_object('ok', true, 'id', new_id, 'name', p_name,
    'token', web_private.new_session(new_id), 'codes', web_private.make_codes(new_id));
end;
$$;

create function public.web_account_sign_in(p_key text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  who text := web_private.visitor();
  w integer;
  a web_private.accounts;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_pass is null or p_pass !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  w := web_private.wait_for('in:' || who, 40, 900);
  if w = 0 then w := web_private.wait_for('in:' || who || ':' || p_key, 10, 900); end if;
  -- guessing one account's password from many places at once (its owner can still use a code)
  if w = 0 then w := web_private.wait_for('in:all:' || p_key, 60, 3600); end if;
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  select * into a from web_private.accounts where name_key = p_key;
  if not web_private.right_password(a.pass, p_pass) then return jsonb_build_object('error', 'wrong'); end if;
  delete from web_private.tries where bucket = 'in:' || who || ':' || p_key;
  return jsonb_build_object('ok', true, 'id', a.id, 'name', a.name, 'token', web_private.new_session(a.id));
end;
$$;

-- Signs in with a login code. Its replacement comes back.
create function public.web_account_code_sign_in(p_key text, p_code text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  w integer := web_private.wait_for('code:' || web_private.visitor(), 20, 900);
  a web_private.accounts;
  fresh text;
begin
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  select * into a from web_private.accounts where name_key = p_key;
  if found then fresh := web_private.use_code(a.id, 'login', p_code); end if;
  if fresh is null then return jsonb_build_object('error', 'wrong'); end if;
  return jsonb_build_object('ok', true, 'id', a.id, 'name', a.name,
    'token', web_private.new_session(a.id), 'code', fresh);
end;
$$;

-- Sets a new password with a reset code, signs every device out, and signs this one in. Its replacement comes back.
create function public.web_account_reset(p_key text, p_code text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  w integer := web_private.wait_for('code:' || web_private.visitor(), 20, 900);
  a web_private.accounts;
  fresh text;
begin
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  if p_pass is null or p_pass !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error', 'invalid'); end if;
  select * into a from web_private.accounts where name_key = p_key;
  if found then fresh := web_private.use_code(a.id, 'reset', p_code); end if;
  if fresh is null then return jsonb_build_object('error', 'wrong'); end if;
  update web_private.accounts set pass = extensions.crypt(p_pass, extensions.gen_salt('bf', 10)) where id = a.id;
  delete from web_private.sessions where account_id = a.id;
  return jsonb_build_object('ok', true, 'id', a.id, 'name', a.name,
    'token', web_private.new_session(a.id), 'code', fresh);
end;
$$;

-- The three below need the password again, not just being signed in.
create function web_private.confirm(p_token text, p_pass text, out account uuid, out problem jsonb)
language plpgsql volatile set search_path = ''
as $$
declare
  w integer;
  h text;
begin
  account := web_private.account_of(p_token);
  if account is null then
    problem := jsonb_build_object('error', 'signed_out');
    return;
  end if;
  w := web_private.wait_for('confirm:' || account, 10, 900);
  if w > 0 then
    problem := jsonb_build_object('error', 'wait', 'wait', w);
    return;
  end if;
  select pass into h from web_private.accounts where id = account;
  if p_pass is null or not web_private.right_password(h, p_pass) then
    problem := jsonb_build_object('error', 'wrong');
  end if;
end;
$$;
revoke all on function web_private.confirm(text, text) from public, anon, authenticated;

create function public.web_account_new_codes(p_token text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c record;
begin
  select * into c from web_private.confirm(p_token, p_pass);
  if c.problem is not null then return c.problem; end if;
  return jsonb_build_object('ok', true, 'codes', web_private.make_codes(c.account));
end;
$$;

-- Every other device is signed out.
create function public.web_account_change_password(p_token text, p_pass text, p_new text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c record;
begin
  if p_new is null or p_new !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error', 'invalid'); end if;
  select * into c from web_private.confirm(p_token, p_pass);
  if c.problem is not null then return c.problem; end if;
  update web_private.accounts set pass = extensions.crypt(p_new, extensions.gen_salt('bf', 10)) where id = c.account;
  delete from web_private.sessions
  where account_id = c.account and token_hash <> sha256(convert_to(p_token, 'UTF8'));
  return jsonb_build_object('ok', true);
end;
$$;

-- Deletes the account and everything saved in it.
create function public.web_account_delete(p_token text, p_pass text) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c record;
begin
  select * into c from web_private.confirm(p_token, p_pass);
  if c.problem is not null then return c.problem; end if;
  delete from web_private.accounts where id = c.account;
  return jsonb_build_object('ok', true);
end;
$$;

create function public.web_account_sign_out(p_token text, p_everywhere boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  me uuid := web_private.account_of(p_token);
begin
  if me is not null then
    delete from web_private.sessions
    where account_id = me and (coalesce(p_everywhere, false) or token_hash = sha256(convert_to(p_token, 'UTF8')));
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

/*
 * Saves this device's changes and returns what is newer than it has seen.
 *
 * p_changes: [{"kind", "key", "value" (null: removed), "base"}], where "base" is the item's number when this device
 * last saw it (0: never). A change is saved only if that is still its number. Otherwise another device changed it
 * first: it is not saved ("saved" leaves it out), the newer one is in "items", and the device puts the two together
 * and tries again. Nothing is ever overwritten unseen, whatever a device's clock says.
 */
create function public.web_account_sync(p_token text, p_since bigint, p_changes jsonb default '[]') returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  me uuid := web_private.account_of(p_token);
  w integer;
  c jsonb;
  r bigint;
  before bigint;
  have bigint;
  v jsonb;
  n integer;
  since bigint := greatest(coalesce(p_since, 0), 0);
  saved jsonb := '[]';
  newer jsonb;
  last bigint;
begin
  if me is null then return jsonb_build_object('error', 'signed_out'); end if;
  w := web_private.wait_for('sync:' || me, 120, 60);
  if w > 0 then return jsonb_build_object('error', 'wait', 'wait', w); end if;
  p_changes := coalesce(p_changes, '[]');
  if jsonb_typeof(p_changes) <> 'array' or jsonb_array_length(p_changes) > 100
     or octet_length(p_changes::text) > 1500000 then
    return jsonb_build_object('error', 'invalid');
  end if;

  -- one device at a time per account
  select rev into r from web_private.accounts where id = me for update;
  if not found then return jsonb_build_object('error', 'signed_out'); end if;
  before := r;

  begin
    for c in select * from jsonb_array_elements(p_changes) loop
      v := nullif(c -> 'value', 'null'::jsonb);
      if jsonb_typeof(c) <> 'object'
         or coalesce(c ->> 'kind', '') not in ('progress', 'follow', 'settings')
         or jsonb_typeof(c -> 'key') is distinct from 'string' or length(c ->> 'key') not between 1 and 700
         or jsonb_typeof(c -> 'base') is distinct from 'number' or (c ->> 'base') !~ '^[0-9]{1,15}$'
         or (v is not null and (jsonb_typeof(v) <> 'object' or octet_length(v::text) > 300000)) then
        raise exception using errcode = 'P0001', message = 'invalid';
      end if;
      select rev into have from web_private.items
      where account_id = me and kind = c ->> 'kind' and key = c ->> 'key';
      if coalesce(have, 0) <> (c ->> 'base')::bigint then continue; end if;
      r := r + 1;
      insert into web_private.items (account_id, kind, key, value, size, rev)
      values (me, c ->> 'kind', c ->> 'key', v, coalesce(octet_length(v::text), 0) + length(c ->> 'key'), r)
      on conflict (account_id, kind, key)
        do update set value = excluded.value, size = excluded.size, rev = excluded.rev;
      saved := saved || jsonb_build_object('kind', c ->> 'kind', 'key', c ->> 'key', 'rev', r);
    end loop;
    if jsonb_array_length(saved) > 0 then
      update web_private.accounts set rev = r where id = me;
      select count(*) into n from web_private.items where account_id = me;
      if n > 4000 or (select sum(size) from web_private.items where account_id = me) > 4000000
         or web_private.too_full() then
        raise exception using errcode = 'P0001', message = 'full';
      end if;
    end if;
  exception when sqlstate 'P0001' then
    -- none of these changes is saved
    return jsonb_build_object('error', sqlerrm);
  end;

  -- what is newer than this device has seen (at most 100 at a time; its own changes without their contents)
  select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'key', x.key, 'rev', x.rev)
                            || case when x.rev > before then '{}' else jsonb_build_object('value', x.value) end
                            order by x.rev), '[]'), max(x.rev)
  into newer, last
  from (select i.kind, i.key, i.rev, i.value from web_private.items i
        where i.account_id = me and i.rev > since order by i.rev limit 100) x;
  return jsonb_build_object('ok', true, 'saved', saved, 'items', newer, 'rev', coalesce(last, since),
    'more', coalesce(last, since) < r);
end;
$$;

-- only these, and only for visitors of the website (the "anon" key)
do $$
declare
  f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname like 'web\_account\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to anon', f);
  end loop;
end;
$$;
