ALTER TABLE subgen_subscription_inbounds
  ADD COLUMN IF NOT EXISTS peer_id BIGINT NOT NULL DEFAULT 0;

ALTER TABLE subgen_subscription_inbounds
  DROP CONSTRAINT IF EXISTS subgen_subscription_inbounds_pkey;

ALTER TABLE subgen_subscription_inbounds
  ADD PRIMARY KEY (subscription_id, source, inbound_id, peer_id);
