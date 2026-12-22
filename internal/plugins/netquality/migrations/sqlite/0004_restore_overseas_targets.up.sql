-- 0004_restore_overseas_targets: re-enable built-in overseas anchors that
-- were retired by zstaticcdn-only sync in v0.40.3–v0.40.5 when historical
-- samples existed. Runs once via plugin_migrations so later operator disables
-- are preserved.

UPDATE netquality_targets
   SET enabled = true
 WHERE source = 'builtin'
   AND isp = 'overseas'
   AND host IN (
     '1.1.1.1',
     '9.9.9.9',
     '208.67.222.222',
     '203.80.96.10',
     '210.132.100.101',
     '165.21.83.88'
   );
