-- Book settings: ledger-balance display, negative cash rule, voucher defaults, and which accounts
-- each journal type may debit/credit. Shape and defaults live in @erp/accounting-contracts
-- (BookSettings / resolveSettings); '{}' means "all recommended defaults".
alter table accounting.books
  add column settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) < 32768);
