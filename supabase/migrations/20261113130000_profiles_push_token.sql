-- Expo push token for the signed-in user, used to alert them on another device.
alter table public.profiles
  add column if not exists push_token text;
