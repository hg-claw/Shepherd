ALTER TABLE subgen_subscription_inbounds
  DROP CONSTRAINT IF EXISTS subgen_subscription_inbounds_pkey;

ALTER TABLE subgen_subscription_inbounds
  DROP COLUMN IF EXISTS peer_id;

ALTER TABLE subgen_subscription_inbounds
  ADD PRIMARY KEY (subscription_id, source, inbound_id);
