-- Rate-limit / attempt-limit state for the 4-digit email-code endpoints.
-- Service-role only (Edge Functions); no client access. One row per
-- (email, purpose). Send counts roll over a 1-hour window; failed verify
-- guesses are counted within the 10-minute lifetime of the issued code.
create table if not exists public.email_code_rate_limits (
  email text not null,
  purpose text not null check (purpose in ('campus', 'password_reset')),
  send_count integer not null default 0,
  send_window_start timestamptz,
  failed_verify_attempts integer not null default 0,
  verify_window_start timestamptz,
  updated_at timestamptz not null default now(),
  primary key (email, purpose)
);

alter table public.email_code_rate_limits enable row level security;

-- Deny all client roles; Edge Functions use the service role (bypasses RLS).
revoke all on table public.email_code_rate_limits from anon, authenticated;
grant all on table public.email_code_rate_limits to service_role;
