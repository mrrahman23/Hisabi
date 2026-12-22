-- Withholding at source on supplier bills.
--   * withholding_codes: VAT deducted at source (VDS) and income tax deducted at source (TDS / AIT) rates.
--     base: what the rate applies to (net value, the VAT charged, or the value with VAT).
--   * withholding_accounts: per book, where each code's withheld amount is owed. No code = the book default for the kind.
create table accounting.withholding_codes (
  id          uuid primary key,
  tenant_id   uuid not null,
  code        text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'),
  name        text not null,
  kind        text not null check (kind in ('vds', 'tds')),
  rate        numeric(7, 4) not null check (rate >= 0 and rate <= 100),
  base        text not null check (base in ('net', 'vat', 'gross')),
  section     text,
  description text,
  sort        int not null default 0,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (kind = 'vds' or base <> 'vat')
);
create unique index withholding_codes_code_uq on accounting.withholding_codes (tenant_id, lower(code));

create table accounting.withholding_accounts (
  tenant_id  uuid not null,
  book_id    uuid not null references accounting.books (id),
  code_id    uuid references accounting.withholding_codes (id),
  kind       text not null check (kind in ('vds', 'tds')),
  account_id uuid not null references accounting.accounts (id),
  updated_at timestamptz not null default now()
);
create unique index withholding_accounts_uq on accounting.withholding_accounts
  (tenant_id, book_id, coalesce(code_id, '00000000-0000-0000-0000-000000000000'::uuid), kind);

do $$
declare t text;
begin
  foreach t in array array['withholding_codes', 'withholding_accounts'] loop
    execute format('alter table accounting.%I enable row level security', t);
    execute format('create policy tenant_isolation on accounting.%I using (tenant_id = accounting.current_tenant())
                    with check (tenant_id = accounting.current_tenant())', t);
  end loop;
end $$;
grant select, insert, update on accounting.withholding_codes to erp_app;
grant select, insert, update, delete on accounting.withholding_accounts to erp_app;
