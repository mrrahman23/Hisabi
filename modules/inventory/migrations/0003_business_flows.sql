-- Flows that fit trading, pharmacy, restaurant, bar and manufacturing businesses:
--   * item kinds: stocked, made on sale (dish, peg, cocktail, kit: its recipe goes out when it is sold), service
--   * transfers that travel: stock leaves one store, is "in transit", and is received (with any shortage) at the other
--   * stock requests: a store asks another store for stock; transfers fill them
--   * stock counts: count a store, post the difference as loss, consumption or sales
--   * per-store reorder levels and shelf / rack location
--   * inventory settings per tenant (business type, when transfers need receiving)

------------------------------------------------------------------------------------------
-- Settings
------------------------------------------------------------------------------------------
create table inventory.settings (
  tenant_id         uuid primary key,
  business_type     text not null default 'trading'
                    check (business_type in ('trading', 'pharmacy', 'restaurant', 'bar', 'manufacturing')),
  -- never: transfers arrive at once; between_branches: only transfers to another branch travel; always
  transfer_receipt  text not null default 'between_branches' check (transfer_receipt in ('never', 'between_branches', 'always')),
  updated_at        timestamptz not null default now()
);

------------------------------------------------------------------------------------------
-- Items: kind and generic name (pharmacy)
------------------------------------------------------------------------------------------
alter table inventory.items
  add column stock_mode   text not null default 'stocked' check (stock_mode in ('stocked', 'made_on_sale', 'service')),
  add column generic_name text;
create index items_generic_idx on inventory.items (tenant_id, lower(generic_name)) where generic_name is not null;

------------------------------------------------------------------------------------------
-- Transfers in transit
------------------------------------------------------------------------------------------
alter table inventory.documents drop constraint documents_status_check;
alter table inventory.documents add constraint documents_status_check check (status in ('draft', 'in_transit', 'posted', 'cancelled'));
alter table inventory.documents
  add column received_by  uuid,
  add column received_at  timestamptz,
  add column receipt_note text,
  add column transit_loss numeric(19,4) not null default 0 check (transit_loss >= 0),
  add column request_id   uuid,
  add column count_id     uuid;
alter table inventory.documents add constraint documents_transit_only_transfers check (status <> 'in_transit' or doc_type = 'transfer');
create index documents_request_idx on inventory.documents (tenant_id, request_id) where request_id is not null;

-- a lot travelling to its store: not usable until received
alter table inventory.lots
  add column in_transit      boolean not null default false,
  add column transit_line_id uuid;
create index lots_transit_idx on inventory.lots (tenant_id, document_id) where in_transit;

-- Posted documents keep their content. Allowed changes:
--   posted     -> cancelled (cancel fields only)
--   in_transit -> posted    (receipt fields and value_in only) or cancelled
create or replace function inventory.documents_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Only draft documents can be deleted'; end if;
    return old;
  end if;
  if old.status = 'cancelled' then raise exception 'This document is cancelled and cannot change'; end if;
  if old.status in ('posted', 'in_transit') and (new.number, new.date, new.doc_type, new.warehouse_id, new.to_warehouse_id, new.value_out)
        is distinct from (old.number, old.date, old.doc_type, old.warehouse_id, old.to_warehouse_id, old.value_out) then
    raise exception 'A posted document cannot be edited; cancel it and enter it again';
  end if;
  if old.status = 'posted' and (new.status <> 'cancelled' or new.value_in is distinct from old.value_in
     or new.transit_loss is distinct from old.transit_loss) then
    raise exception 'A posted document cannot be edited; cancel it and enter it again';
  end if;
  if old.status = 'in_transit' and new.status not in ('in_transit', 'posted', 'cancelled') then
    raise exception 'A transfer in transit can only be received or cancelled';
  end if;
  return new;
end $$;

------------------------------------------------------------------------------------------
-- Per-store item settings
------------------------------------------------------------------------------------------
create table inventory.store_items (
  tenant_id      uuid not null,
  warehouse_id   uuid not null,
  item_id        uuid not null,
  reorder_level  numeric(20,6) check (reorder_level >= 0),
  reorder_qty    numeric(20,6) check (reorder_qty > 0),
  max_qty        numeric(20,6) check (max_qty > 0),
  bin_location   text,
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, warehouse_id, item_id),
  foreign key (tenant_id, warehouse_id) references inventory.warehouses (tenant_id, id),
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id)
);

