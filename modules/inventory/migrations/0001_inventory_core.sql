-- Inventory module schema. Owned by this module only.
-- Invariants kept by the database, so no application bug can break them:
--   * a lot never holds less than zero or more than it received (no negative stock)
--   * a serial number is in stock at most once per item
--   * stock moves are append-only; posted documents change only by being cancelled
-- Quantities in base units: numeric(20,6). Money: numeric(19,4). Unit costs: numeric(24,10).
-- Tenant isolation: RLS on app.tenant_id, as in the other schemas.

create schema inventory;

create function inventory.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

------------------------------------------------------------------------------------------
-- Units: families convert by ratio to a reference unit (kg, l, pcs, m); pack units do not.
------------------------------------------------------------------------------------------
create table inventory.units (
  id         uuid primary key,
  tenant_id  uuid not null,
  code       text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name       text not null,
  category   text not null check (category in ('mass', 'volume', 'count', 'length', 'pack')),
  ratio      numeric(24,10) check (ratio > 0),
  decimals   int not null default 2 check (decimals between 0 and 6),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  check ((category = 'pack') = (ratio is null))
);
create unique index units_code_uq on inventory.units (tenant_id, lower(code));

create table inventory.warehouses (
  id         uuid primary key,
  tenant_id  uuid not null,
  code       text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name       text not null,
  address    text,
  is_default boolean not null default false,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index warehouses_code_uq on inventory.warehouses (tenant_id, lower(code));
create unique index warehouses_one_default_uq on inventory.warehouses (tenant_id) where is_default;

------------------------------------------------------------------------------------------
-- Items and their own unit conversions
------------------------------------------------------------------------------------------
create table inventory.items (
  id                uuid primary key,
  tenant_id         uuid not null,
  code              text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name              text not null,
  category          text,
  description       text,
  barcode           text,
  base_unit_id      uuid not null,
  tracking          text not null default 'none' check (tracking in ('none', 'batch', 'serial')),
  has_expiry        boolean not null default false,
  shelf_life_days   int check (shelf_life_days > 0),
  reorder_level     numeric(20,6) check (reorder_level >= 0),
  purchase_unit_id  uuid,
  sales_unit_id     uuid,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, base_unit_id) references inventory.units (tenant_id, id),
  foreign key (tenant_id, purchase_unit_id) references inventory.units (tenant_id, id),
  foreign key (tenant_id, sales_unit_id) references inventory.units (tenant_id, id)
);
create unique index items_code_uq on inventory.items (tenant_id, lower(code));
create unique index items_barcode_uq on inventory.items (tenant_id, barcode) where barcode is not null;

-- "1 unit = per_qty per_unit" as the user entered it, and the resulting base units per 1 unit.
create table inventory.item_units (
  tenant_id   uuid not null,
  item_id     uuid not null,
  unit_id     uuid not null,
  per_qty     numeric(24,10) not null check (per_qty > 0),
  per_unit_id uuid not null,
  factor      numeric(30,12) not null check (factor > 0),
  sort        int not null default 0,
  primary key (item_id, unit_id),
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id) on delete cascade,
  foreign key (tenant_id, unit_id) references inventory.units (tenant_id, id),
  foreign key (tenant_id, per_unit_id) references inventory.units (tenant_id, id)
);

------------------------------------------------------------------------------------------
-- Recipes (bill of materials)
------------------------------------------------------------------------------------------
create table inventory.recipes (
  id             uuid primary key,
  tenant_id      uuid not null,
  code           text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._\-]{0,29}$'),
  name           text not null,
  output_item_id uuid not null,
  output_qty     numeric(20,6) not null check (output_qty > 0),
  output_unit_id uuid not null,
  notes          text,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, output_item_id) references inventory.items (tenant_id, id),
  foreign key (tenant_id, output_unit_id) references inventory.units (tenant_id, id)
);
create unique index recipes_code_uq on inventory.recipes (tenant_id, lower(code));

create table inventory.recipe_components (
  id        uuid primary key,
  tenant_id uuid not null,
  recipe_id uuid not null,
  line_no   int not null,
  item_id   uuid not null,
  qty       numeric(20,6) not null check (qty > 0),
  unit_id   uuid not null,
  notes     text,
  foreign key (tenant_id, recipe_id) references inventory.recipes (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id),
  foreign key (tenant_id, unit_id) references inventory.units (tenant_id, id)
);
create index recipe_components_recipe_idx on inventory.recipe_components (recipe_id, line_no);

