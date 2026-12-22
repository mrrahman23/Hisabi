-- A receipt can be goods coming back from a customer (a POS refund): it goes back into stock at what it
-- cost when sold, and the books reverse the cost of sales instead of waiting for a supplier bill.
alter table inventory.documents drop constraint if exists documents_purpose_check;
alter table inventory.documents add constraint documents_purpose_check
  check (purpose in ('sale', 'consumption', 'damage', 'return', 'other', 'customer_return'));
