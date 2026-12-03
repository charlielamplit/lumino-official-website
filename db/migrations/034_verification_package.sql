-- What went to the verifier is kept as it was: the deliverable sheets of the signed
-- version are frozen when the verification is opened, so the package can be fetched
-- again after the customer's data moves on. Findings and the evidence index are read
-- from the verified snapshot each time.
ALTER TABLE verification_cases ADD COLUMN package_sheets jsonb;
