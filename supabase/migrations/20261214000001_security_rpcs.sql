-- Security, step 1 of 2: purely additive.
--
-- Adds the owner token table, a private helper schema, every RPC the new app
-- uses, the per-session realtime broadcast trigger and the grants. Nothing
-- here takes access away, so the old app keeps working after this runs.
-- Step 2 (enable_rls_and_lock_storage) locks the tables once the new app is live.
--
-- Rules every public function follows:
--   * security definer, search_path = '', fully qualified names
--   * every id is checked against p_session_id
--   * errors are plain sentences the UI can show as is

-- ============================================================================
-- Cleanup: duplicate indexes
-- ============================================================================

drop index if exists public.idx_item_assignments_share_group;   -- same as idx_item_assignments_share_group_id
drop index if exists public.idx_payments_status;                -- same as idx_payments_session_status

-- ============================================================================
-- Owner token table
-- ============================================================================

create table if not exists public.session_secrets (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  owner_token text not null,
  created_at timestamptz not null default now()
);

alter table public.session_secrets enable row level security;
revoke all on table public.session_secrets from anon, authenticated;

-- ============================================================================
-- Private helpers (schema not exposed through the API)
-- ============================================================================

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Sessions created before this cutoff by the old app have no owner token.
-- claim_legacy_owner can mint one for them until cutoff + 14 days.
-- The cutoff is a week after this migration was written, to leave time for
-- the rollout. If migration 2 runs later than this date, move it forward.
create or replace function private.legacy_cutoff()
returns timestamptz
language sql
immutable
set search_path = ''
as $$ select timestamptz '2026-12-21 00:00:00+00' $$;

