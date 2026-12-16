#!/usr/bin/env node
/**
 * Backup/restore rehearsal.
 *
 * Proves the disaster-recovery path end to end, without touching any real
 * database: starts a throwaway Postgres 16 container, seeds a table with the
 * awkward data types (jsonb, bytea, unicode, NULLs), runs the real
 * `ops/backup.sh` against it, deletes the data, runs the real `ops/restore.sh`,
 * and compares a content fingerprint before and after.
 *
 * Everything — database and scripts — runs inside containers, so the drill
 * behaves the same on Windows, macOS and the GitHub runner, and needs no local
 * psql/pg_dump install. Docker must be running.
 *
 *   node scripts/backup-drill.mjs [--keep]
 *
 * --keep leaves the archived dump and the containers behind for inspection.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = process.argv.includes('--keep');
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN_ID = `base-template-drill-${Date.now().toString(36)}`;
const NET = RUN_ID;
const PG = `${RUN_ID}-pg`;
const PG_IMAGE = 'postgres:16-alpine';
const USER = 'auth';
const DB = 'auth_template';
const DRILL_URL = `postgres://${USER}:${USER}@${PG}:5432/${DB}`;
const ROWS = 2000;

const log = (msg) => console.log(`[drill] ${msg}`);

function docker(args, opts = {}) {
  return execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });
}

function psql(sql) {
  return docker(['exec', PG, 'psql', '-U', USER, '-d', DB, '-v', 'ON_ERROR_STOP=1', '-tAc', sql]).trim();
}

/** Same query on both sides: md5 over the ordered hashes of every row. */
function fingerprint() {
  return psql(`
    select 'sum_users=' || (select count(*) from drill_users)
        || '|sum_orders=' || (select count(*) from drill_orders)
        || '|h_users=' || coalesce(
             (select md5(string_agg(h, '' order by h)) from (select md5(t::text) h from drill_users t) s), '-')
        || '|h_orders=' || coalesce(
             (select md5(string_agg(h, '' order by h)) from (select md5(t::text) h from drill_orders t) s), '-');
  `);
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

const SEED_SQL = `
create extension if not exists pgcrypto;
create table drill_users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  display_name text,
  balance numeric(12,2) not null default 0,
  profile jsonb not null default '{}'::jsonb,
  avatar bytea,
  created_at timestamptz not null default now()
);
create table drill_orders (
  id bigserial primary key,
  user_id uuid not null references drill_users(id),
  amount_cents integer not null,
  status text not null check (status in ('pending','paid','refunded')),
  note text
);
insert into drill_users (email, display_name, balance, profile, avatar)
select
  'user' || i || '@drill.test',
  case when i % 97 = 0 then null else 'Ünïcode ✓ ' || i end,
  (i * 1.25)::numeric(12,2),
  jsonb_build_object('plan', case when i % 3 = 0 then 'pro' else 'free' end, 'i', i),
  decode(md5(i::text), 'hex')
from generate_series(1, ${ROWS}) i;
insert into drill_orders (user_id, amount_cents, status, note)
select u.id, (u.n * 137) % 500000,
       (array['pending','paid','refunded'])[1 + (u.n % 3)],
       case when u.n % 11 = 0 then E'tab\there\nnewline' else null end
from (select id, row_number() over (order by created_at, id) n from drill_users) u;
analyze;
`;

/**
 * The official image runs a temporary server for init scripts and shuts it down
 * again, so `pg_isready` can succeed against a database that is about to stop.
 * Require two successful queries a second apart instead.
 */
function waitForPostgres() {
  const deadline = Date.now() + 90_000;
  const sleep = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  const up = () => {
    try {
      return psql('select 1') === '1';
    } catch {
      return false;
    }
  };
  for (;;) {
    if (up()) {
      sleep();
      if (up()) return;
    }
    if (Date.now() > deadline) throw new Error('Postgres did not become ready within 90s');
    sleep();
  }
}

function cleanup() {
  if (KEEP) {
    log(`keeping containers ${PG} and network ${NET}`);
    return;
  }
  for (const cmd of [
    ['rm', '-f', PG],
    ['network', 'rm', NET],
  ]) {
    try {
      docker(cmd);
    } catch {
      // already gone
    }
  }
}

let work;
try {
  try {
    docker(['version', '--format', '{{.Server.Version}}']);
  } catch {
    throw new Error('Docker is not available: start Docker Desktop and re-run');
  }

  work = mkdtempSync(join(tmpdir(), 'base-template-drill-'));
  const backups = join(work, 'backups');
  mkdirSync(backups);

  log(`creating network and ${PG_IMAGE}`);
  docker(['network', 'create', NET]);
  docker([
    'run', '-d', '--name', PG, '--network', NET,
    '-e', `POSTGRES_USER=${USER}`,
    '-e', `POSTGRES_PASSWORD=${USER}`,
    '-e', `POSTGRES_DB=${DB}`,
    PG_IMAGE,
  ]);
  waitForPostgres();

  log(`seeding ${ROWS} users + orders`);
  docker(['exec', '-i', PG, 'psql', '-U', USER, '-d', DB, '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    input: SEED_SQL,
  });

  const before = fingerprint();
  log(`fingerprint before: ${before}`);

  log('running ops/backup.sh (real script, containerised)');
  docker([
    'run', '--rm', '--network', NET,
    '-v', `${REPO}:/repo:ro`,
    '-v', `${backups}:/out`,
    '-e', `DATABASE_URL=${DRILL_URL}`,
    '-e', 'BACKUP_DIR=/out',
    '-e', 'REQUIRE_UPLOAD=0',
    PG_IMAGE,
    'bash', '/repo/ops/backup.sh', '--no-upload',
  ]);

  const dumps = readdirSync(backups).filter((f) => f.endsWith('.dump'));
  if (dumps.length !== 1) throw new Error(`expected exactly one archive, found ${dumps.length}`);
  const dump = dumps[0];
  const sumLine = readFileSync(join(backups, `${dump}.sha256`), 'utf8').trim();
  const expected = sumLine.split(/\s+/)[0];
  const actual = sha256(join(backups, dump));
  if (expected !== actual) throw new Error(`sha256 sidecar mismatch for ${dump}`);
  log(`archive ${dump} (${readFileSync(join(backups, dump)).length} bytes) checksum verified`);

  log('destroying schema public to simulate data loss');
  psql('drop schema public cascade; create schema public;');
  const afterLoss = psql("select count(*) from information_schema.tables where table_schema='public'");
  if (afterLoss !== '0') throw new Error('data loss simulation failed');

  log('running ops/restore.sh (real script, containerised)');
  docker([
    'run', '--rm', '--network', NET,
    '-v', `${REPO}:/repo:ro`,
    '-v', `${backups}:/out`,
    '-e', `RESTORE_DATABASE_URL=${DRILL_URL}`,
    '-e', `DATABASE_URL=${DRILL_URL}`,
    PG_IMAGE,
    'bash', '/repo/ops/restore.sh', '--file', `/out/${dump}`, '--yes', '--force',
  ]);

  const after = fingerprint();
  log(`fingerprint after:  ${after}`);
  if (before !== after) throw new Error('restored data does not match the source');
  if (!after.includes(`sum_users=${ROWS}`)) throw new Error('row count mismatch after restore');
  if (!after.includes(`sum_orders=${ROWS}`)) throw new Error('order rows missing after restore');

  // The guard must refuse a populated target without --force; this is the
  // control that stops a typo from wiping production.
  let refused = false;
  try {
    docker([
      'run', '--rm', '--network', NET,
      '-v', `${REPO}:/repo:ro`,
      '-v', `${backups}:/out`,
      '-e', `RESTORE_DATABASE_URL=${DRILL_URL}`,
      PG_IMAGE,
      'bash', '/repo/ops/restore.sh', '--file', `/out/${dump}`, '--yes',
    ]);
  } catch (err) {
    refused = /refusing without --force/.test(String(err.stderr ?? err.stdout ?? err.message));
  }
  if (!refused) throw new Error('restore guard did not refuse a populated target');
  log('guard verified: restore without --force refuses a populated database');

  log('PASS — backup and restore round-trip is byte-identical');
} catch (err) {
  console.error(`[drill] FAIL: ${err.message}`);
  cleanup();
  if (work) rmSync(work, { recursive: true, force: true });
  process.exit(1);
}

cleanup();
if (work) rmSync(work, { recursive: true, force: true });
