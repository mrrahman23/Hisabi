-- A sales goal per month (the whole business): what the dashboard gauge and the sales page measure against.
create table sales.goals (
  tenant_id   uuid not null,
  month       date not null check (extract(day from month) = 1),
  amount      numeric(19, 4) not null check (amount > 0),
  updated_by  uuid not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, month)
);
alter table sales.goals enable row level security;
create policy tenant_isolation on sales.goals using (tenant_id = sales.current_tenant()) with check (tenant_id = sales.current_tenant());
grant select, insert, update, delete on sales.goals to erp_app;
