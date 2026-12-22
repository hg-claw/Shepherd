PRAGMA foreign_keys=OFF;

ALTER TABLE subgen_subscription_inbounds RENAME TO subgen_subscription_inbounds_old;

CREATE TABLE subgen_subscription_inbounds (
  subscription_id INTEGER NOT NULL REFERENCES subgen_subscriptions(id) ON DELETE CASCADE,
  source          TEXT    NOT NULL,
  inbound_id      INTEGER NOT NULL,
  peer_id         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (subscription_id, source, inbound_id, peer_id)
);

INSERT INTO subgen_subscription_inbounds (subscription_id, source, inbound_id, peer_id)
SELECT subscription_id, source, inbound_id, 0
FROM subgen_subscription_inbounds_old;

DROP TABLE subgen_subscription_inbounds_old;

PRAGMA foreign_keys=ON;
