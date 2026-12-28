-- An assigned preparer can contribute an original to the same evidence chain.
-- Keep the staff actor separate from enterprise membership and attribution.
ALTER TABLE portal_evidence ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE portal_evidence ADD COLUMN expert_uploaded_by uuid REFERENCES users(id);
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_one_uploader
  CHECK ((created_by IS NULL) <> (expert_uploaded_by IS NULL));

ALTER TABLE enterprise_assets ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE enterprise_assets ADD COLUMN expert_uploaded_by uuid REFERENCES users(id);
ALTER TABLE enterprise_assets ADD CONSTRAINT enterprise_assets_one_uploader
  CHECK ((created_by IS NULL) <> (expert_uploaded_by IS NULL));

ALTER TABLE enterprise_asset_versions ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE enterprise_asset_versions ADD COLUMN expert_uploaded_by uuid REFERENCES users(id);
ALTER TABLE enterprise_asset_versions ADD CONSTRAINT enterprise_asset_versions_one_uploader
  CHECK ((created_by IS NULL) <> (expert_uploaded_by IS NULL));
