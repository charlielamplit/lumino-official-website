-- A quarterly slot is a plan. The date is for preparing its current source pack,
-- not proof of importer dispatch or receipt.
ALTER TABLE cbam_quarter_packages ADD COLUMN due_date date;
