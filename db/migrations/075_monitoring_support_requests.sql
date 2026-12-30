-- Signed monitoring-plan support tasks collect originals; they never confirm a quantity.
INSERT INTO enterprise_asset_taxonomy (class_code, asset_type, data_domain, data_item_code, label) VALUES
  ('material.raw_receipt', 'EVIDENCE', 'MATERIAL', 'RAW_RECEIPT', '原材料采购与入库原件'),
  ('material.raw_balance', 'EVIDENCE', 'MATERIAL', 'RAW_BALANCE', '原料库存、退料与边角料对账原件'),
  ('production.finished_movement', 'EVIDENCE', 'PRODUCTION', 'FINISHED_MOVEMENT', '成品入库、出库与出口原件'),
  ('outsourcing.movement', 'EVIDENCE', 'OUTSOURCING', 'OUTSOURCED_MOVEMENT', '外协发出、回厂与损耗原件'),
  ('energy.electricity_flow', 'EVIDENCE', 'ENERGY', 'ELECTRICITY_FLOW', '电力购入、自发自用与外送原件')
ON CONFLICT (class_code) DO NOTHING;
