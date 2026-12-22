CREATE TABLE IF NOT EXISTS singbox_wg_peers (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_id         INTEGER NOT NULL REFERENCES singbox_inbounds(id) ON DELETE CASCADE,
  name               TEXT    NOT NULL,
  client_private_key TEXT    NOT NULL,
  client_public_key  TEXT    NOT NULL,
  preshared_key      TEXT    NOT NULL DEFAULT '',
  client_ip          TEXT    NOT NULL,
  reserved           TEXT    NOT NULL DEFAULT '',
  created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (inbound_id, client_ip),
  UNIQUE (inbound_id, client_public_key)
);

CREATE INDEX IF NOT EXISTS singbox_wg_peers_inbound
    ON singbox_wg_peers(inbound_id);
