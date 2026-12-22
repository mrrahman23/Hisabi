-- Variants, selling prices, more barcodes, and how a sale takes stock.
--
-- Variants: a product ("Polo shirt") lists its options (Size: S, M, L; Colour: Red, Blue). Every
-- combination is an item of its own (code, barcode, price, stock, batches), linked to the product by
-- parent_id with its option values. The product row itself holds no stock: it is what people pick on
-- the sales screen before choosing a size or colour. Shared fields (category, account group, unit,
-- tracking, VAT...) are copied from the product and kept in step by the service.
alter table inventory.items
  add column parent_id       uuid,
  add column variant_options jsonb,
  add column variant_values  jsonb,
  add column sale_price      numeric(19,4) check (sale_price >= 0),
  add column vat_code        text,
  -- a stocked item with a recipe: when a sale finds too little made, the rest is made from the recipe
  add column make_if_short   boolean not null default false,
  add foreign key (tenant_id, parent_id) references inventory.items (tenant_id, id),
  add check (parent_id is null or parent_id <> id),
  add check (variant_options is null or parent_id is null),
  add check (variant_values is null or parent_id is not null),
  add check (not make_if_short or stock_mode = 'stocked');
create index items_parent_idx on inventory.items (tenant_id, parent_id) where parent_id is not null;
-- one item per combination of a product's options
create unique index items_variant_uq on inventory.items (tenant_id, parent_id, variant_values) where parent_id is not null;

alter table inventory.categories add column make_if_short boolean;

-- Barcodes besides the item's own: the maker's code, or a carton barcode that means 12 pieces.
create table inventory.item_barcodes (
  tenant_id  uuid not null,
  barcode    text not null,
  item_id    uuid not null,
  -- the quantity one scan means (blank: one of the item's sales unit)
  unit_id    uuid references inventory.units (id),
  qty        numeric(20,6) check (qty > 0),
  created_at timestamptz not null default now(),
  primary key (tenant_id, barcode),
  foreign key (tenant_id, item_id) references inventory.items (tenant_id, id) on delete cascade,
  check (barcode ~ '^\S{1,60}$')
);
create index item_barcodes_item_idx on inventory.item_barcodes (tenant_id, item_id);

-- A barcode belongs to one item, whether it is the item's own or an extra one.
create or replace function inventory.barcode_free() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'items' then
    if new.barcode is not null and exists (select 1 from inventory.item_barcodes b where b.tenant_id = new.tenant_id and b.barcode = new.barcode and b.item_id <> new.id) then
      raise exception 'barcode % is already in use', new.barcode using errcode = '23505';
    end if;
  elsif exists (select 1 from inventory.items i where i.tenant_id = new.tenant_id and i.barcode = new.barcode) then
    raise exception 'barcode % is already in use', new.barcode using errcode = '23505';
  end if;
  return new;
end $$;
create trigger items_barcode_free before insert or update of barcode on inventory.items
  for each row when (new.barcode is not null) execute function inventory.barcode_free();
create trigger item_barcodes_free before insert or update on inventory.item_barcodes
  for each row execute function inventory.barcode_free();

-- A store can sell an item differently: the factory sells cakes it has made, the café makes them as sold.
--   stock: from finished stock only   recipe: always from the recipe   stock_then_recipe: stock first, recipe for the rest
alter table inventory.store_items add column sale_mode text check (sale_mode in ('stock', 'recipe', 'stock_then_recipe'));

alter table inventory.item_barcodes enable row level security;
create policy tenant_isolation on inventory.item_barcodes using (tenant_id = inventory.current_tenant())
  with check (tenant_id = inventory.current_tenant());
grant select, insert, update, delete on inventory.item_barcodes to erp_app;
