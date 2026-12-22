-- Customers and suppliers in the books, and VAT codes.
--   * party_accounts: per book, the control account of each customer or supplier group.
--     A row without a group is the book's default for that kind.
--   * Journal lines carry the party (party_id, already there); balances, statements and ageing read it.
--   * tax_codes: VAT rates for the tenant (15%, 10%, 7.5%, 5%, zero-rated, exempt...).
--   * tax_accounts: per book, where output and input VAT of each code goes. No code = the book default.

create table accounting.party_accounts (
  tenant_id      uuid not null,
  book_id        uuid not null references accounting.books (id),
  kind           text not null check (kind in ('customer', 'supplier')),
  party_group_id uuid,
  account_id     uuid not null references accounting.accounts (id),
  updated_at     timestamptz not null default now()
);
create unique index party_accounts_uq on accounting.party_accounts
  (tenant_id, book_id, kind, coalesce(party_group_id, '00000000-0000-0000-0000-000000000000'::uuid));

create index journal_lines_party on accounting.journal_lines (tenant_id, party_id) where party_id is not null;

create table accounting.tax_codes (
  id          uuid primary key,
  tenant_id   uuid not null,
  code        text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'),
  name        text not null,
  kind        text not null check (kind in ('standard', 'reduced', 'truncated', 'zero', 'exempt', 'out_of_scope')),
  rate        numeric(7, 4) not null check (rate >= 0 and rate < 100),
  description text,
  sort        int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- zero-rated, exempt and out-of-scope supplies carry no VAT
  check (kind not in ('zero', 'exempt', 'out_of_scope') or rate = 0)
);
create unique index tax_codes_code_uq on accounting.tax_codes (tenant_id, lower(code));

create table accounting.tax_accounts (
  tenant_id   uuid not null,
  book_id     uuid not null references accounting.books (id),
  tax_code_id uuid references accounting.tax_codes (id),
  role        text not null check (role in ('output', 'input')),
  account_id  uuid not null references accounting.accounts (id),
  updated_at  timestamptz not null default now()
);
create unique index tax_accounts_uq on accounting.tax_accounts
  (tenant_id, book_id, coalesce(tax_code_id, '00000000-0000-0000-0000-000000000000'::uuid), role);

do $$
declare t text;
begin
  foreach t in array array['party_accounts', 'tax_codes', 'tax_accounts'] loop
    execute format('alter table accounting.%I enable row level security', t);
    execute format('create policy tenant_isolation on accounting.%I using (tenant_id = accounting.current_tenant())
                    with check (tenant_id = accounting.current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on accounting.party_accounts, accounting.tax_accounts to erp_app;
grant select, insert, update on accounting.tax_codes to erp_app;
