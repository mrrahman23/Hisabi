-- Item categories and account groups are two separate things:
--   * a category is how people find and sell items: a tree (Medicine > Tablets > Antibiotics) with a
--     colour and icon for the sales screen, and defaults that new items in it start with
--   * an account group says where an item's money goes in the books (stock, cost of sales, sales...);
--     the accounts themselves are chosen per company book in Accounting
-- An item has one of each. Moving an item to another category does not change its accounts.

------------------------------------------------------------------------------------------
-- Account groups (flat)
------------------------------------------------------------------------------------------
create table inventory.account_groups (
  id          uuid primary key,
  tenant_id   uuid not null,
  code        text not null,
  name        text not null,
  -- goods are kept in stock or made when sold (stock and cost of sales); services only have sales and expense
  nature      text not null default 'goods' check (nature in ('goods', 'service')),
  description text,
  sort        integer not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (tenant_id, code)
);

------------------------------------------------------------------------------------------
-- Categories (a tree)
------------------------------------------------------------------------------------------
create table inventory.categories (
  id               uuid primary key,
  tenant_id        uuid not null,
  parent_id        uuid references inventory.categories (id),
  name             text not null,
  color            text check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon             text,
  sort             integer not null default 0,
  -- defaults for new items in this category (blank: take the parent's)
  account_group_id uuid references inventory.account_groups (id),
  base_unit_id     uuid references inventory.units (id),
  stock_mode       text check (stock_mode in ('stocked', 'made_on_sale', 'service')),
  tracking         text check (tracking in ('none', 'batch', 'serial')),
  has_expiry       boolean,
  vat_code         text,
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (parent_id is null or parent_id <> id)
);
create unique index categories_name_uq on inventory.categories
  (tenant_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create index categories_parent_idx on inventory.categories (tenant_id, parent_id);

------------------------------------------------------------------------------------------
-- Items: category and account group; the free-text category becomes top-level categories
------------------------------------------------------------------------------------------
alter table inventory.items
  add column category_id      uuid references inventory.categories (id),
  add column account_group_id uuid references inventory.account_groups (id);
create index items_category_idx on inventory.items (tenant_id, category_id);
create index items_account_group_idx on inventory.items (tenant_id, account_group_id);

insert into inventory.categories (id, tenant_id, name)
select gen_random_uuid(), tenant_id, min(trim(category))
  from inventory.items
 where category is not null and trim(category) <> ''
 group by tenant_id, lower(trim(category));

update inventory.items i
   set category_id = c.id
  from inventory.categories c
 where c.tenant_id = i.tenant_id and c.parent_id is null and lower(c.name) = lower(trim(i.category));

alter table inventory.items drop column category;

------------------------------------------------------------------------------------------
-- RLS and grants
------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['account_groups', 'categories'] loop
    execute format('alter table inventory.%I enable row level security', t);
    execute format('create policy tenant_isolation on inventory.%I using (tenant_id = inventory.current_tenant())
                    with check (tenant_id = inventory.current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on inventory.account_groups, inventory.categories to erp_app;
