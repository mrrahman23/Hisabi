-- Purchase module: orders to suppliers, goods received against them, supplier bills and debit notes,
-- and the VAT / income tax withheld at source (with their certificates).
-- Items, stores, suppliers, accounts and approval workflows belong to other modules: their ids are checked
-- through their contracts, not foreign keys. Receipt lines keep the id of the stock document line they made.
create schema purchase;

create function purchase.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

create table purchase.orders (
  id                  uuid primary key,
  tenant_id           uuid not null,
  number              text not null,
  status              text not null default 'draft'
                      check (status in ('draft', 'pending_approval', 'open', 'partly_received', 'received', 'closed', 'cancelled')),
  supplier_id         uuid not null,
  supplier_name       text not null,
  date                date not null,
  expected_date       date,
  warehouse_id        uuid not null,
  branch_id           uuid,
  company_id          uuid,
  reference           text,
  notes               text,
  terms               text,
  net                 numeric(19,4) not null default 0,
  vat                 numeric(19,4) not null default 0,
  total               numeric(19,4) not null default 0,
  approval_request_id uuid,
  created_by          uuid not null,
  submitted_at        timestamptz,
  approved_by         uuid,
  approved_at         timestamptz,
  cancelled_by        uuid,
  cancelled_at        timestamptz,
  cancel_reason       text,
  closed_at           timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index orders_number_uq on purchase.orders (tenant_id, number);
create index orders_supplier_idx on purchase.orders (tenant_id, supplier_id, date);

create table purchase.order_lines (
  id           uuid primary key,
  tenant_id    uuid not null,
  order_id     uuid not null,
  line_no      int not null,
  item_id      uuid not null,
  item_code    text not null,
  item_name    text not null,
  unit_id      uuid not null,
  unit_code    text not null,
  -- base units in one of the line's unit
  factor       numeric(24,10) not null check (factor > 0),
  qty          numeric(20,6) not null check (qty > 0),
  rate         numeric(19,4) not null check (rate >= 0),
  discount_pct numeric(5,2) not null default 0 check (discount_pct between 0 and 100),
  vat_code     text,
  vat_rate     numeric(7,4) not null default 0,
  net          numeric(19,4) not null,
  vat          numeric(19,4) not null,
  received_qty numeric(20,6) not null default 0 check (received_qty >= 0),
  notes        text,
  foreign key (tenant_id, order_id) references purchase.orders (tenant_id, id) on delete cascade
);
create index order_lines_order_idx on purchase.order_lines (order_id);

create table purchase.receipts (
  id            uuid primary key,
  tenant_id     uuid not null,
  -- the stock document (GRN) in inventory, and its number
  document_id   uuid not null,
  number        text not null,
  status        text not null default 'posted' check (status in ('posted', 'cancelled')),
  order_id      uuid not null,
  supplier_id   uuid not null,
  supplier_name text not null,
  date          date not null,
  warehouse_id  uuid not null,
  branch_id     uuid,
  company_id    uuid,
  reference     text,
  notes         text,
  value         numeric(19,4) not null,
  created_by    uuid not null,
  created_at    timestamptz not null default now(),
  cancelled_by  uuid,
  cancelled_at  timestamptz,
  cancel_reason text,
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references purchase.orders (tenant_id, id)
);
create index receipts_supplier_idx on purchase.receipts (tenant_id, supplier_id, date);
create index receipts_order_idx on purchase.receipts (order_id);

-- id = the stock document line's id (cost adjustments name it)
create table purchase.receipt_lines (
  id            uuid primary key,
  tenant_id     uuid not null,
  receipt_id    uuid not null,
  order_line_id uuid not null,
  line_no       int not null,
  item_id       uuid not null,
  item_name     text not null,
  unit_id       uuid not null,
  unit_code     text not null,
  qty           numeric(20,6) not null check (qty > 0),
  base_qty      numeric(20,6) not null check (base_qty > 0),
  -- price per unit before VAT, and the stock value it came in at
  rate          numeric(19,4) not null,
  value         numeric(19,4) not null,
  vat_code      text,
  -- kg, when the item has a weight
  weight        numeric(20,6),
  batch_no      text,
  -- billed: on posted bills; returned: sent back before being billed (no claim on the supplier);
  -- debited: sent back after billing, on a debit note
  billed_qty    numeric(20,6) not null default 0 check (billed_qty >= 0),
  returned_qty  numeric(20,6) not null default 0 check (returned_qty >= 0),
  debited_qty   numeric(20,6) not null default 0 check (debited_qty >= 0),
  check (billed_qty + returned_qty <= qty),
  check (debited_qty <= billed_qty),
  foreign key (tenant_id, receipt_id) references purchase.receipts (tenant_id, id)
);
create index receipt_lines_receipt_idx on purchase.receipt_lines (receipt_id);

create table purchase.bills (
  id                    uuid primary key,
  tenant_id             uuid not null,
  kind                  text not null check (kind in ('bill', 'debit_note')),
  number                text,
  status                text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  supplier_id           uuid not null,
  supplier_name         text not null,
  supplier_tax_id       text,
  supplier_invoice_no   text,
  supplier_invoice_date date,
  date                  date not null,
  due_date              date,
  branch_id             uuid,
  company_id            uuid,
  against_bill_id       uuid,
  notes                 text,
  net                   numeric(19,4) not null default 0,
  vat                   numeric(19,4) not null default 0,
  gross                 numeric(19,4) not null default 0,
  vds                   numeric(19,4) not null default 0,
  tds                   numeric(19,4) not null default 0,
  -- bill: owed to the supplier after withholding; debit note: owed by the supplier
  payable               numeric(19,4) not null default 0,
  -- what inventory did for it: cost adjustment, and (debit notes) goods sent back
  cost_document_id      uuid,
  cost_number           text,
  stock_document_ids    uuid[] not null default '{}',
  stock_numbers         text[] not null default '{}',
  created_by            uuid not null,
  posted_by             uuid,
  posted_at             timestamptz,
  cancelled_by          uuid,
  cancelled_at          timestamptz,
  cancel_reason         text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (tenant_id, id),
  check ((status = 'draft') = (number is null))
);
create unique index bills_number_uq on purchase.bills (tenant_id, number) where number is not null;
create index bills_supplier_idx on purchase.bills (tenant_id, supplier_id, date);
-- the same supplier invoice is not billed twice
create unique index bills_invoice_uq on purchase.bills (tenant_id, supplier_id, lower(supplier_invoice_no))
  where supplier_invoice_no is not null and status <> 'cancelled' and kind = 'bill';

create table purchase.bill_lines (
  id              uuid primary key,
  tenant_id       uuid not null,
  bill_id         uuid not null,
  line_no         int not null,
  kind            text not null check (kind in ('goods', 'expense', 'landed', 'return', 'price')),
  receipt_line_id uuid,
  receipt_ids     uuid[] not null default '{}',
  basis           text not null default 'value' check (basis in ('value', 'qty', 'weight')),
  description     text,
  account_id      uuid,
  item_id         uuid,
  item_name       text,
  unit_code       text,
  qty             numeric(20,6),
  rate            numeric(19,4),
  net             numeric(19,4) not null,
  vat_code        text,
  vat_rate        numeric(7,4) not null default 0,
  vat             numeric(19,4) not null default 0,
  vds_code        text,
  vds             numeric(19,4) not null default 0,
  tds_code        text,
  tds             numeric(19,4) not null default 0,
  -- goods: billed less received value; returns: the stock value that left
  cost_change     numeric(19,4) not null default 0,
  stock_value     numeric(19,4),
  serials         text[] not null default '{}',
  foreign key (tenant_id, bill_id) references purchase.bills (tenant_id, id) on delete cascade
);
create index bill_lines_bill_idx on purchase.bill_lines (bill_id);
create index bill_lines_receipt_line_idx on purchase.bill_lines (receipt_line_id) where receipt_line_id is not null;

-- what each posted line changed in the cost of each receipt line (price differences, landed costs, allowances)
create table purchase.bill_allocations (
  tenant_id       uuid not null,
  bill_id         uuid not null,
  bill_line_id    uuid not null,
  receipt_line_id uuid not null,
  branch_id       uuid,
  amount          numeric(19,4) not null,
  foreign key (tenant_id, bill_id) references purchase.bills (tenant_id, id) on delete cascade
);
create index bill_allocations_bill_idx on purchase.bill_allocations (bill_id);
create index bill_allocations_receipt_line_idx on purchase.bill_allocations (receipt_line_id);

-- VAT (VDS, Mushak 6.6) and income tax (TDS) withheld on posted bills: one certificate per bill and kind
create table purchase.withholdings (
  id              uuid primary key,
  tenant_id       uuid not null,
  bill_id         uuid not null,
  kind            text not null check (kind in ('vds', 'tds')),
  certificate_no  text not null,
  code            text not null,
  rate            numeric(7,4) not null,
  base            text not null,
  section         text,
  date            date not null,
  supplier_id     uuid not null,
  supplier_name   text not null,
  supplier_tax_id text,
  -- the value the rate was applied to, and the bill's value and VAT on those lines
  base_amount     numeric(19,4) not null,
  value           numeric(19,4) not null,
  vat             numeric(19,4) not null,
  amount          numeric(19,4) not null,
  status          text not null default 'active' check (status in ('active', 'void')),
  challan_no      text,
  challan_date    date,
  created_at      timestamptz not null default now(),
  foreign key (tenant_id, bill_id) references purchase.bills (tenant_id, id)
);
create index withholdings_bill_idx on purchase.withholdings (bill_id);
create index withholdings_date_idx on purchase.withholdings (tenant_id, kind, date);

create table purchase.number_sequences (
  tenant_id  uuid not null,
  prefix     text not null,
  year       int not null,
  next_value bigint not null,
  primary key (tenant_id, prefix, year)
);

create table purchase.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on purchase.outbox (created_at) where published_at is null;

create function purchase.outbox_claim(n int) returns setof purchase.outbox
language sql security definer set search_path = purchase, pg_temp as $$
  select * from purchase.outbox where published_at is null
   order by created_at limit least(n, 500) for update skip locked
$$;
create function purchase.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = purchase, pg_temp as $$
  update purchase.outbox set published_at = now() where id = any(ids)
$$;

do $$
declare t text;
begin
  foreach t in array array['orders', 'order_lines', 'receipts', 'receipt_lines', 'bills', 'bill_lines', 'bill_allocations', 'withholdings', 'number_sequences', 'outbox'] loop
    execute format('alter table purchase.%I enable row level security', t);
    execute format('create policy tenant_isolation on purchase.%I using (tenant_id = purchase.current_tenant())
                    with check (tenant_id = purchase.current_tenant())', t);
  end loop;
end $$;

revoke all on all functions in schema purchase from public;
grant usage on schema purchase to erp_app;
grant select, insert, update, delete on purchase.orders, purchase.order_lines, purchase.bills, purchase.bill_lines, purchase.bill_allocations to erp_app;
grant select, insert, update on purchase.receipts, purchase.receipt_lines, purchase.withholdings, purchase.number_sequences to erp_app;
grant select, insert on purchase.outbox to erp_app;
grant execute on function purchase.current_tenant(), purchase.outbox_claim(int), purchase.outbox_done(uuid[]) to erp_app;
