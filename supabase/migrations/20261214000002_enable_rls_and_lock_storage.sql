-- Security, step 2 of 2: lock everything down.
--
-- Run this ONLY after the new app (PR 2) is live in production and every
-- active session has been opened once by its owner. The old app stops
-- working after this. Roll back with 20261214000002_enable_rls_and_lock_storage.down.sql.

-- ============================================================================
-- Session tables: RLS on, no policies, no direct table access for API roles.
-- All reads and writes go through the security definer RPCs from step 1.
-- ============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'sessions', 'participants', 'items', 'item_assignments', 'payments',
    'receipts', 'payment_methods', 'session_charges'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end;
$$;

-- session_secrets already has RLS on and no grants (step 1). Repeat to be safe.
alter table public.session_secrets enable row level security;
revoke all on table public.session_secrets from anon, authenticated;

-- ============================================================================
-- user_sessions: read your own rows only. Writes go through
-- link_session_to_account / unlink_session_from_account.
-- ============================================================================

alter table public.user_sessions enable row level security;
revoke all on table public.user_sessions from anon, authenticated;
grant select on table public.user_sessions to authenticated;

drop policy if exists "Users read own session links" on public.user_sessions;
create policy "Users read own session links" on public.user_sessions
  for select to authenticated
  using (user_id = (select auth.uid()));

-- ============================================================================
-- Storage: keep public read, drop anonymous upload / update / delete.
-- Uploads now go through /api/upload with signed upload URLs.
-- ============================================================================

drop policy if exists "Public upload to session-uploads" on storage.objects;
drop policy if exists "Public update session-uploads" on storage.objects;
drop policy if exists "Public delete session-uploads" on storage.objects;
-- "Public read session-uploads" stays.

-- ============================================================================
-- Realtime: stop publishing row changes of session tables. Phones now get a
-- small "something changed" broadcast on session:<id> from the step 1 trigger.
-- user_sessions stays (RLS limits it to your own rows).
-- ============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'sessions', 'participants', 'items', 'item_assignments', 'payments',
    'receipts', 'payment_methods', 'session_charges'
  ] loop
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime drop table public.%I', t);
    end if;
  end loop;
end;
$$;
