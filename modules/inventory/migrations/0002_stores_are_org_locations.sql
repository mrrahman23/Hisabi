-- Stores are now the organization's stock-holding locations (same id). This table keeps a copy of
-- what inventory needs (name, kind, branch, company) so stock rows keep their foreign keys and
-- reports can group by branch and company without calling the org module per row.
alter table inventory.warehouses
  add column kind       text not null default 'warehouse',
  add column branch_id  uuid,
  add column company_id uuid,
  add column synced_at  timestamptz;
create index warehouses_branch_idx on inventory.warehouses (tenant_id, branch_id);
create index warehouses_company_idx on inventory.warehouses (tenant_id, company_id);
-- Codes are unique in the org module; a copy can briefly disagree while syncing.
drop index inventory.warehouses_code_uq;
