-- Parties module: customers and suppliers, and the groups that decide their control accounts in the books.
create schema parties;

create function parties.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

create table parties.groups (
  id          uuid primary key,
  tenant_id   uuid not null,
  code        text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name        text not null,
  kind        text not null check (kind in ('customer', 'supplier')),
  description text,
  sort        int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index groups_code_uq on parties.groups (tenant_id, lower(code));

create table parties.parties (
  id                uuid primary key,
  tenant_id         uuid not null,
  code              text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name              text not null,
  name_local        text,
  is_customer       boolean not null default false,
  is_supplier       boolean not null default false,
  customer_group_id uuid,
  supplier_group_id uuid,
  contact_name      text,
  phone             text,
  email             text,
  address           text,
  city              text,
  tax_id            text,
  credit_days       int not null default 0 check (credit_days between 0 and 365),
  credit_limit      numeric(19, 4) check (credit_limit >= 0),
  vat_code          text,
  notes             text,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (tenant_id, id),
  check (is_customer or is_supplier),
  -- a role has a group; no role, no group
  check (is_customer = (customer_group_id is not null)),
  check (is_supplier = (supplier_group_id is not null)),
  foreign key (tenant_id, customer_group_id) references parties.groups (tenant_id, id),
  foreign key (tenant_id, supplier_group_id) references parties.groups (tenant_id, id)
);
create unique index parties_code_uq on parties.parties (tenant_id, lower(code));
create index parties_name_idx on parties.parties (tenant_id, lower(name));

do $$
declare t text;
begin
  foreach t in array array['groups', 'parties'] loop
    execute format('alter table parties.%I enable row level security', t);
    execute format('create policy tenant_isolation on parties.%I using (tenant_id = parties.current_tenant())
                    with check (tenant_id = parties.current_tenant())', t);
  end loop;
end $$;

revoke all on all functions in schema parties from public;
grant usage on schema parties to erp_app;
grant select, insert, update on parties.groups, parties.parties to erp_app;
grant execute on function parties.current_tenant() to erp_app;
