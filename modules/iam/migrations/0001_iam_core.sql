-- IAM module schema. Owned by this module only: no other module may read or join these tables.
-- Tenant isolation is enforced by Row-Level Security using the transaction-local setting
-- app.tenant_id, which the API sets via Db.withTenant(). The API's role (erp_app) is not the
-- owner and has no BYPASSRLS, so these policies always apply to it.

create schema iam;

create function iam.current_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Generic guard for append-only tables.
create function iam.forbid_change() returns trigger
language plpgsql as $$
begin
  raise exception '% on %.% is not allowed (append-only)', tg_op, tg_table_schema, tg_table_name
    using errcode = 'insufficient_privilege';
end $$;

------------------------------------------------------------------------------------------
-- Permission catalog (global, defined in code by each module's manifest, synced at boot)
------------------------------------------------------------------------------------------
create table iam.permissions (
  key           text primary key check (key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$'),
  module        text not null,
  description   text not null,
  scopes        text[] not null default '{tenant,company,branch,location}',
  is_sensitive  boolean not null default false,
  deprecated_at timestamptz,
  updated_at    timestamptz not null default now()
);

------------------------------------------------------------------------------------------
-- Users: a link between an OIDC identity and a tenant. No passwords are stored here.
------------------------------------------------------------------------------------------
create table iam.users (
  id           uuid primary key,
  tenant_id    uuid not null,
  idp_subject  text not null,
  email        text not null,
  display_name text not null,
  kind         text not null default 'human' check (kind in ('human', 'service')),
  locale       text not null default 'en',
  status       text not null default 'active' check (status in ('active', 'suspended')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, idp_subject)
);
create unique index users_tenant_email_uq on iam.users (tenant_id, lower(email));
create index users_subject_idx on iam.users (idp_subject);

------------------------------------------------------------------------------------------
-- Roles. tenant_id NULL = system template (from module manifests), visible to every tenant,
-- editable by none.
------------------------------------------------------------------------------------------
create table iam.roles (
  id          uuid primary key,
  tenant_id   uuid,
  code        text,
  name        text not null,
  description text not null default '',
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check ((tenant_id is null) = is_system),
  check (not is_system or code is not null)
);
create unique index roles_tenant_name_uq
  on iam.roles (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
create unique index roles_system_code_uq on iam.roles (code) where is_system;

create table iam.role_permissions (
  role_id    uuid not null references iam.roles (id) on delete cascade,
  tenant_id  uuid,  -- copied from the role by trigger, used by RLS
  permission text not null check (permission ~ '^[a-z0-9_*.:]+$'),
  primary key (role_id, permission)
);

create function iam.role_permissions_set_tenant() returns trigger
language plpgsql as $$
begin
  select r.tenant_id into new.tenant_id from iam.roles r where r.id = new.role_id;
  return new;
end $$;
create trigger role_permissions_set_tenant before insert or update on iam.role_permissions
  for each row execute function iam.role_permissions_set_tenant();

------------------------------------------------------------------------------------------
-- Role assignments: user + role + scope. "Accountant in Branch A, Viewer in Branch B".
-- scope_id references org-module entities by id only (no cross-module foreign keys).
------------------------------------------------------------------------------------------
create table iam.role_assignments (
  id         uuid primary key,
  tenant_id  uuid not null,
  user_id    uuid not null,
  role_id    uuid not null references iam.roles (id) on delete restrict,
  scope_type text not null check (scope_type in ('tenant', 'company', 'branch', 'location')),
  scope_id   uuid,
  valid_from timestamptz,
  valid_to   timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, user_id) references iam.users (tenant_id, id) on delete cascade,
  check ((scope_type = 'tenant') = (scope_id is null)),
  check (valid_from is null or valid_to is null or valid_to > valid_from),
  unique nulls not distinct (user_id, role_id, scope_type, scope_id)
);
create index role_assignments_user_idx on iam.role_assignments (tenant_id, user_id);
create index role_assignments_role_idx on iam.role_assignments (role_id);

-- Foreign-key checks ignore RLS, so verify the role is a system role or the same tenant's.
create function iam.role_assignments_check_role() returns trigger
language plpgsql as $$
declare
  role_tenant uuid;
begin
  select r.tenant_id into role_tenant from iam.roles r where r.id = new.role_id;
  if not found or (role_tenant is not null and role_tenant <> new.tenant_id) then
    raise exception 'role % is not available to this tenant', new.role_id using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;
create trigger role_assignments_check_role before insert or update on iam.role_assignments
  for each row execute function iam.role_assignments_check_role();

------------------------------------------------------------------------------------------
-- Access policies: extra grants (allow) and restrictions (deny) with CASL/Mongo-style
-- conditions: amount limits, backdate windows, cost-center restrictions, hidden fields.
------------------------------------------------------------------------------------------
create table iam.access_policies (
  id           uuid primary key,
  tenant_id    uuid not null,
  subject_type text not null check (subject_type in ('user', 'role')),
  subject_id   uuid not null,
  effect       text not null check (effect in ('allow', 'deny')),
  permission   text not null check (permission ~ '^[a-z0-9_*.:]+$'),
  conditions   jsonb,
  fields       text[],
  description  text not null default '',
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index access_policies_subject_idx on iam.access_policies (tenant_id, subject_type, subject_id);

------------------------------------------------------------------------------------------
-- Approval workflows. Definitions are versioned: editing creates a new version, so requests
-- in flight keep the steps they started with.
------------------------------------------------------------------------------------------
create table iam.workflow_definitions (
  id                  uuid primary key,
  tenant_id           uuid not null,
  code                text not null,
  version             int  not null check (version > 0),
  name                text not null,
  document_type       text not null,
  condition           jsonb,
  priority            int  not null default 100,
  allow_self_approval boolean not null default false,
  is_active           boolean not null default true,
  created_by          uuid,
  created_at          timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code, version)
);
create unique index workflow_definitions_active_uq on iam.workflow_definitions (tenant_id, code) where is_active;
create index workflow_definitions_doc_idx on iam.workflow_definitions (tenant_id, document_type) where is_active;

create table iam.workflow_steps (
  id                 uuid primary key,
  tenant_id          uuid not null,
  definition_id      uuid not null,
  seq                int  not null check (seq > 0),
  name               text not null,
  approver_type      text not null check (approver_type in ('role', 'user')),
  approver_ref       uuid not null,
  required_approvals int  not null default 1 check (required_approvals >= 1),
  sla_hours          int  check (sla_hours > 0),
  foreign key (tenant_id, definition_id) references iam.workflow_definitions (tenant_id, id) on delete cascade,
  unique (definition_id, seq)
);

create table iam.approval_requests (
  id            uuid primary key,
  tenant_id     uuid not null,
  document_type text not null,
  document_id   text not null,
  definition_id uuid not null,
  snapshot      jsonb not null,
  requested_by  uuid not null,
  current_seq   int  not null,
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_at    timestamptz not null default now(),
  decided_at    timestamptz,
  foreign key (tenant_id, definition_id) references iam.workflow_definitions (tenant_id, id),
  unique (tenant_id, id)
);
create unique index approval_requests_one_pending_uq
  on iam.approval_requests (tenant_id, document_type, document_id) where status = 'pending';
create index approval_requests_status_idx on iam.approval_requests (tenant_id, status, created_at desc);

create table iam.approval_actions (
  id         uuid primary key,
  tenant_id  uuid not null,
  request_id uuid not null,
  seq        int  not null,
  actor_id   uuid not null,
  decision   text not null check (decision in ('approve', 'reject')),
  comment    text,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, request_id) references iam.approval_requests (tenant_id, id),
  unique (request_id, seq, actor_id)
);
create trigger approval_actions_append_only before update or delete on iam.approval_actions
  for each row execute function iam.forbid_change();

------------------------------------------------------------------------------------------
-- Audit log: append-only, SHA-256 hash chain per tenant, computed in the database so the
-- application cannot forge it. iam.verify_audit_chain() detects any tampering.
------------------------------------------------------------------------------------------
create table iam.audit_log (
  seq         bigint generated always as identity primary key,
  id          uuid not null unique,
  tenant_id   uuid not null,
  actor_id    uuid,
  action      text not null,
  entity_type text not null,
  entity_id   text,
  before      jsonb,
  after       jsonb,
  ip          inet,
  request_id  text,
  created_at  timestamptz not null default now(),
  prev_hash   bytea,
  hash        bytea not null
);
create index audit_log_tenant_idx on iam.audit_log (tenant_id, seq desc);
create index audit_log_entity_idx on iam.audit_log (tenant_id, entity_type, entity_id);

create function iam.audit_payload(r iam.audit_log) returns bytea
language sql immutable as $$
  select convert_to(concat_ws('|',
    r.tenant_id, r.seq, coalesce(r.actor_id::text, ''), r.action, r.entity_type, coalesce(r.entity_id, ''),
    coalesce(r.before::text, ''), coalesce(r.after::text, ''),
    (extract(epoch from r.created_at) * 1000000)::bigint), 'UTF8')
$$;

create function iam.audit_chain() returns trigger
language plpgsql security definer set search_path = iam, pg_temp as $$
begin
  -- serialise inserts per tenant so the chain has no forks
  perform pg_advisory_xact_lock(hashtextextended('iam.audit:' || new.tenant_id::text, 0));
  new.created_at := now();
  select a.hash into new.prev_hash from iam.audit_log a
   where a.tenant_id = new.tenant_id order by a.seq desc limit 1;
  new.hash := sha256(coalesce(new.prev_hash, ''::bytea) || iam.audit_payload(new));
  return new;
end $$;
create trigger audit_log_chain before insert on iam.audit_log
  for each row execute function iam.audit_chain();
create trigger audit_log_append_only before update or delete on iam.audit_log
  for each row execute function iam.forbid_change();

-- Returns the seq of the first broken entry for the current tenant, or NULL if intact.
create function iam.verify_audit_chain() returns bigint
language plpgsql stable as $$
declare
  r iam.audit_log;
  prev bytea := null;
begin
  for r in select * from iam.audit_log where tenant_id = iam.current_tenant() order by seq loop
    if r.prev_hash is distinct from prev
       or r.hash <> sha256(coalesce(prev, ''::bytea) || iam.audit_payload(r)) then
      return r.seq;
    end if;
    prev := r.hash;
  end loop;
  return null;
end $$;

------------------------------------------------------------------------------------------
-- Transactional outbox
------------------------------------------------------------------------------------------
create table iam.outbox (
  id           uuid primary key,
  tenant_id    uuid not null,
  topic        text not null,
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz
);
create index outbox_pending_idx on iam.outbox (created_at) where published_at is null;

-- The relay works across tenants, so these bypass RLS in a narrow, controlled way.
-- Rows stay locked (SKIP LOCKED) until the caller's transaction ends, so parallel relays never
-- double-send, and a crash before outbox_done means the event is retried.
create function iam.outbox_claim(n int) returns setof iam.outbox
language sql security definer set search_path = iam, pg_temp as $$
  select * from iam.outbox where published_at is null
   order by created_at limit least(n, 500) for update skip locked
$$;
create function iam.outbox_done(ids uuid[]) returns void
language sql security definer set search_path = iam, pg_temp as $$
  update iam.outbox set published_at = now() where id = any(ids)
$$;

------------------------------------------------------------------------------------------
-- Identity lookup at login: subject -> (tenant, user). Runs before a tenant is known.
------------------------------------------------------------------------------------------
create function iam.resolve_identity(p_subject text)
returns table (user_id uuid, tenant_id uuid, status text)
language sql stable security definer set search_path = iam, pg_temp as $$
  select u.id, u.tenant_id, u.status from iam.users u where u.idp_subject = p_subject
$$;

-- System role templates come from module manifests at boot (no tenant context exists then).
create function iam.sync_system_role(p_id uuid, p_code text, p_name text, p_description text, p_permissions text[])
returns void
language plpgsql security definer set search_path = iam, pg_temp as $$
declare
  rid uuid;
begin
  insert into iam.roles (id, tenant_id, code, name, description, is_system)
  values (p_id, null, p_code, p_name, p_description, true)
  on conflict (code) where is_system do update
    set name = excluded.name, description = excluded.description, updated_at = now()
  returning id into rid;
  delete from iam.role_permissions where role_id = rid and permission <> all (p_permissions);
  insert into iam.role_permissions (role_id, permission)
  select rid, unnest(p_permissions) on conflict do nothing;
end $$;

------------------------------------------------------------------------------------------
-- Row-Level Security
------------------------------------------------------------------------------------------
alter table iam.users enable row level security;
alter table iam.role_assignments enable row level security;
alter table iam.access_policies enable row level security;
alter table iam.workflow_definitions enable row level security;
alter table iam.workflow_steps enable row level security;
alter table iam.approval_requests enable row level security;
alter table iam.approval_actions enable row level security;
alter table iam.audit_log enable row level security;
alter table iam.outbox enable row level security;

create policy tenant_isolation on iam.users                using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.role_assignments     using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.access_policies      using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.workflow_definitions using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.workflow_steps       using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.approval_requests    using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.approval_actions     using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.audit_log            using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy tenant_isolation on iam.outbox               using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());

