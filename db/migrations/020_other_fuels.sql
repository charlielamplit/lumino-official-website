-- Solid and liquid fuels follow the natural gas chain. Each keeps its own unit:
-- litres are never turned into tonnes without a stated density.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label) VALUES
  ('energy.coal.usage', 'EVIDENCE', 'ENERGY', 'COAL_T', '煤用量资料'),
  ('energy.coke.usage', 'EVIDENCE', 'ENERGY', 'COKE_T', '焦炭用量资料'),
  ('energy.diesel.usage', 'EVIDENCE', 'ENERGY', 'DIESEL_L', '柴油用量资料'),
  ('energy.lpg.usage', 'EVIDENCE', 'ENERGY', 'LPG_T', '液化石油气用量资料')
ON CONFLICT (class_code) DO NOTHING;
