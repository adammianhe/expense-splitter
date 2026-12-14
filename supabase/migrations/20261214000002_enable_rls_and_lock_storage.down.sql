-- Rollback for 20261214000002_enable_rls_and_lock_storage.sql.
--
-- Puts tables, storage and realtime back the way they were before step 2,
-- so the old app works again. Step 1 (RPCs, owner tokens, trigger) stays:
-- it is additive and harmless. The new app also keeps working after this.
--
-- Not a migration: run it by hand in the SQL editor only if step 2 broke
-- something. (The Supabase CLI ignores *.down.sql files in this folder only
-- because migrations are disabled in supabase/config.jsonc. Never run
-- `supabase db push` against production.)

-- Session tables: RLS off, full access for API roles again.
do $$
declare
  t text;
begin
  foreach t in array array[
    'sessions', 'participants', 'items', 'item_assignments', 'payments',
    'receipts', 'payment_methods', 'session_charges'
  ] loop
    execute format('alter table public.%I disable row level security', t);
    execute format('grant all on table public.%I to anon, authenticated', t);
  end loop;
end;
$$;

-- user_sessions: back to open.
drop policy if exists "Users read own session links" on public.user_sessions;
alter table public.user_sessions disable row level security;
grant all on table public.user_sessions to anon, authenticated;

-- Storage: recreate the three open policies.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Public upload to session-uploads'
  ) then
    create policy "Public upload to session-uploads" on storage.objects
      for insert with check (bucket_id = 'session-uploads'::text);
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Public update session-uploads'
  ) then
    create policy "Public update session-uploads" on storage.objects
      for update using (bucket_id = 'session-uploads'::text);
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and policyname = 'Public delete session-uploads'
  ) then
    create policy "Public delete session-uploads" on storage.objects
      for delete using (bucket_id = 'session-uploads'::text);
  end if;
end;
$$;

-- Realtime: publish the session tables again.
do $$
declare
  t text;
begin
  foreach t in array array[
    'sessions', 'participants', 'items', 'item_assignments', 'payments',
    'receipts', 'payment_methods', 'session_charges'
  ] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;
