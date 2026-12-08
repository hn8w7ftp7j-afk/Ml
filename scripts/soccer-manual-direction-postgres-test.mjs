// Run these statements in a fresh PostgreSQL test database. dblink opens two
// real sessions so a losing write must see the winner after waiting on its lock.
import { SOCCER_MANUAL_DIRECTION_SCHEMA } from '../lib/soccer/manual-record-store.js';

export const statements = [
  'CREATE EXTENSION dblink',
  `CREATE TABLE sports_soccer_manual_records_v1 (
    position_key text PRIMARY KEY, id text UNIQUE, league text, board_date date,
    payload jsonb, recorded_at timestamptz DEFAULT now())`,
  `CREATE FUNCTION record_home(ticket text, fixture text) RETURNS int LANGUAGE SQL AS $$
    WITH saved AS (
      INSERT INTO sports_soccer_manual_records_v1(position_key,id,league,board_date,payload)
      VALUES(ticket,ticket,'ucl','2026-12-09',jsonb_build_object('gameId',fixture,'period','HT',
        'kind','HANDICAP','side','home','status','OPEN','line',ticket)) RETURNING id
    ) SELECT count(*)::int FROM saved $$`,
  "SELECT record_home('legacy-first','soccer:ucl:1'),record_home('legacy-second','soccer:ucl:1')",
  ...SOCCER_MANUAL_DIRECTION_SCHEMA,
  `DO $$ BEGIN
    IF record_home('third-line','soccer:ucl:1')<>0 OR
       (SELECT count(*) FROM sports_soccer_manual_records_v1 WHERE payload->>'status'='OPEN')<>2
      THEN RAISE EXCEPTION 'legacy receipts were altered or a third contract was accepted'; END IF;
  END $$`,
  `SELECT dblink_connect(connection_name,format('dbname=%L port=%s host=%L user=%L',current_database(),
      current_setting('port'),COALESCE(NULLIF(split_part(current_setting('unix_socket_directories'),',',1),''),'127.0.0.1'),current_user))
    FROM unnest(ARRAY['winner','contender']) connection_name`,
  `CREATE FUNCTION check_direction_race(winning_sql text,competing_sql text) RETURNS void LANGUAGE plpgsql AS $$
    DECLARE waiting_pid int; affected int; deadline timestamptz := clock_timestamp()+interval '10 seconds';
    BEGIN
      SELECT pid INTO waiting_pid FROM dblink('contender','SELECT pg_backend_pid()') AS t(pid int);
      PERFORM dblink_exec('winner','BEGIN');
      SELECT n INTO affected FROM dblink('winner',winning_sql) AS result(n int);
      IF affected<>1 THEN RAISE EXCEPTION 'winning statement did not record exactly one side'; END IF;
      PERFORM dblink_send_query('contender',competing_sql);
      WHILE NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=waiting_pid AND locktype='advisory' AND NOT granted) LOOP
        IF clock_timestamp()>deadline THEN RAISE EXCEPTION 'competing write never waited on the direction lock'; END IF;
        PERFORM pg_sleep(0.01);
      END LOOP;
      PERFORM dblink_exec('winner','COMMIT');
      SELECT n INTO affected FROM dblink_get_result('contender') AS result(n int);
      IF affected IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'competing statement created a duplicate'; END IF;
      PERFORM n FROM dblink_get_result('contender') AS drained(n int);
    END $$`,
  `SELECT check_direction_race(
    $q$SELECT record_home('original','soccer:ucl:2')$q$,
    $q$SELECT record_home('alternate','soccer:ucl:2')$q$)`,
  "UPDATE sports_soccer_manual_records_v1 SET payload=payload||'{\"status\":\"CANCELLED\"}' WHERE id='original'",
  `SELECT check_direction_race(
    $q$SELECT record_home('new-line','soccer:ucl:2')$q$,
    $q$WITH restored AS (UPDATE sports_soccer_manual_records_v1 SET payload=payload||'{"status":"OPEN"}'
         WHERE id='original' RETURNING id) SELECT count(*)::int FROM restored$q$)`,
  `DO $$ BEGIN
    IF (SELECT count(*) FROM sports_soccer_manual_records_v1 WHERE payload->>'gameId'='soccer:ucl:2')<>2
       OR (SELECT payload->>'status' FROM sports_soccer_manual_records_v1 WHERE id='original')<>'CANCELLED'
       OR (SELECT payload->>'status' FROM sports_soccer_manual_records_v1 WHERE id='new-line')<>'OPEN'
      THEN RAISE EXCEPTION 'cancelled or original contract was overwritten'; END IF;
  END $$`,
  "SELECT dblink_disconnect('winner'),dblink_disconnect('contender')",
];

if (process.argv.includes('--sql')) console.log(statements.map(sql => sql + ';').join('\n'));
