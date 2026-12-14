-- Accounting module schema. Owned by this module only.
-- The accounting invariants live HERE, in the database, so no application bug or integration
-- can break them:
--   * a posted journal is balanced, has >= 2 lines, uses active posting accounts of its book,
--     and falls in an open fiscal period
--   * posted journals and their lines are immutable; corrections are made by reversal
--   * journal numbers are assigned at posting, gapless per book / type / year
-- Tenant isolation: RLS on app.tenant_id, as in the iam schema.

create schema accounting;
create extension if not exists btree_gist;

create function accounting.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

------------------------------------------------------------------------------------------
-- Books: one set of books per legal entity (company). company_id links to the future org module.
------------------------------------------------------------------------------------------
create table accounting.books (
  id                      uuid primary key,
  tenant_id               uuid not null,
  company_id              uuid,
  name                    text not null,
  base_currency           char(3) not null check (base_currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month int not null default 7 check (fiscal_year_start_month between 1 and 12),
  time_zone               text not null default 'Asia/Dhaka',
  is_default              boolean not null default false,
  created_at              timestamptz not null default now(),
  unique (tenant_id, id)
);
create unique index books_one_default_uq on accounting.books (tenant_id) where is_default;

------------------------------------------------------------------------------------------
-- Chart of accounts: a tree. Groups summarise; only non-group accounts take postings.
------------------------------------------------------------------------------------------
create table accounting.accounts (
  id                   uuid primary key,
  tenant_id            uuid not null,
  book_id              uuid not null,
  code                 text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'),
  name                 text not null,
  name_local           text,
  type                 text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  subtype              text check (subtype in (
                         'cash', 'bank', 'receivable', 'payable', 'inventory', 'fixed_asset',
                         'accumulated_depreciation', 'tax_receivable', 'tax_payable', 'retained_earnings',
                         'cost_of_sales', 'depreciation', 'income_tax', 'other')),
  parent_id            uuid,
  is_group             boolean not null default false,
  is_active            boolean not null default true,
  allow_manual_entries boolean not null default true,
  currency             char(3) check (currency ~ '^[A-Z]{3}$'),
  path                 text not null,
  depth                int not null default 0,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (tenant_id, id),
  unique (book_id, code),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  foreign key (tenant_id, parent_id) references accounting.accounts (tenant_id, id)
);
create index accounts_book_path_idx on accounting.accounts (book_id, path text_pattern_ops);
create index accounts_parent_idx on accounting.accounts (parent_id);

create function accounting.accounts_tree() returns trigger
language plpgsql as $$
declare
  p accounting.accounts;
begin
  if tg_op = 'UPDATE' and new.type <> old.type
     and exists (select 1 from accounting.accounts c where c.parent_id = new.id) then
    raise exception 'Cannot change the type of an account that has sub-accounts';
  end if;
  if new.parent_id is null then
    new.path := '/' || new.id || '/';
    new.depth := 0;
  else
    select * into p from accounting.accounts where id = new.parent_id;
    if not found then raise exception 'Parent account not found'; end if;
    if not p.is_group then raise exception 'Parent account % must be a group', p.code; end if;
    if p.book_id <> new.book_id then raise exception 'Parent account belongs to another book'; end if;
    if p.type <> new.type then raise exception 'Account type must match its parent (%)', p.type; end if;
    if p.path like '%/' || new.id || '/%' then raise exception 'An account cannot be moved under itself'; end if;
    new.path := p.path || new.id || '/';
    new.depth := p.depth + 1;
  end if;
  return new;
end $$;
create trigger accounts_tree before insert or update of parent_id, type on accounting.accounts
  for each row execute function accounting.accounts_tree();

-- keep descendants' paths in step when a group moves
create function accounting.accounts_move_children() returns trigger
language plpgsql as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  update accounting.accounts
     set path = new.path || substr(path, length(old.path) + 1),
         depth = depth + (new.depth - old.depth)
   where path like old.path || '%' and id <> new.id;
  return null;
end $$;
create trigger accounts_move_children after update of path on accounting.accounts
  for each row when (old.path is distinct from new.path) execute function accounting.accounts_move_children();

------------------------------------------------------------------------------------------
-- Cost centers (analytic dimension)
------------------------------------------------------------------------------------------
create table accounting.cost_centers (
  id         uuid primary key,
  tenant_id  uuid not null,
  book_id    uuid not null,
  code       text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.\-]{0,19}$'),
  name       text not null,
  parent_id  uuid,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (book_id, code),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  foreign key (tenant_id, parent_id) references accounting.cost_centers (tenant_id, id)
);

------------------------------------------------------------------------------------------
-- Fiscal periods: postings are only accepted into open periods. Periods never overlap.
------------------------------------------------------------------------------------------
create table accounting.fiscal_periods (
  id          uuid primary key,
  tenant_id   uuid not null,
  book_id     uuid not null,
  name        text not null,
  fiscal_year text not null,
  start_date  date not null,
  end_date    date not null,
  status      text not null default 'open' check (status in ('open', 'closed')),
  closed_by   uuid,
  closed_at   timestamptz,
  check (end_date >= start_date),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  exclude using gist (book_id with =, daterange(start_date, end_date, '[]') with &&)
);