create or replace function private.assert_session(p_session_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_session_id is null
     or not exists (select 1 from public.sessions s where s.id = p_session_id) then
    raise exception 'Session not found';
  end if;
end;
$$;

create or replace function private.assert_owner(p_session_id uuid, p_owner_token text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_session_id is null or p_owner_token is null or not exists (
    select 1 from public.session_secrets ss
    where ss.session_id = p_session_id and ss.owner_token = p_owner_token
  ) then
    raise exception 'Only the session owner can do this' using errcode = '42501';
  end if;
end;
$$;

create or replace function private.assert_participant(p_session_id uuid, p_participant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_participant_id is null or not exists (
    select 1 from public.participants p
    where p.id = p_participant_id and p.session_id = p_session_id
  ) then
    raise exception 'You are not part of this session';
  end if;
end;
$$;

-- Locks the item row so claims on one item run one at a time.
create or replace function private.lock_item(p_session_id uuid, p_item_id uuid)
returns public.items
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.items;
begin
  select * into v_item
  from public.items i
  where i.id = p_item_id and i.session_id = p_session_id
  for update;
  if not found then
    raise exception 'Item not found in this session';
  end if;
  return v_item;
end;
$$;

-- Units spoken for: solo claims + one quantity per active share group.
-- Same rule as getTotalClaimed in lib/billing.ts.
create or replace function private.item_claimed(p_item_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((
      select sum(a.quantity)
      from public.item_assignments a
      where a.item_id = p_item_id
        and a.share_group_id is null
        and a.status <> 'rejected'
    ), 0)::integer
    +
    coalesce((
      select sum(g.qty)
      from (
        select max(a.quantity) as qty
        from public.item_assignments a
        where a.item_id = p_item_id and a.share_group_id is not null
        group by a.share_group_id
        having bool_or(a.status <> 'rejected')
      ) g
    ), 0)::integer
$$;

-- Solo units of an item this participant has already paid (verified + claimed).
create or replace function private.paid_solo_qty(p_participant_id uuid, p_item_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum((p.paid_item_quantities ->> p_item_id::text)::integer), 0)::integer
  from public.payments p
  where p.participant_id = p_participant_id
    and p.status in ('verified', 'claimed')
    and p.paid_item_quantities ? p_item_id::text
$$;

create or replace function private.solo_qty(p_participant_id uuid, p_item_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select a.quantity
    from public.item_assignments a
    where a.item_id = p_item_id
      and a.participant_id = p_participant_id
      and a.share_group_id is null
      and a.status <> 'rejected'
  ), 0)::integer
$$;

-- Same rule as computeLockedItemIds in lib/billing.ts.
create or replace function private.item_locked_for_new(p_session_id uuid, p_item_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.payments p
    join public.participants pt on pt.id = p.participant_id
    where p.session_id = p_session_id
      and pt.is_owner = false
      and p.status in ('verified', 'claimed')
      and p_item_id::text = any (p.paid_item_ids::text[])
  )
  and private.item_claimed(p_item_id) >= (
    select i.quantity from public.items i where i.id = p_item_id
  )
$$;

-- A verified or claimed payment already covers this item (blocks owner edits).
create or replace function private.item_paid(p_session_id uuid, p_item_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payments p
    where p.session_id = p_session_id
      and p.status in ('verified', 'claimed')
      and p_item_id::text = any (p.paid_item_ids::text[])
  )
$$;

create or replace function private.group_paid(p_session_id uuid, p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.payments p
    where p.session_id = p_session_id
      and p.status in ('verified', 'claimed')
      and p_group_id::text = any (p.paid_share_group_ids::text[])
  )
$$;

-- Trims a display name, checks length and case-insensitive duplicates.
-- Caller must hold the session lock (private.lock_session).
create or replace function private.clean_new_name(p_session_id uuid, p_name text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then
    raise exception 'Name required';
  end if;
  if char_length(v_name) > 40 then
    raise exception 'Name is too long (max 40 characters)';
  end if;
  if exists (
    select 1 from public.participants p
    where p.session_id = p_session_id
      and lower(btrim(p.name)) = lower(v_name)
  ) then
    raise exception 'Name already exists in the list' using errcode = '23505';
  end if;
  if (select count(*) from public.participants p where p.session_id = p_session_id) >= 50 then
    raise exception 'This session already has 50 people';
  end if;
  return v_name;
end;
$$;

-- Serialises adds that must see each other (names, counts) within one session.
create or replace function private.lock_session(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('splitto-session:' || p_session_id::text, 0));
end;
$$;

-- Image URLs must point at this session's files in the session-uploads bucket.
-- New uploads live under <session_id>/, older ones under receipts/<id>/ or
-- payment-methods/<id>/.
create or replace function private.assert_upload_url(p_session_id uuid, p_url text)
returns void
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_marker constant text := '/storage/v1/object/public/session-uploads/';
  v_pos integer;
  v_path text;
begin
  if p_url is null or p_url !~ '^https?://' or position('..' in p_url) > 0 then
    raise exception 'Invalid image link';
  end if;
  v_pos := position(v_marker in p_url);
  if v_pos = 0 then
    raise exception 'Invalid image link';
  end if;
  v_path := substr(p_url, v_pos + char_length(v_marker));
  if not (
    v_path like p_session_id::text || '/%'
    or v_path like 'receipts/' || p_session_id::text || '/%'
    or v_path like 'payment-methods/' || p_session_id::text || '/%'
  ) then
    raise exception 'Image does not belong to this session';
  end if;
end;
$$;

-- Checks the ids a payment row lists all belong to this session.
create or replace function private.assert_payment_ids_in_session(
  p_session_id uuid,
  p_item_ids uuid[],
  p_item_qtys jsonb,
  p_group_ids uuid[]
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_val jsonb;
begin
  if exists (
    select 1 from unnest(coalesce(p_item_ids, '{}'::uuid[])) x(id)
    where not exists (select 1 from public.items i where i.id = x.id and i.session_id = p_session_id)
  ) then
    raise exception 'Item not found in this session';
  end if;

  if p_item_qtys is not null and jsonb_typeof(p_item_qtys) <> 'object' then
    raise exception 'Invalid item quantities';
  end if;
  for v_key, v_val in select * from jsonb_each(coalesce(p_item_qtys, '{}'::jsonb)) loop
    if v_key !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      raise exception 'Item not found in this session';
    end if;
    if not exists (
      select 1 from public.items i where i.id = v_key::uuid and i.session_id = p_session_id
    ) then
      raise exception 'Item not found in this session';
    end if;
    if jsonb_typeof(v_val) <> 'number' or (v_val::text)::numeric <> floor((v_val::text)::numeric)
       or (v_val::text)::numeric < 1 then
      raise exception 'Invalid item quantity';
    end if;
  end loop;

  if exists (
    select 1 from unnest(coalesce(p_group_ids, '{}'::uuid[])) x(id)
    where not exists (
      select 1 from public.item_assignments a
      join public.items i on i.id = a.item_id
      where a.share_group_id = x.id and i.session_id = p_session_id
    )
  ) then
    raise exception 'Share not found in this session';
  end if;
end;
$$;

create or replace function private.validate_amount(p_amount numeric)
returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_amount is null or p_amount < 0 then
    raise exception 'Amount must be 0 or more';
  end if;
  if p_amount > 10000000 then
    raise exception 'Amount is too large';
  end if;
end;
$$;

-- ============================================================================
-- Realtime: one broadcast per row change, only to that session's channel
-- ============================================================================

create or replace function private.broadcast_session_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_session_id uuid;
begin
  if TG_OP = 'DELETE' then
    v_row := OLD;
  else
    v_row := NEW;
  end if;

  if TG_TABLE_NAME = 'sessions' then
    v_session_id := v_row.id;
  elsif TG_TABLE_NAME = 'item_assignments' then
    select i.session_id into v_session_id from public.items i where i.id = v_row.item_id;
  else
    v_session_id := v_row.session_id;
  end if;

  if v_session_id is not null then
    begin
      perform realtime.send(
        jsonb_build_object('table', TG_TABLE_NAME, 'op', TG_OP),
        'change',
        'session:' || v_session_id::text,
        false
      );
    exception when others then
      -- A realtime hiccup must never block a write.
      null;
    end;
  end if;

  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'sessions', 'participants', 'items', 'item_assignments', 'payments',
    'receipts', 'payment_methods', 'session_charges'
  ] loop
    execute format('drop trigger if exists broadcast_session_change on public.%I', t);
    execute format(
      'create trigger broadcast_session_change after insert or update or delete on public.%I '
      'for each row execute function private.broadcast_session_change()',
      t
    );
  end loop;
end;
$$;

-- ============================================================================
-- Reads
-- ============================================================================

create or replace function public.get_session_bundle(p_session_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'session', to_jsonb(s),
    'participants', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.created_at, p.id)
      from public.participants p where p.session_id = s.id
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.created_at, i.id)
      from public.items i where i.session_id = s.id
    ), '[]'::jsonb),
    'assignments', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.created_at, a.id)
      from public.item_assignments a
      join public.items i on i.id = a.item_id
      where i.session_id = s.id
    ), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.created_at, p.id)
      from public.payments p where p.session_id = s.id
    ), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(to_jsonb(c) order by c.display_order, c.created_at)
      from public.session_charges c where c.session_id = s.id
    ), '[]'::jsonb),
    'receipts', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at, r.id)
      from public.receipts r where r.session_id = s.id
    ), '[]'::jsonb),
    'payment_methods', coalesce((
      select jsonb_agg(to_jsonb(m) order by m.display_order, m.created_at)
      from public.payment_methods m where m.session_id = s.id
    ), '[]'::jsonb)
  )
  from public.sessions s
  where s.id = p_session_id
