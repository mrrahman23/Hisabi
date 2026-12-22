-- A stock document can name the customer or supplier (Parties module) as well as a free-text name
-- (walk-in customers, "Retail shops (cash)"). The id is checked through PARTIES_API, not a foreign key.
alter table inventory.documents add column party_id uuid;
create index documents_party_idx on inventory.documents (tenant_id, party_id) where party_id is not null;
