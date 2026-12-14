-- Per-user UI preferences (e.g. which guided tours the user has seen). Only the user reads and
-- writes their own, through /v1/iam/me; admin user lists never return them.
alter table iam.users
  add column preferences jsonb not null default '{}'::jsonb,
  add constraint users_preferences_object check (jsonb_typeof(preferences) = 'object'),
  add constraint users_preferences_size check (pg_column_size(preferences) < 16384);
