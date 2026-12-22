-- Purchase costing.
--   * Cost adjustments (CA-2026-000001): a supplier bill at a different price than the goods were received at,
--     or freight / duty / C&F charges spread over receipts, change what those receipts cost. The stock still
--     on hand is revalued (its lots' unit cost changes, with a value-only move); the part already gone is
--     booked to cost of sales. Each line names the receipt line it adjusts.
--   * Moves may carry value without quantity (the revaluation).
--   * Items can have a weight (kg per base unit) to spread landed costs by weight.
alter table inventory.documents drop constraint documents_doc_type_check;
alter table inventory.documents add constraint documents_doc_type_check
  check (doc_type in ('opening', 'receipt', 'issue', 'transfer', 'adjustment', 'production', 'cost'));

alter table inventory.moves drop constraint moves_qty_check;
alter table inventory.moves add constraint moves_qty_check check (qty <> 0 or value <> 0);

alter table inventory.document_lines add column source_line_id uuid;
-- the part of a cost adjustment that went to cost of sales because the stock had already gone
alter table inventory.document_lines add column expensed numeric(19,4);
create index document_lines_source_idx on inventory.document_lines (source_line_id) where source_line_id is not null;
-- cost moves are looked up by lot
create index moves_line_idx on inventory.moves (line_id);

alter table inventory.items add column weight numeric(14,6) check (weight > 0);
