-- ZEEBOX Premium access foundation
-- Apply this migration in the Supabase SQL Editor after the project resumes.
-- Payment status must only be changed by a trusted server-side webhook using the service role.
-- Never expose the Supabase service-role key in browser code.

create table if not exists public.films (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  poster_url text,
  release_year integer,
  category text,
  access_tier text not null default 'free'
    check (access_tier in ('free', 'premium')),
  is_published boolean not null default false,
  streaming_allowed boolean not null default false,
  download_allowed boolean not null default false,
  territories text[] not null default array['NG']::text[],
  licence_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint films_release_year_check
    check (release_year is null or release_year between 1888 and 2200)
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_code text not null default 'premium_monthly'
    check (plan_code = 'premium_monthly'),
  amount_kobo integer not null default 150000
    check (amount_kobo = 150000),
  currency text not null default 'NGN'
    check (currency = 'NGN'),
  payment_provider text not null
    check (payment_provider in ('paystack', 'flutterwave')),
  provider_reference text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'active', 'expired', 'cancelled', 'failed')),
  period_starts_at timestamptz,
  period_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint subscriptions_period_check
    check (
      (period_starts_at is null and period_ends_at is null)
      or
      (period_starts_at is not null and period_ends_at is not null
       and period_ends_at > period_starts_at)
    )
);

create index if not exists subscriptions_user_status_period_idx
  on public.subscriptions (user_id, status, period_ends_at desc);

create index if not exists films_catalogue_idx
  on public.films (is_published, access_tier, created_at desc);

-- Media file paths are kept in a private table. The browser must never query this table.
create table if not exists public.film_assets (
  id uuid primary key default gen_random_uuid(),
  film_id uuid not null references public.films(id) on delete cascade,
  asset_type text not null check (asset_type in ('stream', 'download')),
  storage_bucket text not null default 'licensed-films',
  storage_path text not null,
  created_at timestamptz not null default now(),
  unique (film_id, asset_type)
);

alter table public.films enable row level security;
alter table public.subscriptions enable row level security;
alter table public.film_assets enable row level security;

-- A subscription is valid only while its verified payment period is active.
create or replace function public.has_active_zeebox_premium(check_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.subscriptions s
    where s.user_id = check_user_id
      and s.status = 'active'
      and s.period_starts_at <= now()
      and s.period_ends_at > now()
  );
$$;

revoke all on function public.has_active_zeebox_premium(uuid) from public;
grant execute on function public.has_active_zeebox_premium(uuid) to anon, authenticated;

-- Public users see published free films. Signed-in Premium members can also see Premium titles.
drop policy if exists "Published catalogue visible by entitlement" on public.films;
create policy "Published catalogue visible by entitlement"
on public.films
for select
to anon, authenticated
using (
  is_published = true
  and streaming_allowed = true
  and (licence_expires_at is null or licence_expires_at > now())
  and 'NG' = any(territories)
  and (
    access_tier = 'free'
    or (auth.uid() is not null and public.has_active_zeebox_premium(auth.uid()))
  )
);

-- Users may read only their own subscription status. All writes are server-only.
drop policy if exists "Users can read their own subscriptions" on public.subscriptions;
create policy "Users can read their own subscriptions"
on public.subscriptions
for select
to authenticated
using (user_id = auth.uid());

-- No browser-facing policies are created for film_assets.
-- Signed streaming/download URLs must be issued by a trusted server after checking:
-- 1) authenticated user; 2) active subscription for Premium films;
-- 3) current licence and Nigeria territory; 4) streaming_allowed/download_allowed;
-- 5) an existing matching asset. Never return permanent storage URLs.
revoke all on public.film_assets from anon, authenticated;
grant select on public.films to anon, authenticated;
grant select on public.subscriptions to authenticated;
