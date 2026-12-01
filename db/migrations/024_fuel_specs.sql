-- Coal is collected by kind, because kinds differ in heat and carbon. COAL_T stays for
-- coal whose kind is not known.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label) VALUES
  ('energy.anthracite.usage', 'EVIDENCE', 'ENERGY', 'ANTHRACITE_T', '无烟煤用量资料'),
  ('energy.bituminous.usage', 'EVIDENCE', 'ENERGY', 'BITUMINOUS_T', '烟煤用量资料')
ON CONFLICT (class_code) DO NOTHING;
UPDATE enterprise_asset_taxonomy SET label = '煤用量资料（煤种不明或其他）' WHERE class_code = 'energy.coal.usage';

-- The temperature a gas volume refers to, as stated by the confirmer. NULL is not stated;
-- nothing is converted.
ALTER TABLE activity_fact_versions ADD COLUMN volume_reference text CHECK (volume_reference IN ('C0', 'C20'));
