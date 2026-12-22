-- Sales module: point of sale. Registers (tills) at a store, shifts with their cash, sales and returns.
-- Tills work offline: shift, sale and cash-move ids come from the device, so sending them again is harmless.
-- Items, stores, customers and accounts belong to other modules: their ids are checked through
-- their contracts, not foreign keys.
create schema sales;

create function sales.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

create table sales.registers (
  id                 uuid primary key,
  tenant_id          uuid not null,
  code               text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9-]{0,11}$'),
  name               text not null,
  warehouse_id       uuid not null,
  branch_id          uuid,
  company_id         uuid,
  prices_include_vat boolean not null default true,
  cash_account_id    uuid,
  payment_methods    jsonb not null,
  cash_reasons       jsonb not null default '[]',
  round_to           numeric(19,4) not null default 0 check (round_to >= 0),
  service_charge_pct numeric(5,2) not null default 0 check (service_charge_pct between 0 and 100),
  max_discount_pct   numeric(5,2) not null default 100 check (max_discount_pct between 0 and 100),
  receipt_header     text,
  receipt_footer     text,
  is_active          boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index registers_code_uq on sales.registers (tenant_id, lower(code));

create table sales.shifts (
  id            uuid primary key,
  tenant_id     uuid not null,
  register_id   uuid not null,
  number        text not null,
  status        text not null default 'open' check (status in ('open', 'closed')),
  opened_by     uuid not null,
  opened_at     timestamptz not null,
  open_date     date not null,
  opening_float numeric(19,4) not null default 0,
  closed_by     uuid,
  closed_at     timestamptz,
  close_date    date,
  expected_cash numeric(19,4),
  counted_cash  numeric(19,4),
  notes         text,
  -- the Z-report as it was at closing
  totals        jsonb,
  device_id     text,
  created_at    timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, register_id) references sales.registers (tenant_id, id),
  check ((status = 'closed') = (closed_at is not null))
);
create unique index shifts_number_uq on sales.shifts (tenant_id, number);
-- one till, one open shift
create unique index shifts_one_open_uq on sales.shifts (tenant_id, register_id) where status = 'open';
create index shifts_register_idx on sales.shifts (tenant_id, register_id, opened_at desc);

create table sales.cash_moves (
  id          uuid primary key,
  tenant_id   uuid not null,
  shift_id    uuid not null,
  direction   text not null check (direction in ('in', 'out')),
  amount      numeric(19,4) not null check (amount > 0),
  reason      text not null,
  account_id  uuid not null,
  note        text,
  at          timestamptz not null,
  user_id     uuid not null,
  foreign key (tenant_id, shift_id) references sales.shifts (tenant_id, id)
);
create index cash_moves_shift_idx on sales.cash_moves (tenant_id, shift_id);

create table sales.sales (
  id             uuid primary key,
  tenant_id      uuid not null,
  register_id    uuid not null,
  shift_id       uuid not null,
  number         text not null,
  kind           text not null check (kind in ('sale', 'return')),
  return_of_id   uuid,
  sold_at        timestamptz not null,
  business_date  date not null,
  party_id       uuid,
  customer_name  text,
  customer_phone text,
  prices_include_vat boolean not null,
  gross          numeric(19,4) not null,
  discount       numeric(19,4) not null,
  service_charge numeric(19,4) not null,
  net            numeric(19,4) not null,
  vat            numeric(19,4) not null,
  total          numeric(19,4) not null,
  rounding       numeric(19,4) not null,
  due            numeric(19,4) not null,
  paid           numeric(19,4) not null,
  change         numeric(19,4) not null,
  notes          text,
  cashier_id     uuid not null,
  device_id      text,
  -- stock: pending until inventory took it; failed keeps the reason (short stock after an offline sale)
  stock_status   text not null default 'pending' check (stock_status in ('pending', 'posted', 'failed', 'none')),
  stock_doc_id   uuid,
  stock_doc_number text,
  stock_error    text,
  created_at     timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, register_id) references sales.registers (tenant_id, id),
  foreign key (tenant_id, shift_id) references sales.shifts (tenant_id, id),
  foreign key (tenant_id, return_of_id) references sales.sales (tenant_id, id),
  check ((kind = 'return') = (return_of_id is not null))
);
create unique index sales_number_uq on sales.sales (tenant_id, register_id, number);
create index sales_shift_idx on sales.sales (tenant_id, shift_id);
create index sales_date_idx on sales.sales (tenant_id, business_date desc);
create index sales_return_of_idx on sales.sales (tenant_id, return_of_id) where return_of_id is not null;
create index sales_stock_idx on sales.sales (tenant_id, stock_status) where stock_status in ('pending', 'failed');

