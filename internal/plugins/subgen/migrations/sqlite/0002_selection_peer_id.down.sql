PRAGMA foreign_keys=OFF;

ALTER TABLE subgen_subscription_inbounds RENAME TO subgen_subscription_inbounds_old;

CREATE TABLE subgen_subscription_inbounds (
  subscription_id INTEGER NOT NULL REFERENCES subgen_subscriptions(id) ON DELETE CASCADE,
  source          TEXT    NOT NULL,
  inbound_id      INTEGER NOT NULL,
  PRIMARY KEY (subscription_id, source, inbound_id)
);

INSERT OR IGNORE INTO subgen_subscription_inbounds (subscription_id, source, inbound_id)
SELECT subscription_id, source, inbound_id
FROM subgen_subscription_inbounds_old;

DROP TABLE subgen_subscription_inbounds_old;

PRAGMA foreign_keys=ON;
