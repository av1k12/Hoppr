-- "Are you still there?" check-in before a matched no-show release.
--
-- Previously the sweeper auto-released a matched order after 10 minutes
-- with no pickup, with no warning to the walker. Now the sweeper first
-- sends the walker a check-in (matched_checkin_sent_at) at 10 minutes;
-- the walker has 5 minutes to tap "I'm here" in the app, which clears
-- the check-in and records matched_checkin_answered_at (the next
-- check-in then comes 10 minutes after the answer). Only if the
-- check-in goes unanswered for 5 minutes does the order auto-release
-- with a no-show strike.
--
-- matched_at is deliberately NOT reset by an answer: profile history
-- uses it as the order's match timestamp.

alter table public.orders add column if not exists matched_checkin_sent_at timestamptz;
alter table public.orders add column if not exists matched_checkin_answered_at timestamptz;
