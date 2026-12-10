-- A China customs code and an EU CN may share HS6 but differ at digits 7-8.
-- The immutable review row already retains both codes, reviewer and time; this
-- flag records the enterprise's explicit confirmation of that correspondence.
ALTER TABLE cbam_shipment_evidence_reviews
  ADD COLUMN cn_mapping_confirmed boolean NOT NULL DEFAULT false;
ALTER TABLE cbam_shipment_evidence_reviews
  ADD CONSTRAINT cbam_shipment_cn_mapping_pair CHECK (
    NOT cn_mapping_confirmed OR (
      left(observed_cn_code, 6) = left(product_cn_code_at_review, 6)
      AND left(observed_cn_code, 8) <> left(product_cn_code_at_review, 8)
    )
  );
