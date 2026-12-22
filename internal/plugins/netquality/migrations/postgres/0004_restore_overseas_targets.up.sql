-- Postgres mirror of 0004_restore_overseas_targets.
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
