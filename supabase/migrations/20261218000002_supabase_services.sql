-- Parts that only exist on Supabase: photo storage, live updates and the background job.

-- ---------- Photos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chore-photos', 'chore-photos', false, 5242880, '{image/jpeg}')
on conflict (id) do nothing;

create policy "family views photos" on storage.objects for select to authenticated
  using (bucket_id = 'chore-photos' and (select public.my_role()) is not null);

-- People can add photos to their own folder only. Nobody can replace or delete them from the app.
create policy "add own photos" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'chore-photos'
    and (select public.my_role()) is not null
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---------- Live updates ----------
alter publication supabase_realtime add table
  chore_instances, deductions, pay_periods, privilege_flags, savings_transactions,
  notifications, chores, settings, calendar_days;

-- ---------- Background job ----------
create extension if not exists pg_cron;
create extension if not exists pg_net;

-- scripts/setup.ts calls this once. The secret is kept in Supabase Vault.
create function configure_tick(function_url text, secret text) returns void
language plpgsql security definer set search_path = ''
as $$
declare existing uuid;
begin
  select id into existing from vault.secrets where name = 'tick_url';
  if existing is null then perform vault.create_secret(function_url, 'tick_url');
  else perform vault.update_secret(existing, function_url); end if;

  select id into existing from vault.secrets where name = 'tick_secret';
  if existing is null then perform vault.create_secret(secret, 'tick_secret');
  else perform vault.update_secret(existing, secret); end if;
end $$;
revoke all on function configure_tick(text, text) from public, anon, authenticated;
grant execute on function configure_tick(text, text) to service_role;

-- Every 15 minutes: create chores and run the deadlines, even with every phone off.
select cron.schedule('family-allowance-tick', '*/15 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'tick_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-tick-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'tick_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 20000
  )
  where exists (select 1 from vault.decrypted_secrets where name = 'tick_url');
$job$);
