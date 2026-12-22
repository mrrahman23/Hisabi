-- What a register sells: the categories on its screen (and everything under them). Empty: everything
-- with a price. A scan still finds any item.
alter table sales.registers add column category_ids uuid[] not null default '{}';
