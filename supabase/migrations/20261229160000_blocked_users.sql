-- 20261229160000_blocked_users.sql
--
-- Blocked users (Apple Guideline 1.2): a user can block another user so
-- their messages are hidden from the blocker and messaging between the
-- pair is disabled.
--
-- Chat enforces this client-side in OrderChatModal (lib/chatBlocks.ts):
-- messages from a blocked user are filtered out of the list and the
-- composer is disabled while blocked. A restrictive RLS policy on
-- order_messages INSERT backs that up server-side, because the client
-- cannot see the other party's blocks — without it, a blocked pair could
-- still message each other from a crafted client (the blocked recipient
-- just would not see the messages).
--
-- One row per (blocker, blocked) pair. A user can only see, add, or
-- remove their own blocks. Rows die with the account: delete-account
-- removes rows where the deleted user is either the blocker or the
-- blocked party.

create table if not exists public.blocked_users (
  blocker_id uuid not null,
  blocked_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);

create index if not exists blocked_users_blocked_id_idx
  on public.blocked_users (blocked_id);

alter table public.blocked_users enable row level security;

-- A user can only see, add, or remove their own blocks.
create policy blocked_users_select_own
  on public.blocked_users for select
  using (blocker_id = auth.uid());

create policy blocked_users_insert_own
  on public.blocked_users for insert
  with check (blocker_id = auth.uid());

create policy blocked_users_delete_own
  on public.blocked_users for delete
  using (blocker_id = auth.uid());

grant select, insert, delete on public.blocked_users to authenticated;
grant all on public.blocked_users to service_role;

-- Server-side backstop for chat: a message cannot be sent between a
-- blocked pair, in either direction. Restrictive, so it ANDs with the
-- existing order_messages_insert_party policy instead of replacing it.
-- When the order has no walker yet (pending_match), the "other party"
-- is null and the check passes: there is nobody to be blocked by.
create policy order_messages_insert_block_check
  on public.order_messages
  as restrictive
  for insert
  with check (
    not exists (
      select 1
      from public.orders o
      where o.id = order_messages.order_id
        and (
          exists (
            select 1 from public.blocked_users b
            where b.blocker_id = case when o.requester_id = auth.uid() then o.walker_id else o.requester_id end
              and b.blocked_id = auth.uid()
          )
          or exists (
            select 1 from public.blocked_users b
            where b.blocker_id = auth.uid()
              and b.blocked_id = case when o.requester_id = auth.uid() then o.walker_id else o.requester_id end
          )
        )
    )
  );
