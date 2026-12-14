-- #315: a quarterly pack can go to the importer once that importer's quarter has shipped,
-- before the production year ends. The intensity then rests on approved data up to a date
-- and is marked provisional; the final full-year intensity replaces it in a new pack version.
ALTER TABLE cbam_shipment_emission_applicability
  ADD COLUMN provisional_through date;

COMMENT ON COLUMN cbam_shipment_emission_applicability.provisional_through IS
  'NULL: full-year expert-approved intensity. A date: provisional intensity from approved data covering 1 January to this date.';
