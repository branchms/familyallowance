-- Family Allowance: tables and access rules.
-- The apps can only READ. Every change goes through the "api" server function.
-- Amounts are integer cents. Timestamps are UTC. Calendar days are America/Chicago.

create table profiles (
  id uuid primary key references auth.users (id) on delete restrict,
  username text not null unique,
  display_name text not null,
  role text not null check (role in ('child', 'parent')),
  active boolean not null default true
);

create table settings (
  id int primary key default 1 check (id = 1),
  start_date date not null default '2027-01-01',
  monthly_amount_cents int not null default 10000 check (monthly_amount_cents >= 0),
  savings_pct int not null default 20 check (savings_pct between 0 and 100),
  cap_cents_per_period int not null default 2500 check (cap_cents_per_period >= 0),
  practice_start date default '2027-01-01',
  practice_end date default '2027-01-31',
  daily_grace_minutes int not null default 60 check (daily_grace_minutes >= 0),
  redo_hours int not null default 24 check (redo_hours > 0),
  makeup_hours int not null default 48 check (makeup_hours >= 0),
  attitude_cents int not null default 500 check (attitude_cents >= 0),
  quiet_start time not null default '22:00',
  quiet_end time not null default '06:30',
  timezone text not null default 'America/Chicago'
);

create table chores (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  type text not null check (type in ('daily', 'weekly')),
  schedule_kind text not null check (schedule_kind in ('weekdays', 'once_a_week', 'on_demand')),
  days_of_week int[] not null default '{}', -- 0 = Sunday … 6 = Saturday
  due_time time not null,
  due_time_off_day time, -- weekends and no-school days
  base_deduction_cents int not null check (base_deduction_cents >= 0),
  active boolean not null default true,
  removed_at timestamptz,
  sort int not null default 100,
  created_by uuid references profiles (id),
  created_at timestamptz not null default now(),
  -- Weekly chores have exactly one deadline day.
  check (schedule_kind = 'on_demand' or cardinality(days_of_week) > 0),
  check (type = 'daily' or (schedule_kind <> 'on_demand' and cardinality(days_of_week) = 1))
);

create table calendar_days (
  id uuid primary key default gen_random_uuid(),
  start_date date not null,
  end_date date not null,
  kind text not null check (kind in ('no_school', 'away')),
  note text not null default '',
  created_by uuid references profiles (id),
  created_at timestamptz not null default now(),
  check (end_date >= start_date)
);

-- Amounts are copied from settings when the period is created, so later changes don't rewrite it.
create table pay_periods (
  id uuid primary key default gen_random_uuid(),
  start_date date not null unique,
  end_date date not null,
  payday date not null,
  gross_cents int not null,
  savings_cents int not null,
  cap_cents int not null,
  status text not null default 'open' check (status in ('open', 'paid')),
  -- Filled in and locked when marked as paid:
  paid_at timestamptz,
  paid_by uuid references profiles (id),
  payout_method text check (payout_method in ('cash', 'transfer', 'other')),
  payout_note text,
  payout_cents int,
  deducted_cents int,
  credits_cents int
);

create table chore_instances (
  id uuid primary key default gen_random_uuid(),
  chore_id uuid not null references chores (id),
  pay_period_id uuid not null references pay_periods (id),
  occurrence text not null, -- the day, or the Monday of the week; stops duplicates
  -- Copied from the chore and settings when created:
  name text not null,
  description text not null,
  type text not null check (type in ('daily', 'weekly')),
  base_deduction_cents int not null,
  grace_minutes int not null,
  redo_hours int not null,
  makeup_hours int not null,
  due_at timestamptz not null,
  status text not null default 'scheduled' check (status in (
    'scheduled', 'submitted', 'verified', 'redo_requested', 'missed',
    'makeup_submitted', 'made_up', 'parent_did_it', 'excused')),
  submitted_at timestamptz,
  photo_path text,
  child_note text,
  reminded_at timestamptz,
  reminded_by uuid references profiles (id),
  verified_at timestamptz,
  verified_by uuid references profiles (id),
  parent_note text,
  redo_deadline timestamptz,
  makeup_deadline timestamptz,
  stale_notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (chore_id, occurrence)
);
create index on chore_instances (due_at);
create index on chore_instances (status);

create table deductions (
  id uuid primary key default gen_random_uuid(),
  pay_period_id uuid not null references pay_periods (id),
  chore_instance_id uuid references chore_instances (id),
  reason text not null check (reason in ('missed', 'not_fixed', 'parent_did_it', 'attitude', 'other')),
  amount_cents int not null check (amount_cents > 0),
  applied_cents int not null check (applied_cents >= 0 and applied_cents <= amount_cents),
  is_practice boolean not null,
  status text not null default 'applied' check (status in ('applied', 'waived', 'replaced')),
  note text not null default '',
  created_by uuid references profiles (id), -- null = automatic
  created_at timestamptz not null,
  made_up_at timestamptz,
  waived_by uuid references profiles (id),
  waived_at timestamptz,
  waive_note text,
  disputed_at timestamptz,
  dispute_note text,
  dispute_resolved_at timestamptz,
  dispute_resolved_by uuid references profiles (id),
  dispute_reply text
);
create index on deductions (pay_period_id);
-- A chore can only have one live deduction.
create unique index one_live_deduction on deductions (chore_instance_id)
  where chore_instance_id is not null and status = 'applied';

