-- Track daily automated & manual database backup runs to Google Drive.
-- Owner-only read access; writes are restricted to service_role (GitHub Actions).

create table public.backup_logs (
  id bigint generated always as identity primary key,
  status text not null check (status in ('success', 'failed')),
  triggered_by text not null default 'schedule' check (triggered_by in ('schedule', 'manual')),
  file_name text,
  file_size_bytes bigint check (file_size_bytes is null or file_size_bytes >= 0),
  drive_file_id text,
  drive_web_link text,
  error_message text,
  created_at timestamptz not null default now()
);

create index idx_backup_logs_created_at
  on public.backup_logs (created_at desc);

alter table public.backup_logs enable row level security;

revoke insert, update, delete, truncate on public.backup_logs from public, anon, authenticated;

create policy backup_logs_select_owner
  on public.backup_logs for select to authenticated
  using (app.current_role() = 'owner');
