-- Stock documents post to the books on their own.
--   * item_accounts: per book, which account each account group of items uses for each purpose
--     (stock, cost of sales, consumption, write-off...). A row without a group is the book's default.
--   * unposted_events: business events that could not be booked (no account, closed period...).
--     They wait here to be fixed and retried; nothing is lost and nothing is booked twice.

create table accounting.item_accounts (
  tenant_id        uuid not null,
  book_id          uuid not null references accounting.books (id),
  account_group_id uuid,
  role             text not null check (role in (
                     'inventory', 'cogs', 'sales', 'sales_return', 'purchase', 'consumption', 'damage',
                     'adjustment', 'grni', 'transit_loss', 'production_absorbed', 'opening')),
  account_id       uuid not null references accounting.accounts (id),
  updated_at       timestamptz not null default now()
);
create unique index item_accounts_uq on accounting.item_accounts
  (tenant_id, book_id, coalesce(account_group_id, '00000000-0000-0000-0000-000000000000'::uuid), role);

create table accounting.unposted_events (
  id              uuid primary key,
  tenant_id       uuid not null,
  event_id        uuid not null,
  source          text not null,
  topic           text not null,
  document_id     text not null,
  document_number text,
  document_date   date,
  company_id      uuid,
  payload         jsonb not null,
  error           text not null,
  attempts        integer not null default 1,
  status          text not null default 'open' check (status in ('open', 'posted', 'dismissed')),
  journal_id      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  resolved_by     uuid,
  resolved_at     timestamptz,
  note            text,
  unique (tenant_id, event_id)
);
create index unposted_events_open on accounting.unposted_events (tenant_id, status, created_at);
create index unposted_events_doc on accounting.unposted_events (tenant_id, document_id);


do $$
declare t text;
begin
  foreach t in array array['item_accounts', 'unposted_events'] loop
    execute format('alter table accounting.%I enable row level security', t);
    execute format('create policy tenant_isolation on accounting.%I using (tenant_id = accounting.current_tenant())
                    with check (tenant_id = accounting.current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on accounting.item_accounts to erp_app;
grant select, insert, update on accounting.unposted_events to erp_app;
