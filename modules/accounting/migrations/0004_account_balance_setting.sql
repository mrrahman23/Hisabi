-- Per-account balance setting, as in the old ERP's "Balance Setting":
--   default        follow the book setting (show balances or not)
--   show / hide    always show / never show the balance on entry screens
--   *_restrict     also refuse manual entries that take the balance past zero to the other side
--                  of the account's normal side, beyond balance_limit (e.g. an overdraft)
alter table accounting.accounts
  add column balance_setting text not null default 'default'
    check (balance_setting in ('default', 'show', 'hide', 'show_restrict', 'hide_restrict')),
  add column balance_limit numeric(20, 4) not null default 0
    check (balance_limit >= 0);
