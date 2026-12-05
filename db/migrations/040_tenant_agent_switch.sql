-- Whether the Agent reads this enterprise's documents with a model. Set by the Lumino
-- administrator per enterprise; off by default (the server-wide switch still applies).
ALTER TABLE tenants ADD COLUMN agent_enabled boolean NOT NULL DEFAULT false;
