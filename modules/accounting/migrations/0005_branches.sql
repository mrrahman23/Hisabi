-- Books per company, journals per branch.
--
-- Each company of the organization keeps its own book (chart, periods, numbering). Every journal
-- belongs to a branch of that company, and so does every line; a journal whose lines are in more than
-- one branch carries balancing lines on the inter-branch account, so each branch's own trial balance
-- and balance sheet balance. Reports for a branch read its lines; the company's are all of them.

alter table accounting.journals add column branch_id uuid;
create index journals_branch on accounting.journals (book_id, branch_id, date);
create index journal_lines_branch on accounting.journal_lines (branch_id, account_id);
create unique index books_company on accounting.books (tenant_id, company_id) where company_id is not null;

-- the clearing account between branches of one company
alter table accounting.accounts drop constraint accounts_subtype_check;
alter table accounting.accounts add constraint accounts_subtype_check check (subtype in (
  'cash', 'bank', 'receivable', 'payable', 'inventory', 'fixed_asset',
  'accumulated_depreciation', 'tax_receivable', 'tax_payable', 'retained_earnings',
  'cost_of_sales', 'depreciation', 'income_tax', 'inter_branch', 'other'));

-- Journals and lines from before branches get their branch once (the company's head office),
-- even when posted. Nothing else about a posted journal may change.
create or replace function accounting.lines_guard() returns trigger
language plpgsql as $$
declare
  st text;
begin
  select status into st from accounting.journals where id = coalesce(new.journal_id, old.journal_id);
  if st is not null and st <> 'draft' then
    if tg_op = 'UPDATE' and old.branch_id is null and new.branch_id is not null
       and (to_jsonb(new) - 'branch_id') = (to_jsonb(old) - 'branch_id') then
      return new;
    end if;
    raise exception 'Lines of a % journal cannot be changed', replace(st, '_', ' ');
  end if;
  if tg_op = 'UPDATE' and new.journal_id <> old.journal_id then
    raise exception 'A line cannot be moved to another journal';
  end if;
  return coalesce(new, old);
end $$;

create or replace function accounting.journals_guard() returns trigger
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

  if old.status not in ('draft', 'pending_approval') and old.branch_id is null and new.branch_id is not null
     and (to_jsonb(new) - 'branch_id') = (to_jsonb(old) - 'branch_id') then
    return new;
  end if;

  if old.status in ('posted', 'reversed') then
    -- the only change allowed to a posted journal: marking it reversed
    if old.status = 'posted' and new.status = 'reversed' and old.reversed_by is null and new.reversed_by is not null
       and (new.book_id, new.number, new.journal_type, new.series, new.date, new.memo, new.reference, new.total, new.currency,
            new.posted_by, new.posted_at, new.created_by, new.external_system, new.external_id, new.branch_id)
           is not distinct from
           (old.book_id, old.number, old.journal_type, old.series, old.date, old.memo, old.reference, old.total, old.currency,
            old.posted_by, old.posted_at, old.created_by, old.external_system, old.external_id, old.branch_id) then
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

    -- each branch's lines balance on their own (inter-branch lines make up the difference)
    select count(*) into bad from (
      select 1 from accounting.journal_lines where journal_id = new.id
       group by branch_id having sum(debit) <> sum(credit)) x;
    if bad > 0 then raise exception 'Each branch''s lines must balance; add inter-branch lines'; end if;

    if not exists (select 1 from accounting.fiscal_periods p
                    where p.book_id = new.book_id and p.status = 'open'
                      and new.date between p.start_date and p.end_date) then
      raise exception 'No open fiscal period for %', new.date;
    end if;

    pfx := coalesce(new.series, case new.journal_type
             when 'sales' then 'SV' when 'purchase' then 'PV' when 'receipt' then 'RV'
             when 'payment' then 'PY' when 'contra' then 'CV' when 'opening' then 'OB'
             when 'adjustment' then 'AJ' else 'JV' end);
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
