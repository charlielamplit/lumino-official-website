-- Real documents arrive as PDF, spreadsheets and pictures. Format says nothing about
-- safety: every original still waits for the malware scan.
ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_media_type_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_media_type_check CHECK (media_type IN
  ('text/plain; charset=utf-8', 'text/csv; charset=utf-8', 'application/pdf',
   'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/jpeg', 'image/png'));
ALTER TABLE portal_evidence DROP CONSTRAINT portal_evidence_byte_length_check;
ALTER TABLE portal_evidence ADD CONSTRAINT portal_evidence_byte_length_check CHECK (byte_length BETWEEN 1 AND 3145728);