create table sales.sale_lines (
  id               uuid primary key,
  tenant_id        uuid not null,
  sale_id          uuid not null,
  line_no          int not null,
  item_id          uuid not null,
  item_code        text not null,
  item_name        text not null,
  account_group_id uuid,
  unit_id          uuid not null,
  unit_code        text not null,
  qty              numeric(20,6) not null check (qty > 0),
  price            numeric(19,4) not null,
  discount         numeric(19,4) not null default 0,
  bill_discount    numeric(19,4) not null default 0,
  vat_code         text,
  vat_rate         numeric(7,4) not null default 0,
  net              numeric(19,4) not null,
  vat              numeric(19,4) not null,
  total            numeric(19,4) not null,
  serials          text[] not null default '{}',
  note             text,
  -- a return line: the line of the original sale it brings back
  return_of_line_id uuid,
  foreign key (tenant_id, sale_id) references sales.sales (tenant_id, id) on delete cascade
);
create index sale_lines_sale_idx on sales.sale_lines (tenant_id, sale_id);
create index sale_lines_item_idx on sales.sale_lines (tenant_id, item_id);

create table sales.sale_payments (
  id         uuid primary key,
  tenant_id  uuid not null,
  sale_id    uuid not null,
  method     text not null,
  label      text not null,
  kind       text not null check (kind in ('cash', 'card', 'wallet', 'bank', 'account')),
  account_id uuid,
  amount     numeric(19,4) not null check (amount > 0),
  reference  text,
  foreign key (tenant_id, sale_id) references sales.sales (tenant_id, id) on delete cascade
);
create index sale_payments_sale_idx on sales.sale_payments (tenant_id, sale_id);

-- What a till sent that could not be kept, for a manager to look at.
create table sales.rejected_ops (
  id         uuid primary key,
  tenant_id  uuid not null,
  op_id      uuid not null,
  type       text not null,
  payload    jsonb not null,
  error      text not null,
  device_id  text,
  user_id    uuid not null,
  status     text not null default 'open' check (status in ('open', 'dismissed', 'done')),
  created_at timestamptz not null default now(),
  unique (tenant_id, op_id)
);

create table sales.number_sequences (
  tenant_id  uuid not null,
  prefix     text not null,
  next_value bigint not null,
  primary key (tenant_id, prefix)
);

create table sales.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on sales.outbox (created_at) where published_at is null;

create function sales.outbox_claim(n int) returns setof sales.outbox
language sql security definer set search_path = sales, pg_temp as $$
  select * from sales.outbox where published_at is null
   order by created_at limit least(n, 500) for update skip locked
$$;
create function sales.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = sales, pg_temp as $$
  update sales.outbox set published_at = now() where id = any(ids)
$$;

do $$
declare t text;
begin
  foreach t in array array['registers', 'shifts', 'cash_moves', 'sales', 'sale_lines', 'sale_payments', 'rejected_ops', 'number_sequences', 'outbox'] loop
    execute format('alter table sales.%I enable row level security', t);
    execute format('create policy tenant_isolation on sales.%I using (tenant_id = sales.current_tenant())
                    with check (tenant_id = sales.current_tenant())', t);
  end loop;
end $$;

revoke all on all functions in schema sales from public;
grant usage on schema sales to erp_app;
grant select, insert, update on sales.registers, sales.shifts, sales.sales, sales.rejected_ops, sales.number_sequences to erp_app;
grant select, insert on sales.cash_moves, sales.sale_lines, sales.sale_payments, sales.outbox to erp_app;
grant execute on function sales.current_tenant(), sales.outbox_claim(int), sales.outbox_done(uuid[]) to erp_app;
