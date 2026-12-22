-- Suppliers: the VAT (VDS) and income tax (TDS/AIT) withheld from their bills unless a bill line says otherwise
-- (codes from Accounting › Withholding).
alter table parties.parties add column vds_code text;
alter table parties.parties add column tds_code text;
