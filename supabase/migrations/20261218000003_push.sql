-- Phase 2: push notifications and "due soon" alerts.

-- One row per phone. Only the server can see these.
create table push_tokens (
  token text primary key check (length(token) between 20 and 4096),
  profile_id uuid not null references profiles (id) on delete cascade,
  updated_at timestamptz not null
);
alter table push_tokens enable row level security;
revoke all on push_tokens from anon, authenticated;
grant select, insert, update, delete on push_tokens to service_role;

-- When a notification was handed to the phone. Empty = still waiting, for example during quiet hours.
alter table notifications add column pushed_at timestamptz;
update notifications set pushed_at = now();
create index on notifications (created_at) where pushed_at is null;

-- Minutes before a daily chore is due to alert the child. 0 turns the alerts off.
alter table settings add column due_soon_minutes int not null default 30 check (due_soon_minutes between 0 and 720);
alter table chore_instances add column due_soon_at timestamptz;