------------------------------------------------------------------------------------------
-- Gapless numbering, assigned inside the posting transaction
------------------------------------------------------------------------------------------
create table accounting.number_sequences (
  tenant_id  uuid not null,
  book_id    uuid not null,
  prefix     text not null,
  year       int not null,
  next_value bigint not null,
  primary key (book_id, prefix, year)
);

------------------------------------------------------------------------------------------
-- Journals and lines
------------------------------------------------------------------------------------------
create table accounting.journals (
  id                  uuid primary key,
  tenant_id           uuid not null,
  book_id             uuid not null,
  number              text,
  journal_type        text not null default 'general' check (journal_type in
                        ('general', 'sales', 'purchase', 'receipt', 'payment', 'contra', 'opening', 'adjustment')),
  date                date not null,
  status              text not null default 'draft' check (status in ('draft', 'pending_approval', 'posted', 'reversed')),
  memo                text not null default '',
  reference           text,
  currency            char(3) not null,
  total               numeric(19, 4) not null default 0,
  source_module       text,
  source_type         text,
  source_id           text,
  external_system     text,
  external_id         text,
  approval_request_id uuid,
  reversal_of         uuid,
  reversed_by         uuid,
  created_by          uuid not null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  posted_by           uuid,
  posted_at           timestamptz,
  unique (tenant_id, id),
  unique (book_id, number),
  check ((external_system is null) = (external_id is null)),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  foreign key (tenant_id, reversal_of) references accounting.journals (tenant_id, id),
  foreign key (tenant_id, reversed_by) references accounting.journals (tenant_id, id)
);
-- idempotency for integrations: the same external document can only be booked once
create unique index journals_external_uq on accounting.journals (tenant_id, external_system, external_id)
  where external_system is not null;
create index journals_book_status_date_idx on accounting.journals (book_id, status, date);
create index journals_source_idx on accounting.journals (tenant_id, source_module, source_type, source_id);

create table accounting.journal_lines (
  id              uuid primary key,
  tenant_id       uuid not null,
  journal_id      uuid not null,
  line_no         int not null check (line_no > 0),
  account_id      uuid not null,
  debit           numeric(19, 4) not null default 0,
  credit          numeric(19, 4) not null default 0,
  description     text,
  cost_center_id  uuid,
  branch_id       uuid,
  party_id        uuid,
  currency        char(3),
  amount_currency numeric(19, 4),
  fx_rate         numeric(19, 8),
  check (debit >= 0 and credit >= 0 and ((debit > 0) <> (credit > 0))),
  unique (journal_id, line_no),
  foreign key (tenant_id, journal_id) references accounting.journals (tenant_id, id) on delete cascade,
  foreign key (tenant_id, account_id) references accounting.accounts (tenant_id, id),
  foreign key (tenant_id, cost_center_id) references accounting.cost_centers (tenant_id, id)
);
create index journal_lines_account_idx on accounting.journal_lines (account_id, journal_id);
create index journal_lines_journal_idx on accounting.journal_lines (journal_id);

-- Lines can only change while their journal is a draft.
create function accounting.lines_guard() returns trigger
language plpgsql as $$
declare
  st text;
begin
  select status into st from accounting.journals where id = coalesce(new.journal_id, old.journal_id);
  if st is not null and st <> 'draft' then
    raise exception 'Lines of a % journal cannot be changed', replace(st, '_', ' ');
  end if;
  if tg_op = 'UPDATE' and new.journal_id <> old.journal_id then
    raise exception 'A line cannot be moved to another journal';
  end if;
  return coalesce(new, old);
end $$;
create trigger journal_lines_guard before insert or update or delete on accounting.journal_lines
  for each row execute function accounting.lines_guard();