------------------------------------------------------------------------------------------
-- Documents: opening, receipt, issue, transfer, adjustment, production
------------------------------------------------------------------------------------------
create table inventory.number_sequences (
  tenant_id  uuid not null,
  prefix     text not null,
  year       int not null,
  next_value bigint not null,
  primary key (tenant_id, prefix, year)
);

create table inventory.documents (
  id              uuid primary key,
  tenant_id       uuid not null,
  number          text,
  doc_type        text not null check (doc_type in ('opening', 'receipt', 'issue', 'transfer', 'adjustment', 'production')),
  status          text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  date            date not null,
  warehouse_id    uuid not null,
  to_warehouse_id uuid,
  purpose         text check (purpose in ('sale', 'consumption', 'damage', 'return', 'other')),
  party_name      text,
  reference       text,
  notes           text,
  recipe_id       uuid,
  extra_cost      numeric(19,4) not null default 0 check (extra_cost >= 0),
  value_in        numeric(19,4) not null default 0,
  value_out       numeric(19,4) not null default 0,
  created_by      uuid not null,
  created_at      timestamptz not null default now(),
  posted_by       uuid,
  posted_at       timestamptz,
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  cancel_reason   text,
  unique (tenant_id, id),
  foreign key (tenant_id, warehouse_id) references inventory.warehouses (tenant_id, id),
  foreign key (tenant_id, to_warehouse_id) references inventory.warehouses (tenant_id, id),
  foreign key (tenant_id, recipe_id) references inventory.recipes (tenant_id, id),
  check ((doc_type = 'transfer') = (to_warehouse_id is not null)),
  check (to_warehouse_id is null or to_warehouse_id <> warehouse_id),
  check ((status = 'draft') = (number is null))
);
create unique index documents_number_uq on inventory.documents (tenant_id, number) where number is not null;
create index documents_date_idx on inventory.documents (tenant_id, date desc, created_at desc);

create table inventory.document_lines (
  id          uuid primary key,
  tenant_id   uuid not null,
  document_id uuid not null,
  line_no     int not null,
  direction   text not null check (direction in ('in', 'out')),
  item_id     uuid not null,
  unit_id     uuid not null,
  qty         numeric(20,6) not null check (qty > 0),
  base_qty    numeric(20,6) not null check (base_qty > 0),
  rate        numeric(24,10),
  amount      numeric(19,4),
  price       numeric(19,4),
  batch_no    text,
  expiry_date date,
  mfg_date    date,
  serials     text[] not null default '{}',
  lot_id      uuid,
  notes       text,
  foreign key (tenant_id, document_id) references inventory.documents (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id),
  foreign key (tenant_id, unit_id) references inventory.units (tenant_id, id)
);
create index document_lines_doc_idx on inventory.document_lines (document_id, line_no);
create index document_lines_item_idx on inventory.document_lines (tenant_id, item_id);

------------------------------------------------------------------------------------------
-- Lots: every receipt of stock is a lot with its own cost (and batch, expiry or serial).
------------------------------------------------------------------------------------------
create table inventory.lots (
  id             uuid primary key,
  tenant_id      uuid not null,
  item_id        uuid not null,
  warehouse_id   uuid not null,
  batch_no       text,
  serial_no      text,
  expiry_date    date,
  mfg_date       date,
  unit_cost      numeric(24,10) not null check (unit_cost >= 0),
  qty_in         numeric(20,6) not null check (qty_in > 0),
  qty_left       numeric(20,6) not null,
  received_date  date not null,
  document_id    uuid not null,
  origin_lot_id  uuid,
  created_at     timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id),
  foreign key (tenant_id, warehouse_id) references inventory.warehouses (tenant_id, id),
  foreign key (tenant_id, document_id) references inventory.documents (tenant_id, id),
  constraint lots_no_negative_stock check (qty_left >= 0 and qty_left <= qty_in),
  check (serial_no is null or qty_in = 1)
);
create index lots_pick_idx on inventory.lots (tenant_id, item_id, warehouse_id, expiry_date, received_date) where qty_left > 0;
create unique index lots_serial_in_stock_uq on inventory.lots (tenant_id, item_id, lower(serial_no)) where serial_no is not null and qty_left > 0;
create index lots_serial_idx on inventory.lots (tenant_id, lower(serial_no)) where serial_no is not null;
create index lots_batch_idx on inventory.lots (tenant_id, item_id, lower(batch_no)) where batch_no is not null;