------------------------------------------------------------------------------------------
-- Stock requests (internal requisitions)
------------------------------------------------------------------------------------------
create table inventory.requests (
  id                uuid primary key,
  tenant_id         uuid not null,
  number            text,
  date              date not null,
  needed_by         date,
  warehouse_id      uuid not null,   -- the store asking
  from_warehouse_id uuid not null,   -- the store asked to send
  status            text not null default 'draft' check (status in ('draft', 'open', 'closed', 'rejected', 'cancelled')),
  notes             text,
  decision_note     text,
  created_by        uuid not null,
  created_at        timestamptz not null default now(),
  submitted_at      timestamptz,
  closed_by         uuid,
  closed_at         timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, warehouse_id) references inventory.warehouses (tenant_id, id),
  foreign key (tenant_id, from_warehouse_id) references inventory.warehouses (tenant_id, id),
  check (warehouse_id <> from_warehouse_id),
  check ((status = 'draft') = (number is null))
);
create index requests_list_idx on inventory.requests (tenant_id, status, date desc);

create table inventory.request_lines (
  id          uuid primary key,
  tenant_id   uuid not null,
  request_id  uuid not null,
  line_no     int not null,
  item_id     uuid not null,
  unit_id     uuid not null,
  qty         numeric(20,6) not null check (qty > 0),
  base_qty    numeric(20,6) not null check (base_qty > 0),
  notes       text,
  foreign key (tenant_id, request_id) references inventory.requests (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id),
  foreign key (tenant_id, unit_id) references inventory.units (tenant_id, id)
);
create index request_lines_req_idx on inventory.request_lines (request_id);

------------------------------------------------------------------------------------------
-- Stock counts
------------------------------------------------------------------------------------------
create table inventory.counts (
  id             uuid primary key,
  tenant_id      uuid not null,
  number         text,
  date           date not null,
  warehouse_id   uuid not null,
  status         text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  -- how a shortage is posted: loss (adjustment), consumption (kitchen, workshop) or sale (bar register)
  shortage_as    text not null default 'loss' check (shortage_as in ('loss', 'consumption', 'sale')),
  notes          text,
  value_short    numeric(19,4) not null default 0,
  value_excess   numeric(19,4) not null default 0,
  created_by     uuid not null,
  created_at     timestamptz not null default now(),
  posted_by      uuid,
  posted_at      timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, warehouse_id) references inventory.warehouses (tenant_id, id),
  check ((status = 'draft') = (number is null))
);
create index counts_list_idx on inventory.counts (tenant_id, date desc);

create table inventory.count_lines (
  id            uuid primary key,
  tenant_id     uuid not null,
  count_id      uuid not null,
  line_no       int not null,
  item_id       uuid not null,
  -- what was counted, as entered, e.g. [{"unitId": case, "qty": 3}, {"unitId": bottle, "qty": 5}]
  entries       jsonb not null default '[]',
  counted_qty   numeric(20,6) not null check (counted_qty >= 0),   -- base unit
  expected_qty  numeric(20,6),                                     -- base unit, fixed on posting
  unit_cost     numeric(24,10),
  notes         text,
  foreign key (tenant_id, count_id) references inventory.counts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id),
  unique (count_id, item_id)
);

------------------------------------------------------------------------------------------
-- RLS and grants
------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['settings', 'store_items', 'requests', 'request_lines', 'counts', 'count_lines'] loop
    execute format('alter table inventory.%I enable row level security', t);
    execute format('create policy tenant_isolation on inventory.%I using (tenant_id = inventory.current_tenant())
                    with check (tenant_id = inventory.current_tenant())', t);
  end loop;
end $$;
grant select, insert, update on inventory.settings, inventory.store_items to erp_app;
grant select, insert, update, delete on inventory.requests, inventory.request_lines, inventory.counts, inventory.count_lines to erp_app;