$$;

create or replace function public.get_session_bundles(p_session_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if coalesce(cardinality(p_session_ids), 0) > 50 then
    raise exception 'Too many sessions (max 50)';
  end if;
  select coalesce(jsonb_agg(b.bundle), '[]'::jsonb) into v_result
  from (
    select public.get_session_bundle(x.id) as bundle
    from (select distinct unnest(coalesce(p_session_ids, '{}'::uuid[])) as id) x
  ) b
  where b.bundle is not null;
  return v_result;
end;
$$;

-- The signed-in user's linked sessions, with the session name.
create or replace function public.get_my_sessions()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'session_id', us.session_id,
    'participant_id', us.participant_id,
    'role', us.role,
    'joined_at', us.joined_at,
    'session_name', s.name
  ) order by us.joined_at desc), '[]'::jsonb)
  from public.user_sessions us
  join public.sessions s on s.id = us.session_id
  where auth.uid() is not null and us.user_id = auth.uid()
$$;

-- ============================================================================
-- Owner token: verify, recover, legacy claim
-- ============================================================================

create or replace function public.verify_owner_token(p_session_id uuid, p_owner_token text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_session_id is not null and p_owner_token is not null and exists (
    select 1 from public.session_secrets ss
    where ss.session_id = p_session_id and ss.owner_token = p_owner_token
  )
$$;

create or replace function public.recover_owner_token(p_session_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select ss.owner_token
  from public.session_secrets ss
  where ss.session_id = p_session_id
    and auth.uid() is not null
    and exists (
      select 1 from public.user_sessions us
      where us.user_id = auth.uid()
        and us.session_id = p_session_id
        and us.role = 'owner'
    )
$$;

create or replace function public.claim_legacy_owner(p_session_id uuid, p_owner_participant_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if now() > private.legacy_cutoff() + interval '14 days' then
    return null;
  end if;
  if not exists (
    select 1 from public.sessions s
    where s.id = p_session_id and s.created_at < private.legacy_cutoff()
  ) then
    return null;
  end if;
  if not exists (
    select 1 from public.participants p
    where p.id = p_owner_participant_id
      and p.session_id = p_session_id
      and p.is_owner = true
  ) then
    return null;
  end if;

  insert into public.session_secrets (session_id, owner_token)
  values (p_session_id, encode(extensions.gen_random_bytes(32), 'hex'))
  on conflict (session_id) do nothing
  returning owner_token into v_token;

  return v_token;  -- null when a token already existed
end;
$$;

-- ============================================================================
-- Account links (user_sessions): RPC only, so owner links can't be forged
-- ============================================================================

create or replace function public.link_session_to_account(
  p_session_id uuid,
  p_participant_id uuid,
  p_owner_token text default null,
  p_joined_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_is_owner boolean;
  v_row public.user_sessions;
begin
  if v_uid is null then
    raise exception 'Sign in first';
  end if;
  perform private.assert_session(p_session_id);

  select p.is_owner into v_is_owner
  from public.participants p
  where p.id = p_participant_id and p.session_id = p_session_id;
  if not found then
    raise exception 'You are not part of this session';
  end if;

  if p_owner_token is not null then
    perform private.assert_owner(p_session_id, p_owner_token);
    if not v_is_owner then
      raise exception 'Owner token must be linked with the owner name';
    end if;
    v_role := 'owner';
  else
    if v_is_owner then
      raise exception 'This device does not have owner access to this session';
    end if;
    v_role := 'friend';
  end if;

  insert into public.user_sessions (user_id, session_id, participant_id, role, joined_at)
  values (v_uid, p_session_id, p_participant_id, v_role, coalesce(p_joined_at, now()))
  on conflict (user_id, session_id) do update
    set participant_id = excluded.participant_id,
        role = excluded.role
    where excluded.role = 'owner'
  returning * into v_row;

  if v_row.id is null then
    select * into v_row from public.user_sessions us
    where us.user_id = v_uid and us.session_id = p_session_id;
  end if;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.unlink_session_from_account(p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  delete from public.user_sessions us
  where us.user_id = auth.uid() and us.session_id = p_session_id;
end;
$$;

-- ============================================================================
-- Create a session (the only write without a token)
-- ============================================================================

create or replace function public.create_session(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_payload ->> 'name', ''));
  v_items jsonb := coalesce(p_payload -> 'items', '[]'::jsonb);
  v_people jsonb := coalesce(p_payload -> 'participants', '[]'::jsonb);
  v_charges jsonb := coalesce(p_payload -> 'charges', '[]'::jsonb);
  v_session_id uuid;
  v_owner_id uuid;
  v_token text;
  v_el jsonb;
  v_ord integer;
  v_pname text;
  v_seen text[] := '{}';
  v_iname text;
  v_price numeric;
  v_qty integer;
  v_ctype text;
  v_cvalue numeric;
  v_clabel text;
begin
  if jsonb_typeof(v_items) <> 'array' or jsonb_typeof(v_people) <> 'array'
     or jsonb_typeof(v_charges) <> 'array' then
    raise exception 'Invalid session data';
  end if;
  if v_name = '' then
    raise exception 'Please enter a session name';
  end if;
  if char_length(v_name) > 100 then
    raise exception 'Session name is too long (max 100 characters)';
  end if;
  if jsonb_array_length(v_items) > 100 then
    raise exception 'Too many items (max 100)';
  end if;
  if jsonb_array_length(v_people) < 1 then
    raise exception 'Please add at least one participant';
  end if;
  if jsonb_array_length(v_people) > 50 then
    raise exception 'Too many people (max 50)';
  end if;
  if jsonb_array_length(v_charges) > 20 then
    raise exception 'Too many charges (max 20)';
  end if;

  insert into public.sessions (name, mode, status, tax_type, tax_value, service_type, service_value)
  values (v_name, 'normal', 'open', null, 0, null, 0)
  returning id into v_session_id;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.session_secrets (session_id, owner_token) values (v_session_id, v_token);

  -- Participants: the first one is the owner.
  for v_el, v_ord in select e, o from jsonb_array_elements(v_people) with ordinality as t(e, o) loop
    v_pname := btrim(coalesce(v_el ->> 'name', ''));
    if v_pname = '' then
      raise exception 'Please fill in all participant names';
    end if;
    if char_length(v_pname) > 40 then
      raise exception 'Name is too long (max 40 characters)';
    end if;
    if lower(v_pname) = any (v_seen) then
      raise exception 'Name already exists in the list' using errcode = '23505';
    end if;
    v_seen := v_seen || lower(v_pname);
    -- clock_timestamp(), not now(): rows made in one transaction would
    -- otherwise share a created_at and lose the order they were typed in.
    if v_ord = 1 then
      insert into public.participants (session_id, name, is_owner, created_at, updated_at)
      values (v_session_id, v_pname, true, clock_timestamp(), clock_timestamp())
      returning id into v_owner_id;
    else
      insert into public.participants (session_id, name, is_owner, created_at, updated_at)
      values (v_session_id, v_pname, false, clock_timestamp(), clock_timestamp());
    end if;
  end loop;

  for v_el in select e from jsonb_array_elements(v_items) as t(e) loop
    v_iname := btrim(coalesce(v_el ->> 'name', ''));
    begin
      v_price := (v_el ->> 'price')::numeric;
      v_qty := (v_el ->> 'quantity')::integer;
    exception when others then
      raise exception 'Please fill in all items';
    end;
    if v_iname = '' or v_price is null or v_qty is null then
      raise exception 'Please fill in all items';
    end if;
    if char_length(v_iname) > 100 then
      raise exception 'Item name is too long (max 100 characters)';
    end if;
    if v_price < 0 then
      raise exception 'Price cannot be negative';
    end if;
    if v_price > 1000000 then
      raise exception 'Price is too large';
    end if;
    if v_qty < 1 or v_qty > 1000 then
      raise exception 'Quantity must be between 1 and 1000';
    end if;
    insert into public.items (session_id, name, price, quantity, created_at, updated_at)
    values (v_session_id, v_iname, round(v_price, 2), v_qty, clock_timestamp(), clock_timestamp());
  end loop;

  for v_el, v_ord in select e, o from jsonb_array_elements(v_charges) with ordinality as t(e, o) loop
    v_ctype := v_el ->> 'charge_type';
    v_clabel := nullif(btrim(coalesce(v_el ->> 'label', '')), '');
    begin
      v_cvalue := coalesce((v_el ->> 'charge_value')::numeric, 0);
    exception when others then
      raise exception 'Please enter a valid value for each charge';
    end;
    if v_ctype not in ('percentage', 'fixed') then
      raise exception 'Invalid charge type';
    end if;
    if v_cvalue < 0 or v_cvalue > 1000000 then
      raise exception 'Please enter a valid value for each charge';
    end if;
    if char_length(coalesce(v_clabel, '')) > 60 then
      raise exception 'Charge label is too long (max 60 characters)';
    end if;
    insert into public.session_charges (session_id, label, charge_type, charge_value, display_order)
    values (v_session_id, v_clabel, v_ctype, v_cvalue, v_ord - 1);
  end loop;

  return jsonb_build_object(
    'session_id', v_session_id,
    'owner_participant_id', v_owner_id,
    'owner_token', v_token
  );
end;
$$;

-- ============================================================================
-- Participant actions
-- ============================================================================

create or replace function public.join_session(p_session_id uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_row public.participants;
begin
  perform private.assert_session(p_session_id);
  perform private.lock_session(p_session_id);
  v_name := private.clean_new_name(p_session_id, p_name);
  insert into public.participants (session_id, name, is_owner)
  values (p_session_id, v_name, false)
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.set_solo_qty(
  p_session_id uuid,
  p_participant_id uuid,
  p_item_id uuid,
  p_qty integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.items;
  v_current integer;
  v_paid integer;
  v_others integer;
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  if p_qty is null or p_qty < 0 then
    raise exception 'Quantity cannot be negative';
  end if;

  v_item := private.lock_item(p_session_id, p_item_id);
  v_current := private.solo_qty(p_participant_id, p_item_id);
  if p_qty = v_current then
    return v_current;
  end if;

  v_paid := private.paid_solo_qty(p_participant_id, p_item_id);
  if p_qty < v_paid then
    raise exception 'You already paid for % of this item', v_paid;
  end if;

  if p_qty > v_current then
    if v_current = 0 and private.item_locked_for_new(p_session_id, p_item_id) then
      raise exception 'This item is already fully paid for';
    end if;
    v_others := private.item_claimed(p_item_id) - v_current;
    if v_others + p_qty > v_item.quantity then
      raise exception 'Only % left for this item', greatest(v_item.quantity - v_others, 0);
    end if;
  end if;

  if p_qty = 0 then
    delete from public.item_assignments a
    where a.item_id = p_item_id
      and a.participant_id = p_participant_id
      and a.share_group_id is null;
  else
    insert into public.item_assignments
      (item_id, participant_id, assigned_by_participant_id, status, quantity, share_group_id)
    values (p_item_id, p_participant_id, p_participant_id, 'confirmed', p_qty, null)
    on conflict (item_id, participant_id) where share_group_id is null
    do update set quantity = excluded.quantity, status = 'confirmed', updated_at = now();
  end if;

  return p_qty;
end;
$$;

create or replace function public.create_share(
  p_session_id uuid,
  p_participant_id uuid,
  p_item_id uuid,
  p_qty integer,
  p_tagged uuid[],
  p_take_from_solo integer default 0
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item public.items;
  v_tagged uuid[];
  v_solo integer;
  v_unpaid_solo integer;
  v_remaining integer;
  v_take integer := coalesce(p_take_from_solo, 0);
  v_group uuid := gen_random_uuid();
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  if p_qty is null or p_qty < 1 then
    raise exception 'Quantity must be at least 1';
  end if;
  if v_take < 0 then
    raise exception 'Invalid quantity';
  end if;

  select coalesce(array_agg(distinct t), '{}') into v_tagged
  from unnest(coalesce(p_tagged, '{}'::uuid[])) t
  where t is not null;
  if cardinality(v_tagged) = 0 then
    raise exception 'Tag at least one person';
  end if;
  if p_participant_id = any (v_tagged) then
    raise exception 'You cannot tag yourself';
  end if;
  if (select count(*) from public.participants p
      where p.session_id = p_session_id and p.id = any (v_tagged)) <> cardinality(v_tagged) then
    raise exception 'Everyone you tag must be in this session';
  end if;

  v_item := private.lock_item(p_session_id, p_item_id);
  v_solo := private.solo_qty(p_participant_id, p_item_id);
  v_unpaid_solo := greatest(v_solo - private.paid_solo_qty(p_participant_id, p_item_id), 0);
  v_remaining := greatest(v_item.quantity - private.item_claimed(p_item_id), 0);

  if p_qty > v_remaining + v_unpaid_solo then
    raise exception 'You can share at most % of this item', v_remaining + v_unpaid_solo;
  end if;
  if v_take > v_unpaid_solo then
    raise exception 'You can only move % of your own unpaid ticks into a share', v_unpaid_solo;
  end if;
  if p_qty - v_take > v_remaining then
    raise exception 'Only % left for this item', v_remaining;
  end if;

  insert into public.item_assignments
    (item_id, participant_id, assigned_by_participant_id, status, quantity, share_group_id)
  values (p_item_id, p_participant_id, p_participant_id, 'confirmed', p_qty, v_group);

  insert into public.item_assignments
    (item_id, participant_id, assigned_by_participant_id, status, quantity, share_group_id)
  select p_item_id, t, p_participant_id, 'pending', p_qty, v_group
  from unnest(v_tagged) t;

  if v_take > 0 then
    if v_solo - v_take <= 0 then
      delete from public.item_assignments a
      where a.item_id = p_item_id and a.participant_id = p_participant_id
        and a.share_group_id is null;
    else
      update public.item_assignments a
      set quantity = v_solo - v_take, updated_at = now()
      where a.item_id = p_item_id and a.participant_id = p_participant_id
        and a.share_group_id is null;
    end if;
  end if;

  return v_group;
end;
$$;

create or replace function public.respond_share(
  p_session_id uuid,
  p_participant_id uuid,
  p_group_id uuid,
  p_accept boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_item public.items;
  v_qty integer;
  v_active boolean;
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  if p_accept is null then
    raise exception 'Choose accept or reject';
  end if;

  select a.item_id, a.quantity into v_item_id, v_qty
  from public.item_assignments a
  join public.items i on i.id = a.item_id
  where a.share_group_id = p_group_id
    and a.participant_id = p_participant_id
    and i.session_id = p_session_id;
  if not found then
    raise exception 'You are not in this share';
  end if;

  v_item := private.lock_item(p_session_id, v_item_id);

  if private.group_paid(p_session_id, p_group_id) then
    raise exception 'This share is already paid for';
  end if;

  if p_accept then
    select bool_or(a.status <> 'rejected') into v_active
    from public.item_assignments a where a.share_group_id = p_group_id;
    if not coalesce(v_active, false)
       and private.item_claimed(v_item_id) + v_qty > v_item.quantity then
      raise exception 'Not enough of this item left to bring the share back';
    end if;
  end if;

  update public.item_assignments a
  set status = case when p_accept then 'confirmed' else 'rejected' end,
      updated_at = now()
  where a.share_group_id = p_group_id and a.participant_id = p_participant_id;
end;
$$;

create or replace function public.remove_share(
  p_session_id uuid,
  p_participant_id uuid,
  p_group_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_creator uuid;
begin
  perform private.assert_participant(p_session_id, p_participant_id);

  select a.item_id, max(a.assigned_by_participant_id::text)::uuid
  into v_item_id, v_creator
  from public.item_assignments a
  join public.items i on i.id = a.item_id
  where a.share_group_id = p_group_id and i.session_id = p_session_id
  group by a.item_id;
  if v_item_id is null then
    raise exception 'Share not found in this session';
  end if;

  perform private.lock_item(p_session_id, v_item_id);

  if v_creator is distinct from p_participant_id then
    raise exception 'Only the person who created this share can remove it';
  end if;
  if private.group_paid(p_session_id, p_group_id) then
    raise exception 'This share is already paid for';
  end if;

  delete from public.item_assignments a where a.share_group_id = p_group_id;
end;
$$;

create or replace function public.claim_payment(
  p_session_id uuid,
  p_participant_id uuid,
  p_amount numeric,
  p_method text,
  p_item_ids uuid[],
  p_item_qtys jsonb,
  p_group_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
  v_val jsonb;
  v_row public.payments;
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  perform private.validate_amount(p_amount);
  if p_method is null or p_method not in ('qr', 'cash') then
    raise exception 'Pick a payment method';
  end if;
  perform private.assert_payment_ids_in_session(p_session_id, p_item_ids, p_item_qtys, p_group_ids);

  -- One payment at a time per person, so the paid-quantity checks hold.
  perform 1 from public.participants p where p.id = p_participant_id for update;

  -- Every listed item must be the payer's own solo tick or a share they are in.
  if exists (
    select 1 from unnest(coalesce(p_item_ids, '{}'::uuid[])) x(id)
    where not exists (
      select 1 from public.item_assignments a
      where a.item_id = x.id
        and a.participant_id = p_participant_id
        and a.status <> 'rejected'
    )
  ) then
    raise exception 'You can only pay for items you claimed';
  end if;

  for v_key, v_val in select * from jsonb_each(coalesce(p_item_qtys, '{}'::jsonb)) loop
    if (v_val::text)::integer > private.solo_qty(p_participant_id, v_key::uuid)
                               - private.paid_solo_qty(p_participant_id, v_key::uuid) then
      raise exception 'You are paying for more of an item than you ticked';
    end if;
  end loop;

  -- Same as lib/billing.ts: a share only counts once every member confirmed.
  if exists (
    select 1 from unnest(coalesce(p_group_ids, '{}'::uuid[])) x(id)
    where not exists (
      select 1 from public.item_assignments a
      where a.share_group_id = x.id
        and a.participant_id = p_participant_id
    )
    or exists (
      select 1 from public.item_assignments a
      where a.share_group_id = x.id and a.status <> 'confirmed'
    )
    or exists (
      select 1 from public.payments p
      where p.participant_id = p_participant_id
        and p.status in ('verified', 'claimed')
        and x.id::text = any (p.paid_share_group_ids::text[])
    )
  ) then
    raise exception 'You can only pay for shares everyone accepted and you have not paid yet';
  end if;

  insert into public.payments
    (session_id, participant_id, amount_paid, status, method,
     paid_item_ids, paid_item_quantities, paid_share_group_ids)
  values
    (p_session_id, p_participant_id, p_amount, 'claimed', p_method,
     coalesce(p_item_ids, '{}'), coalesce(p_item_qtys, '{}'::jsonb), coalesce(p_group_ids, '{}'))
  returning * into v_row;

  return to_jsonb(v_row);
end;
$$;

create or replace function public.cancel_payment(
  p_session_id uuid,
  p_participant_id uuid,
  p_payment_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  update public.payments p
  set status = 'cancelled', updated_at = now()
  where p.id = p_payment_id
    and p.session_id = p_session_id
    and p.participant_id = p_participant_id
    and p.status = 'unverified';
  if not found then
    raise exception 'Only your own rejected payments can be cancelled';
  end if;
end;
$$;

-- ============================================================================
-- Owner actions (need p_owner_token)
-- ============================================================================

create or replace function public.verify_payment(p_session_id uuid, p_owner_token text, p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  update public.payments p
  set status = 'verified', updated_at = now()
  where p.id = p_payment_id
    and p.session_id = p_session_id
    and p.status in ('claimed', 'unverified');
  if not found then
    raise exception 'Payment not found or already handled';
  end if;
end;
$$;

create or replace function public.unverify_payment(p_session_id uuid, p_owner_token text, p_payment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  update public.payments p
  set status = 'unverified', updated_at = now()
  where p.id = p_payment_id
    and p.session_id = p_session_id
    and p.status in ('claimed', 'verified');
  if not found then
    raise exception 'Payment not found or already handled';
  end if;
end;
$$;

create or replace function private.insert_owner_payment(
  p_session_id uuid,
  p_participant_id uuid,
  p_amount numeric,
  p_item_ids uuid[],
  p_item_qtys jsonb,
  p_group_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.payments;
begin
  perform private.assert_participant(p_session_id, p_participant_id);
  perform private.validate_amount(p_amount);
  perform private.assert_payment_ids_in_session(p_session_id, p_item_ids, p_item_qtys, p_group_ids);
  insert into public.payments
    (session_id, participant_id, amount_paid, status, method,
     paid_item_ids, paid_item_quantities, paid_share_group_ids)
  values
    (p_session_id, p_participant_id, p_amount, 'verified', 'cash',
     coalesce(p_item_ids, '{}'), coalesce(p_item_qtys, '{}'::jsonb), coalesce(p_group_ids, '{}'))
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.mark_as_paid(
  p_session_id uuid,
  p_owner_token text,
  p_participant_id uuid,
  p_amount numeric,
  p_item_ids uuid[],
  p_item_qtys jsonb,
  p_group_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  return private.insert_owner_payment(p_session_id, p_participant_id, p_amount, p_item_ids, p_item_qtys, p_group_ids);
end;
$$;

create or replace function public.owner_confirm(
  p_session_id uuid,
  p_owner_token text,
  p_participant_id uuid,
  p_amount numeric,
  p_item_ids uuid[],
  p_item_qtys jsonb,
  p_group_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  if not exists (
    select 1 from public.participants p
    where p.id = p_participant_id and p.session_id = p_session_id and p.is_owner
  ) then
    raise exception 'Only the owner''s own items can be confirmed this way';
  end if;
  return private.insert_owner_payment(p_session_id, p_participant_id, p_amount, p_item_ids, p_item_qtys, p_group_ids);
end;
$$;

create or replace function private.validate_item(p_name text, p_price numeric, p_quantity integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then
    raise exception 'Item name required';
  end if;
  if char_length(v_name) > 100 then
    raise exception 'Item name is too long (max 100 characters)';
  end if;
  if p_price is null or p_price < 0 then
    raise exception 'Price cannot be negative';
  end if;
  if p_price > 1000000 then
    raise exception 'Price is too large';
  end if;
  if p_quantity is null or p_quantity < 1 then
    raise exception 'Quantity must be at least 1';
  end if;
  if p_quantity > 1000 then
    raise exception 'Quantity is too large (max 1000)';
  end if;
  return v_name;
end;
$$;

create or replace function public.add_item(
  p_session_id uuid,
  p_owner_token text,
  p_name text,
  p_price numeric,
  p_quantity integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_row public.items;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  v_name := private.validate_item(p_name, p_price, p_quantity);
  perform private.lock_session(p_session_id);
  if (select count(*) from public.items i where i.session_id = p_session_id) >= 100 then
    raise exception 'This session already has 100 items';
  end if;
  insert into public.items (session_id, name, price, quantity)
  values (p_session_id, v_name, round(p_price, 2), p_quantity)
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.update_item(
  p_session_id uuid,
  p_owner_token text,
  p_item_id uuid,
  p_name text,
  p_price numeric,
  p_quantity integer default 1
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  v_name := private.validate_item(p_name, p_price, p_quantity);
  perform private.lock_item(p_session_id, p_item_id);
  if private.item_paid(p_session_id, p_item_id) then
    raise exception 'Cannot edit, item already paid by someone';
  end if;
  update public.items i
  set name = v_name, price = round(p_price, 2), quantity = p_quantity, updated_at = now()
  where i.id = p_item_id and i.session_id = p_session_id;
end;
$$;

create or replace function public.delete_item(p_session_id uuid, p_owner_token text, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  perform private.lock_item(p_session_id, p_item_id);
  if private.item_paid(p_session_id, p_item_id) then
    raise exception 'Cannot delete, item already paid by someone';
  end if;
  -- No ON DELETE CASCADE, so clear the (unpaid) claims first.
  delete from public.item_assignments a where a.item_id = p_item_id;
  delete from public.items i where i.id = p_item_id and i.session_id = p_session_id;
end;
$$;

create or replace function public.add_participant(p_session_id uuid, p_owner_token text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_row public.participants;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  perform private.lock_session(p_session_id);
  v_name := private.clean_new_name(p_session_id, p_name);
  insert into public.participants (session_id, name, is_owner)
  values (p_session_id, v_name, false)
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.delete_participant(p_session_id uuid, p_owner_token text, p_participant_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_owner boolean;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  select p.is_owner into v_is_owner
  from public.participants p
  where p.id = p_participant_id and p.session_id = p_session_id
  for update;
  if not found then
    raise exception 'Person not found in this session';
  end if;
  if v_is_owner then
    raise exception 'The owner cannot be removed';
  end if;
  if exists (
    select 1 from public.item_assignments a
    where a.participant_id = p_participant_id and a.status <> 'rejected'
  ) then
    raise exception 'Cannot remove, this person has ticked items';
  end if;
  if exists (select 1 from public.payments p where p.participant_id = p_participant_id) then
    raise exception 'Cannot remove, this person has payments';
  end if;

  -- No ON DELETE CASCADE: clear what still points at them.
  delete from public.item_assignments a where a.participant_id = p_participant_id;
  update public.item_assignments a set assigned_by_participant_id = null
  where a.assigned_by_participant_id = p_participant_id;
  update public.receipts r set uploaded_by_participant_id = null
  where r.uploaded_by_participant_id = p_participant_id;
  delete from public.user_sessions us where us.participant_id = p_participant_id;
  delete from public.participants p where p.id = p_participant_id;
end;
$$;

create or replace function public.upsert_charge(
  p_session_id uuid,
  p_owner_token text,
  p_charge_id uuid,
  p_label text,
  p_charge_type text,
  p_charge_value numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_row public.session_charges;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  if p_charge_type is null or p_charge_type not in ('percentage', 'fixed') then
    raise exception 'Invalid charge type';
  end if;
  if p_charge_value is null or p_charge_value < 0 or p_charge_value > 1000000 then
    raise exception 'Please enter a valid value for each charge';
  end if;
  if char_length(coalesce(v_label, '')) > 60 then
    raise exception 'Charge label is too long (max 60 characters)';
  end if;

  if p_charge_id is null then
    perform private.lock_session(p_session_id);
    if (select count(*) from public.session_charges c where c.session_id = p_session_id) >= 20 then
      raise exception 'Too many charges (max 20)';
    end if;
    insert into public.session_charges (session_id, label, charge_type, charge_value, display_order)
    values (
      p_session_id, v_label, p_charge_type, p_charge_value,
      (select count(*) from public.session_charges c where c.session_id = p_session_id)
    )
    returning * into v_row;
  else
    update public.session_charges c
    set label = v_label, charge_type = p_charge_type, charge_value = p_charge_value
    where c.id = p_charge_id and c.session_id = p_session_id
    returning * into v_row;
    if not found then
      raise exception 'Charge not found in this session';
    end if;
  end if;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.delete_charge(p_session_id uuid, p_owner_token text, p_charge_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  delete from public.session_charges c where c.id = p_charge_id and c.session_id = p_session_id;
  if not found then
    raise exception 'Charge not found in this session';
  end if;
end;
$$;

create or replace function public.add_receipt(
  p_session_id uuid,
  p_owner_token text,
  p_image_url text,
  p_uploaded_by uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.receipts;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  perform private.assert_upload_url(p_session_id, p_image_url);
  if p_uploaded_by is not null then
    perform private.assert_participant(p_session_id, p_uploaded_by);
  end if;
  perform private.lock_session(p_session_id);
  if (select count(*) from public.receipts r where r.session_id = p_session_id) >= 20 then
    raise exception 'Too many receipts (max 20)';
  end if;
  insert into public.receipts (session_id, image_url, uploaded_by_participant_id)
  values (p_session_id, p_image_url, p_uploaded_by)
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.delete_receipt(p_session_id uuid, p_owner_token text, p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  delete from public.receipts r where r.id = p_receipt_id and r.session_id = p_session_id;
  if not found then
    raise exception 'Receipt not found in this session';
  end if;
end;
$$;

create or replace function public.add_payment_method(
  p_session_id uuid,
  p_owner_token text,
  p_image_url text,
  p_label text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_row public.payment_methods;
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  perform private.assert_upload_url(p_session_id, p_image_url);
  if char_length(coalesce(v_label, '')) > 60 then
    raise exception 'Label is too long (max 60 characters)';
  end if;
  perform private.lock_session(p_session_id);
  if (select count(*) from public.payment_methods m where m.session_id = p_session_id) >= 10 then
    raise exception 'Too many payment QR codes (max 10)';
  end if;
  insert into public.payment_methods (session_id, image_url, label, display_order)
  values (
    p_session_id, p_image_url, v_label,
    (select count(*) from public.payment_methods m where m.session_id = p_session_id)
  )
  returning * into v_row;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.update_payment_method_label(
  p_session_id uuid,
  p_owner_token text,
  p_payment_method_id uuid,
  p_label text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  if char_length(coalesce(v_label, '')) > 60 then
    raise exception 'Label is too long (max 60 characters)';
  end if;
  update public.payment_methods m set label = v_label
  where m.id = p_payment_method_id and m.session_id = p_session_id;
  if not found then
    raise exception 'Payment QR not found in this session';
  end if;
end;
$$;

create or replace function public.delete_payment_method(
  p_session_id uuid,
  p_owner_token text,
  p_payment_method_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  delete from public.payment_methods m
  where m.id = p_payment_method_id and m.session_id = p_session_id;
  if not found then
    raise exception 'Payment QR not found in this session';
  end if;
end;
$$;

create or replace function public.set_session_qr(p_session_id uuid, p_owner_token text, p_url text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_owner(p_session_id, p_owner_token);
  if p_url is not null then
    perform private.assert_upload_url(p_session_id, p_url);
  end if;
  update public.sessions s set qr_image_url = p_url, updated_at = now() where s.id = p_session_id;
end;
$$;

-- ============================================================================
-- Grants
-- ============================================================================

-- Helpers: nobody calls these directly. The public functions above run as
-- their owner and can still use them.
revoke all on all functions in schema private from public, anon, authenticated;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.get_session_bundle(uuid)',
    'public.get_session_bundles(uuid[])',
    'public.get_my_sessions()',
    'public.verify_owner_token(uuid, text)',
    'public.recover_owner_token(uuid)',
    'public.claim_legacy_owner(uuid, uuid)',
    'public.link_session_to_account(uuid, uuid, text, timestamptz)',
    'public.unlink_session_from_account(uuid)',
    'public.create_session(jsonb)',
    'public.join_session(uuid, text)',
    'public.set_solo_qty(uuid, uuid, uuid, integer)',
    'public.create_share(uuid, uuid, uuid, integer, uuid[], integer)',
    'public.respond_share(uuid, uuid, uuid, boolean)',
    'public.remove_share(uuid, uuid, uuid)',
    'public.claim_payment(uuid, uuid, numeric, text, uuid[], jsonb, uuid[])',
    'public.cancel_payment(uuid, uuid, uuid)',
    'public.verify_payment(uuid, text, uuid)',
    'public.unverify_payment(uuid, text, uuid)',
    'public.mark_as_paid(uuid, text, uuid, numeric, uuid[], jsonb, uuid[])',
    'public.owner_confirm(uuid, text, uuid, numeric, uuid[], jsonb, uuid[])',
    'public.add_item(uuid, text, text, numeric, integer)',
    'public.update_item(uuid, text, uuid, text, numeric, integer)',
    'public.delete_item(uuid, text, uuid)',
    'public.add_participant(uuid, text, text)',
    'public.delete_participant(uuid, text, uuid)',
    'public.upsert_charge(uuid, text, uuid, text, text, numeric)',
    'public.delete_charge(uuid, text, uuid)',
    'public.add_receipt(uuid, text, text, uuid)',
    'public.delete_receipt(uuid, text, uuid)',
    'public.add_payment_method(uuid, text, text, text)',
    'public.update_payment_method_label(uuid, text, uuid, text)',
    'public.delete_payment_method(uuid, text, uuid)',
    'public.set_session_qr(uuid, text, text)'
  ] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated, service_role', f);
  end loop;
end;
$$;
