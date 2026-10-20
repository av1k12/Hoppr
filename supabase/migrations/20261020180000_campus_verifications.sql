-- Temporary campus .edu verification codes (service-role only; no client access).
create table if not exists public.campus_verifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  email text not null,
  code text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists campus_verifications_user_email_created_idx
  on public.campus_verifications (user_id, email, created_at desc);

alter table public.campus_verifications enable row level security;

-- Deny all client roles; Edge Functions use the service role (bypasses RLS).
revoke all on table public.campus_verifications from anon, authenticated;
grant all on table public.campus_verifications to service_role;