create function accounting.journals_guard() returns trigger
language plpgsql as $$
declare
  n int;
  dr numeric;
  cr numeric;
  bad int;
  pfx text;
  seq bigint;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Only draft journals can be deleted'; end if;
    return old;
  end if;

  if old.status in ('posted', 'reversed') then
    -- the only change allowed to a posted journal: marking it reversed
    if old.status = 'posted' and new.status = 'reversed' and old.reversed_by is null and new.reversed_by is not null
       and (new.book_id, new.number, new.journal_type, new.date, new.memo, new.reference, new.total, new.currency,
            new.posted_by, new.posted_at, new.created_by, new.external_system, new.external_id)
           is not distinct from
           (old.book_id, old.number, old.journal_type, old.date, old.memo, old.reference, old.total, old.currency,
            old.posted_by, old.posted_at, old.created_by, old.external_system, old.external_id) then
      return new;
    end if;
    raise exception 'Posted journals cannot be changed; reverse the journal instead';
  end if;

  if new.status = 'reversed' then raise exception 'Only posted journals can be reversed'; end if;

  if new.status = 'posted' then
    select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
      into n, dr, cr from accounting.journal_lines where journal_id = new.id;
    if n < 2 then raise exception 'A journal needs at least two lines'; end if;
    if dr <> cr then raise exception 'Journal is not balanced: debit % and credit %', dr, cr; end if;
    if dr = 0 then raise exception 'Journal total cannot be zero'; end if;

    select count(*) into bad
      from accounting.journal_lines l join accounting.accounts a on a.id = l.account_id
     where l.journal_id = new.id and (a.is_group or not a.is_active or a.book_id <> new.book_id);
    if bad > 0 then raise exception 'Every line must use an active posting (non-group) account of this book'; end if;

    if not exists (select 1 from accounting.fiscal_periods p
                    where p.book_id = new.book_id and p.status = 'open'
                      and new.date between p.start_date and p.end_date) then
      raise exception 'No open fiscal period for %', new.date;
    end if;

    pfx := case new.journal_type
             when 'sales' then 'SV' when 'purchase' then 'PV' when 'receipt' then 'RV'
             when 'payment' then 'PY' when 'contra' then 'CV' when 'opening' then 'OB'
             when 'adjustment' then 'AJ' else 'JV' end;
    insert into accounting.number_sequences as s (tenant_id, book_id, prefix, year, next_value)
    values (new.tenant_id, new.book_id, pfx, extract(year from new.date)::int, 2)
    on conflict (book_id, prefix, year) do update set next_value = s.next_value + 1
    returning s.next_value - 1 into seq;

    new.number := pfx || '-' || extract(year from new.date)::int || '-' || lpad(seq::text, 6, '0');
    new.total := dr;
    new.posted_at := now();
  end if;

  new.updated_at := now();
  return new;
end $$;
create trigger journals_guard before update or delete on accounting.journals
  for each row execute function accounting.journals_guard();

-- New journals always start as drafts (lines are added after the header).
create function accounting.journals_insert_guard() returns trigger
language plpgsql as $$
begin
  if new.status <> 'draft' then raise exception 'Journals are created as drafts and then posted'; end if;
  return new;
end $$;
create trigger journals_insert_guard before insert on accounting.journals
  for each row execute function accounting.journals_insert_guard();

------------------------------------------------------------------------------------------
-- Posting rules (event -> journal templates) and saved report definitions
------------------------------------------------------------------------------------------
create table accounting.posting_rules (
  id          uuid primary key,
  tenant_id   uuid not null,
  book_id     uuid not null,
  event_type  text not null check (event_type ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  name        text not null,
  version     int not null,
  definition  jsonb not null,
  is_active   boolean not null default true,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  unique (book_id, event_type, version)
);
create unique index posting_rules_active_uq on accounting.posting_rules (book_id, event_type) where is_active;

create table accounting.report_definitions (
  id          uuid primary key,
  tenant_id   uuid not null,
  book_id     uuid not null,
  code        text not null check (code ~ '^[a-z][a-z0-9_-]{1,59}$'),
  name        text not null,
  description text not null default '',
  definition  jsonb not null,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (tenant_id, book_id) references accounting.books (tenant_id, id),
  unique (book_id, code)
);

------------------------------------------------------------------------------------------
-- Outbox
------------------------------------------------------------------------------------------
create table accounting.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on accounting.outbox (created_at) where published_at is null;

create function accounting.outbox_claim(n int) returns setof accounting.outbox
language sql security definer set search_path = accounting, pg_temp as $$
  select * from accounting.outbox where published_at is null
   order by created_at limit least(n, 500) for update skip locked
$$;
create function accounting.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = accounting, pg_temp as $$
  update accounting.outbox set published_at = now() where id = any(ids)
$$;

------------------------------------------------------------------------------------------
-- Row-Level Security
------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['books', 'accounts', 'cost_centers', 'fiscal_periods', 'number_sequences',
                           'journals', 'journal_lines', 'posting_rules', 'report_definitions', 'outbox'] loop
    execute format('alter table accounting.%I enable row level security', t);
    execute format('create policy tenant_isolation on accounting.%I using (tenant_id = accounting.current_tenant())
                    with check (tenant_id = accounting.current_tenant())', t);
  end loop;
end $$;

------------------------------------------------------------------------------------------
-- Grants (least privilege)
------------------------------------------------------------------------------------------
revoke all on all functions in schema accounting from public;
grant usage on schema accounting to erp_app;
grant select, insert, update on accounting.books, accounting.accounts, accounting.cost_centers,
  accounting.fiscal_periods, accounting.number_sequences, accounting.posting_rules to erp_app;
grant select, insert, update, delete on accounting.journals, accounting.journal_lines,
  accounting.report_definitions, accounting.accounts to erp_app;
grant select, insert on accounting.outbox to erp_app;
grant execute on function accounting.current_tenant(), accounting.outbox_claim(int), accounting.outbox_done(uuid[]),
  accounting.accounts_tree(), accounting.accounts_move_children(), accounting.lines_guard(),
  accounting.journals_guard(), accounting.journals_insert_guard() to erp_app;