-- Credits for deductions that were reduced after their period was already paid.
create table period_adjustments (
  id uuid primary key default gen_random_uuid(),
  pay_period_id uuid not null references pay_periods (id),
  deduction_id uuid not null references deductions (id),
  amount_cents int not null check (amount_cents > 0),
  reason text not null,
  created_at timestamptz not null
);

create table privilege_flags (
  id uuid primary key default gen_random_uuid(),
  pay_period_id uuid not null references pay_periods (id),
  deduction_id uuid not null references deductions (id),
  over_cap_cents int not null check (over_cap_cents > 0),
  created_at timestamptz not null,
  note text,
  resolved_at timestamptz,
  resolved_by uuid references profiles (id)
);

create table savings_transactions (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('auto_deposit', 'manual_deposit', 'withdrawal')),
  amount_cents int not null check (amount_cents > 0),
  status text not null check (status in ('pending', 'approved', 'denied')),
  pay_period_id uuid unique references pay_periods (id),
  note text not null default '',
  decision_note text,
  requested_by uuid references profiles (id),
  decided_by uuid references profiles (id),
  decided_at timestamptz,
  created_at timestamptz not null
);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references profiles (id),
  kind text not null,
  title text not null,
  body text not null default '',
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz not null
);
create index on notifications (recipient_id, created_at desc);

create table activity_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references profiles (id), -- null = automatic
  action text not null,
  entity text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null
);
create index on activity_log (created_at desc);

-- ---------- Access rules ----------

-- The signed-in person's role, or null if they aren't an active family member.
create function my_role() returns text
language sql stable security definer set search_path = ''
as $$ select role from public.profiles where id = (select auth.uid()) and active $$;
revoke all on function my_role() from public;
grant execute on function my_role() to authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'settings', 'chores', 'calendar_days', 'pay_periods', 'chore_instances', 'deductions',
    'period_adjustments', 'privilege_flags', 'savings_transactions', 'notifications', 'activity_log']
  loop
    execute format('alter table %I enable row level security', t);
    -- Clear any automatic grants first, so nobody can write directly.
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('grant select, insert, update, delete on %I to service_role', t);
    if t = 'notifications' then
      execute 'create policy "own notifications" on notifications for select to authenticated
               using (recipient_id = (select auth.uid()) and (select my_role()) is not null)';
    elsif t = 'activity_log' then
      execute 'create policy "parents read" on activity_log for select to authenticated
               using ((select my_role()) = ''parent'')';
    else
      execute format('create policy "family reads" on %I for select to authenticated
                      using ((select my_role()) is not null)', t);
    end if;
  end loop;
end $$;

-- ---------- Starting data ----------

insert into settings default values;

insert into calendar_days (start_date, end_date, kind, note) values
  ('2027-01-01', '2027-01-01', 'no_school', 'New Year''s Day');

insert into chores (sort, name, description, type, schedule_kind, days_of_week, due_time, due_time_off_day, base_deduction_cents) values
  (10, 'Make bed and keep bedroom floor clear', 'Bed made, nothing on the floor that doesn''t belong there.', 'daily', 'weekdays', '{0,1,2,3,4,5,6}', '07:30', '10:00', 200),
  (20, 'Pet care', 'Food, fresh water, and litter or yard cleaned up.', 'daily', 'weekdays', '{0,1,2,3,4,5,6}', '20:00', null, 200),
  (30, 'Trash and recycling to the road', 'All house trash and recycling bagged, in the cans, and the cans at the road.', 'daily', 'weekdays', '{2}', '21:00', null, 200),
  (40, 'Bring the trash can back to the house', 'Cans back in their spot by the house.', 'daily', 'weekdays', '{3}', '21:00', null, 200),
  (50, 'Dishes: unload and put away', 'Everything dry and put away where it belongs, dishwasher empty.', 'daily', 'on_demand', '{}', '20:00', null, 200),
  (60, 'Clean own bathroom', 'Sink, toilet, tub and floor all cleaned.', 'weekly', 'weekdays', '{6}', '18:00', null, 500),
  (70, 'Sweep common porch areas', 'Porch swept and the dirt picked up, not pushed aside.', 'weekly', 'weekdays', '{6}', '18:00', null, 500),
  (80, 'Own laundry', 'Washed, dried, folded and put away.', 'weekly', 'weekdays', '{0}', '21:00', null, 500),
  (90, 'Help with a family meal', 'Cook, prep or clean up. Pick any day this week.', 'weekly', 'once_a_week', '{0}', '21:00', null, 500);