-- Roles: tenants see their own roles plus system templates, but can only change their own.
alter table iam.roles enable row level security;
create policy roles_select on iam.roles for select using (tenant_id = iam.current_tenant() or tenant_id is null);
create policy roles_insert on iam.roles for insert with check (tenant_id = iam.current_tenant());
create policy roles_update on iam.roles for update using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy roles_delete on iam.roles for delete using (tenant_id = iam.current_tenant());

alter table iam.role_permissions enable row level security;
create policy rp_select on iam.role_permissions for select using (tenant_id = iam.current_tenant() or tenant_id is null);
create policy rp_insert on iam.role_permissions for insert with check (tenant_id = iam.current_tenant());
create policy rp_update on iam.role_permissions for update using (tenant_id = iam.current_tenant()) with check (tenant_id = iam.current_tenant());
create policy rp_delete on iam.role_permissions for delete using (tenant_id = iam.current_tenant());

------------------------------------------------------------------------------------------
-- Grants for the application role (least privilege)
------------------------------------------------------------------------------------------
revoke all on all functions in schema iam from public;
grant usage on schema iam to erp_app;
grant select, insert, update on iam.permissions to erp_app;
grant select, insert, update on iam.users to erp_app;                       -- users are suspended, never deleted
grant select, insert, update, delete on iam.roles, iam.role_permissions, iam.role_assignments,
  iam.access_policies to erp_app;
grant select, insert, update on iam.workflow_definitions, iam.approval_requests to erp_app;
grant select, insert on iam.workflow_steps to erp_app;
grant select, insert on iam.approval_actions, iam.audit_log, iam.outbox to erp_app;  -- append-only
grant execute on function
  iam.current_tenant(), iam.verify_audit_chain(), iam.audit_payload(iam.audit_log),
  iam.outbox_claim(int), iam.outbox_done(uuid[]), iam.resolve_identity(text),
  iam.sync_system_role(uuid, text, text, text, text[])
  to erp_app;
-- trigger functions run as the table's owner context or SECURITY DEFINER; erp_app needs execute
grant execute on function iam.forbid_change(), iam.role_permissions_set_tenant(),
  iam.role_assignments_check_role(), iam.audit_chain() to erp_app;