-- The stock ledger. Positive = in, negative = out, in base units; value at lot cost.
create table inventory.moves (
  id           uuid primary key,
  tenant_id    uuid not null,
  document_id  uuid not null,
  line_id      uuid not null,
  item_id      uuid not null,
  warehouse_id uuid not null,
  lot_id       uuid not null,
  date         date not null,
  qty          numeric(20,6) not null check (qty <> 0),
  value        numeric(19,4) not null,
  is_reversal  boolean not null default false,
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, document_id) references inventory.documents (tenant_id, id),
  foreign key (tenant_id, lot_id) references inventory.lots (tenant_id, id)
);
create index moves_item_idx on inventory.moves (tenant_id, item_id, warehouse_id, date, created_at);
create index moves_doc_idx on inventory.moves (document_id);
create index moves_lot_idx on inventory.moves (lot_id);

-- Posted documents keep their content; only the cancel fields may change, once.
create function inventory.documents_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Only draft documents can be deleted'; end if;
    return old;
  end if;
  if old.status = 'cancelled' then raise exception 'This document is cancelled and cannot change'; end if;
  if old.status = 'posted' and (new.status <> 'cancelled'
     or (new.number, new.date, new.doc_type, new.warehouse_id, new.to_warehouse_id, new.value_in, new.value_out)
        is distinct from (old.number, old.date, old.doc_type, old.warehouse_id, old.to_warehouse_id, old.value_in, old.value_out)) then
    raise exception 'A posted document cannot be edited; cancel it and enter it again';
  end if;
  return new;
end $$;
create trigger documents_guard before update or delete on inventory.documents
for each row execute function inventory.documents_guard();

create function inventory.lines_guard() returns trigger
language plpgsql as $$
declare s text;
begin
  select status into s from inventory.documents where id = coalesce(new.document_id, old.document_id);
  -- a document is posted only after its lines are final (see DocumentsService.post)
  if s is not null and s <> 'draft' then
    raise exception 'Lines of a posted document cannot change';
  end if;
  return coalesce(new, old);
end $$;
create trigger lines_guard before insert or update or delete on inventory.document_lines
for each row execute function inventory.lines_guard();

------------------------------------------------------------------------------------------
-- Outbox
------------------------------------------------------------------------------------------
create table inventory.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on inventory.outbox (created_at) where published_at is null;

create function inventory.outbox_claim(n int) returns setof inventory.outbox
language sql security definer set search_path = inventory, pg_temp as $$
  select * from inventory.outbox where published_at is null
   order by created_at limit least(n, 500) for update skip locked
$$;
create function inventory.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = inventory, pg_temp as $$
  update inventory.outbox set published_at = now() where id = any(ids)
$$;

------------------------------------------------------------------------------------------
-- Row-Level Security and grants
------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['units', 'warehouses', 'items', 'item_units', 'recipes', 'recipe_components', 'number_sequences',
                           'documents', 'document_lines', 'lots', 'moves', 'outbox'] loop
    execute format('alter table inventory.%I enable row level security', t);
    execute format('create policy tenant_isolation on inventory.%I using (tenant_id = inventory.current_tenant())
                    with check (tenant_id = inventory.current_tenant())', t);
  end loop;
end $$;

revoke all on all functions in schema inventory from public;
grant usage on schema inventory to erp_app;
grant select, insert, update on inventory.units, inventory.warehouses, inventory.items, inventory.number_sequences,
  inventory.lots to erp_app;
grant select, insert, update, delete on inventory.item_units, inventory.recipes, inventory.recipe_components,
  inventory.documents, inventory.document_lines to erp_app;
grant select, insert on inventory.moves, inventory.outbox to erp_app;
grant execute on function inventory.current_tenant(), inventory.outbox_claim(int), inventory.outbox_done(uuid[]),
  inventory.documents_guard(), inventory.lines_guard() to erp_app;
