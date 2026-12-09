ALTER TABLE cbam_quarter_packet_receipt_claims
  ADD COLUMN source_quote text NOT NULL CHECK (char_length(source_quote) BETWEEN 5 AND 500);
