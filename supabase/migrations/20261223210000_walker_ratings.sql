-- 20261223210000_walker_ratings.sql
--
-- Walker ratings: after a delivery completes, the requester rates the
-- walker who delivered it (1-5 stars + optional comment). One rating per
-- order, enforced by the UNIQUE(order_id) constraint.
--
-- Aggregates live on profiles.rating_avg / profiles.rating_count and are
-- kept current by a trigger on INSERT, so the app reads them with a plain
-- profile row (profiles SELECT is self-only, so no aggregate ever leaks
-- to a stranger). rating_avg already exists from 20261223140000 (numeric,
-- default 5.0); it is added here idempotently so this file stands alone
-- on a fresh checkout. rating_count is new.
--
-- Nothing here touches complete-delivery, the insert-status guard
-- trigger, or the fee CHECK.

alter table public.profiles
  add column if not exists rating_avg numeric default 5.0;

alter table public.profiles
  add column if not exists rating_count integer not null default 0;

create table if not exists public.walker_ratings (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  requester_id uuid not null,
  walker_id uuid not null,
  stars integer not null check (stars between 1 and 5),
  comment text,
  created_at timestamptz not null default now()
);

create index if not exists walker_ratings_walker_id_idx
  on public.walker_ratings (walker_id);

alter table public.walker_ratings enable row level security;

-- Insert: only the order's own requester, only once the order is
-- delivered, and only for the walker the order was matched to. The
-- UNIQUE(order_id) constraint is what makes a second rating for the
-- same order fail; the policy is what stops a stranger rating someone
-- else's order (or naming a different walker than the one who delivered).
create policy walker_ratings_insert_own_delivered
  on public.walker_ratings for insert
  with check (
    requester_id = auth.uid()
    and exists (
      select 1 from public.orders o
      where o.id = walker_ratings.order_id
        and o.requester_id = auth.uid()
        and o.status = 'delivered'
        and o.walker_id = walker_ratings.walker_id
    )
  );

-- Read: only the two parties to the rating.
create policy walker_ratings_select_parties
  on public.walker_ratings for select
  using (requester_id = auth.uid() or walker_id = auth.uid());

grant select, insert on public.walker_ratings to authenticated;

-- Trigger-maintained aggregates on the walker's profile row. SECURITY
-- DEFINER because the inserting requester cannot UPDATE another user's
-- profile (profiles UPDATE is column-restricted to the caller's own row);
-- the function only ever touches the rated walker's row.
create or replace function public.refresh_walker_rating()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  update public.profiles
  set rating_avg = (
        select round(avg(stars)::numeric, 1)
        from public.walker_ratings
        where walker_id = new.walker_id
      ),
      rating_count = (
        select count(*)
        from public.walker_ratings
        where walker_id = new.walker_id
      )
  where id = new.walker_id;
  return new;
end;
$fn$;

drop trigger if exists walker_ratings_refresh_profile on public.walker_ratings;
create trigger walker_ratings_refresh_profile
  after insert on public.walker_ratings
  for each row execute function public.refresh_walker_rating();
