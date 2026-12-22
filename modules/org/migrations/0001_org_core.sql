-- Organization module: companies -> branches -> locations. Other modules refer to these by id only.
create schema org;

create function org.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

create table org.companies (
  id         uuid primary key,
  tenant_id  uuid not null,
  code       text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name       text not null,
  legal_name text,
  tax_id     text,
  address    text,
  phone      text,
  email      text,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index companies_code_uq on org.companies (tenant_id, lower(code));

create table org.branches (
  id         uuid primary key,
  tenant_id  uuid not null,
  company_id uuid not null,
  code       text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name       text not null,
  address    text,
  phone      text,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, company_id) references org.companies (tenant_id, id)
);
create unique index branches_code_uq on org.branches (tenant_id, lower(code));

create table org.locations (
  id          uuid primary key,
  tenant_id   uuid not null,
  branch_id   uuid not null,
  code        text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name        text not null,
  kind        text not null check (kind in ('warehouse', 'showroom', 'shop', 'factory', 'kitchen', 'office', 'other')),
  holds_stock boolean not null default true,
  address     text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id) references org.branches (tenant_id, id)
);
create unique index locations_code_uq on org.locations (tenant_id, lower(code));

create table org.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on org.outbox (created_at) where published_at is null;
create function org.outbox_claim(n int) returns setof org.outbox
language sql security definer set search_path = org, pg_temp as $$
  select * from org.outbox where published_at is null order by created_at limit least(n, 500) for update skip locked
$$;
create function org.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = org, pg_temp as $$
  update org.outbox set published_at = now() where id = any(ids)
$$;

do $$
declare t text;
begin
  foreach t in array array['companies', 'branches', 'locations', 'outbox'] loop
    execute format('alter table org.%I enable row level security', t);
    execute format('create policy tenant_isolation on org.%I using (tenant_id = org.current_tenant())
                    with check (tenant_id = org.current_tenant())', t);
  end loop;
end $$;

revoke all on all functions in schema org from public;
grant usage on schema org to erp_app;
grant select, insert, update on org.companies, org.branches, org.locations to erp_app;
grant select, insert on org.outbox to erp_app;
grant execute on function org.current_tenant(), org.outbox_claim(int), org.outbox_done(uuid[]) to erp_app;
