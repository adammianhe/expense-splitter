-- LOCAL ONLY. Never run this on the hosted project.
--
-- The hosted tables were created by hand in the Supabase dashboard, so there
-- is no migration that creates them. This file rebuilds them for the local
-- stack so the real migrations in supabase/migrations/ have something to run
-- against. Indexes, storage policies and the realtime publication match the
-- export from the hosted project. Column types are rebuilt from types/index.ts
-- and the app code, so small differences from production are possible.
--
-- Loaded by scripts/local-db-setup.sh before the migrations.

create extension if not exists pgcrypto with schema extensions;

create table public.sessions (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  mode text not null default 'normal',
  tax_type text,
  tax_value numeric not null default 0,
  service_type text,
  service_value numeric not null default 0,
  qr_image_url text,
  receipt_image_url text,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.participants (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  name text not null,
  is_owner boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint participants_session_id_name_key unique (session_id, name)
);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  name text not null,
  price numeric not null default 0,
  quantity integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.item_assignments (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id),
  participant_id uuid not null references public.participants(id),
  assigned_by_participant_id uuid references public.participants(id),
  status text not null default 'confirmed'
    check (status in ('pending', 'confirmed', 'rejected')),
  quantity integer not null default 1,
  share_group_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  participant_id uuid not null references public.participants(id),
  amount_paid numeric not null default 0,
  status text not null default 'claimed'
    check (status in ('claimed', 'verified', 'unverified', 'cancelled')),
  method text check (method in ('qr', 'cash')),
  paid_item_ids uuid[] not null default '{}',
  paid_item_quantities jsonb not null default '{}',
  paid_share_group_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  image_url text not null,
  uploaded_by_participant_id uuid references public.participants(id),
  created_at timestamptz not null default now()
);

create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  image_url text not null,
  label text,
  display_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.session_charges (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.sessions(id),
  label text,
  charge_type text not null check (charge_type in ('percentage', 'fixed')),
  charge_value numeric not null default 0,
  display_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.user_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  session_id uuid not null references public.sessions(id),
  participant_id uuid references public.participants(id),
  role text not null check (role in ('owner', 'friend')),
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint user_sessions_user_id_session_id_key unique (user_id, session_id)
);

-- Indexes (from the hosted export)
create index idx_items_session_id on public.items (session_id);
create index idx_item_assignments_item_id on public.item_assignments (item_id);
create index idx_item_assignments_participant_id on public.item_assignments (participant_id);
create index idx_item_assignments_share_group_id on public.item_assignments (share_group_id) where (share_group_id is not null);
create index idx_item_assignments_status on public.item_assignments (item_id, status) where (status = any (array['pending'::text, 'confirmed'::text]));
create index idx_item_assignments_share_group on public.item_assignments (share_group_id) where (share_group_id is not null);
create unique index idx_item_assignments_unique_solo on public.item_assignments (item_id, participant_id) where (share_group_id is null);
create unique index idx_item_assignments_unique_share on public.item_assignments (item_id, participant_id, share_group_id) where (share_group_id is not null);
create index idx_participants_session_id on public.participants (session_id);
create index idx_participants_is_owner on public.participants (session_id, is_owner) where (is_owner = true);
create index idx_payments_session_participant_status on public.payments (session_id, participant_id, status);
create index idx_payments_session_status on public.payments (session_id, status);
create index idx_payments_session_id on public.payments (session_id);
create index idx_payments_participant_id on public.payments (participant_id);
create index idx_payments_status on public.payments (session_id, status);
create index idx_user_sessions_user_id on public.user_sessions (user_id);
create index idx_user_sessions_session_id on public.user_sessions (session_id);
create index idx_payment_methods_session_id on public.payment_methods (session_id);
create index idx_receipts_session_id on public.receipts (session_id);
create index idx_session_charges_session_id on public.session_charges (session_id);

-- Today's hosted state: RLS off and the API roles can do anything.
grant all on all tables in schema public to anon, authenticated;

-- Realtime publication: all 9 tables, like production.
alter publication supabase_realtime add table
  public.sessions, public.participants, public.items, public.item_assignments,
  public.payments, public.receipts, public.payment_methods,
  public.session_charges, public.user_sessions;

-- Storage bucket and its 4 open policies, like production.
insert into storage.buckets (id, name, public)
values ('session-uploads', 'session-uploads', true)
on conflict (id) do nothing;

create policy "Public read session-uploads" on storage.objects
  for select using (bucket_id = 'session-uploads'::text);
create policy "Public upload to session-uploads" on storage.objects
  for insert with check (bucket_id = 'session-uploads'::text);
create policy "Public update session-uploads" on storage.objects
  for update using (bucket_id = 'session-uploads'::text);
create policy "Public delete session-uploads" on storage.objects
  for delete using (bucket_id = 'session-uploads'::text);
