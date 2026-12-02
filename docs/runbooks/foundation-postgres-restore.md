# Foundation PostgreSQL logical backup and restore runbook

Operator procedure for rehearsing a logical backup and restore of the Foundation PostgreSQL database on disposable databases. This complements — and does not replace — the managed backup/PITR control described in `docs/architecture/02-data-and-persistence.md` and `docs/architecture/06-integrations-infrastructure.md` (encrypted backups, RPO 15 minutes / PITR target, RTO 4 hours for core booking, quarterly restore drills).

A `pg_dump` custom-format archive is a consistent snapshot taken at dump start. It proves data portability and lets operators rehearse recovery mechanics; it does **not** prove encryption at rest, point-in-time recovery, or provider snapshot behavior. Do not infer production RPO/RTO from timings measured on a local drill.

## Scope and safety rules

- Run only against a local or disposable PostgreSQL instance, from **Windows PowerShell** at the repository root. The drill creates two new, randomly named scratch databases, restores into the empty target, verifies, then drops both.
- **Fail closed on host.** Before using `DATABASE_URL`, the helper verifies the protocol is `postgres:`/`postgresql:` and the host is a literal loopback address (`127.0.0.0/8` or `::1`, including compressed and IPv4-mapped forms). `localhost` and every other hostname are refused. If it is not, every command exits non-zero — do not run the drill.
- **Bind the drill to one endpoint.** `init` records the validated `host:port` in `state.json`; every later command re-reads `DATABASE_URL` and refuses to run if the endpoint changed, so cleanup cannot drift to a different cluster.
- **Never restore on top of an existing database.** The target must be newly created and empty. `pg_restore` is run without `--clean`; partial restores are discarded by dropping the target.
- **Never modify the configured database.** `DATABASE_URL` is used only as a connection reference (host, port, credentials). All drill traffic targets the scratch databases; scratch URLs are rebuilt from the validated components with the database name swapped and no query string.
- **Reject query strings and fragments.** If `DATABASE_URL` contains `?` or `#`, the helper refuses to run — parameters such as `options` can override session behavior.
- **Isolated libpq environment.** For every `psql`/`pg_dump`/`pg_restore` invocation the helper removes all inherited `PG*` variables, then sets exactly `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` (and `PGCONNECT_TIMEOUT`) for the validated connection. Ambient `PGSERVICE`, `PGSSLMODE`, `PGOPTIONS`, etc. cannot leak in. `-w` is passed so tools never block on a password prompt.
- **Registered cleanup and data access only.** A scratch database is recorded for cleanup only after `CREATE DATABASE` exits successfully *and* a pre-check confirmed the name did not already exist. `migrate`, `smoke`, `worker`, `worker-verify`, `query`, `dump`, and `restore` refuse any `src`/`dst` name that is not in that registry, and `dropdb`/`cleanup` re-check both the `ecdrill_(src|dst)_[0-9a-f]{8}` name shape and registration inside the drop path — a failed `CREATE` can never cause a `DROP` of a colliding database this drill did not create.
- The configured database (`eventcompanion` in the verified drill) is never read or written beyond normal connections.

## Prerequisites

- Windows PowerShell (5.1 or `pwsh`), PostgreSQL client tools `psql`, `pg_dump`, `pg_restore` on `PATH`, version equal to or newer than the server. Verified with pg tools 19.0 against server 19.0.
- Node.js matching `.node-version` (24.21.0 verified) and a built `dist/` (`npm run build`).
- `.env` with `DATABASE_URL` pointing at the loopback development database. The helper reads `DATABASE_URL` from the environment or `.env` itself on every invocation — nothing is sourced into the shell and no password is written to disk or echoed.
- Least privilege: `pg_dump` needs read access to the source schema; `CREATE`/`DROP DATABASE` and `CREATE EXTENSION` (the schema uses `pg_trgm`) need sufficient privilege — the local drill used the `postgres` superuser. In any shared environment use a dedicated backup role with explicit grants instead of a superuser.

## Credential handling

Never echo `DATABASE_URL`, passwords, or `.pgpass` contents into logs, tickets, or documentation. The procedure below does **not** use `eval`, does **not** source `.env` as shell, and does **not** place the password on a command line. The generated `drill-env.mjs` helper reads `DATABASE_URL` from the environment or `.env` in Node, validates the URL, and passes credentials to child processes through the environment only. Prefer this over `~/.pgpass`; if `DATABASE_URL` carries no password the helper simply omits `PGPASSWORD` and libpq falls back to `.pgpass`/the default password file as usual.

## Procedure

All required blocks run in the same PowerShell session, from the repository root.

### 0. Create a private scratch directory, install the helper, and initialize

```powershell
# Private random temp directory (OS temp, per-user, cryptographically random name).
$DRILL = node -e "console.log(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'ec-restore-drill-')))"

# Write the drill helper into it. The here-string is literal: no interpolation,
# no eval, and the JS contains no secrets — it re-reads DATABASE_URL on every invocation.
$helper = @'
// drill-env.mjs — helper for the foundation PostgreSQL restore drill.
// Source of truth: docs/runbooks/foundation-postgres-restore.md
// Run from the repository root: node <scratch-dir>\drill-env.mjs <command>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(DIR, 'state.json');
const SPAWN_TIMEOUT_MS = 20 * 60 * 1000;
const WORKER_VERIFY_TIMEOUT_MS = 30_000;
const SCRATCH_DB = /^ecdrill_(src|dst)_[0-9a-f]{8}$/;
const [,, COMMAND, ...ARGS] = process.argv;

function fail(message) {
  console.error(`drill-env: ${message}`);
  process.exit(1);
}

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.resolve('.env');
  if (!fs.existsSync(envPath)) {
    fail('DATABASE_URL is not set and .env was not found in the current directory');
  }
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || match[1] !== 'DATABASE_URL') continue;
    let value = match[2].trim();
    if (value.startsWith('#')) continue;
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    return value;
  }
  fail('DATABASE_URL not found in .env');
}

function ipv6ToGroups(host) {
  let h = host.toLowerCase();
  const embeddedV4 = h.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (embeddedV4 && h.includes(':')) {
    const octets = embeddedV4[1].split('.').map(Number);
    if (octets.some((n) => n > 255)) return null;
    h = `${h.slice(0, h.length - embeddedV4[1].length)}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const parse = (s) => (s === '' ? [] : s.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if (head.concat(tail).some(Number.isNaN)) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array(missing).fill(0), ...tail];
}

function isLoopbackHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
    const octets = h.split('.').map(Number);
    return octets.every((n) => n <= 255) && octets[0] === 127;
  }
  const groups = ipv6ToGroups(h);
  if (!groups) return false;
  if (groups.slice(0, 5).every((x) => x === 0) && groups[5] === 0xffff) {
    return (groups[6] >> 8) === 127;
  }
  return groups.slice(0, 7).every((x) => x === 0) && groups[7] === 1;
}

function loadProfile() {
  let u;
  try {
    u = new URL(loadDatabaseUrl());
  } catch {
    fail('DATABASE_URL is not a valid URL');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    fail(`refusing DATABASE_URL protocol "${u.protocol || '(none)'}"; expected postgres: or postgresql:`);
  }
  if (u.search || u.hash) {
    fail('refusing DATABASE_URL with a query string or fragment; resolve it before running the drill');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || !isLoopbackHost(host)) {
    fail(`refusing non-loopback DATABASE_URL host: ${host || '(empty)'}`);
  }
  const port = u.port === '' ? 5432 : Number(u.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`invalid port in DATABASE_URL: ${u.port}`);
  }
  const database = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
  if (database.includes('/') || database.includes('\\')) {
    fail('DATABASE_URL database name is not a plain database name');
  }
  let user;
  let password;
  try {
    user = decodeURIComponent(u.username);
    password = decodeURIComponent(u.password);
  } catch {
    fail('DATABASE_URL credentials are not valid percent-encoding');
  }
  return { url: u, host, port, endpoint: `${host}:${port}`, user, password };
}

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('PG')) delete env[key];
  }
  return env;
}

function libpqEnv(profile) {
  const env = cleanEnv();
  env.PGHOST = profile.host;
  env.PGPORT = String(profile.port);
  if (profile.user !== '') env.PGUSER = profile.user;
  if (profile.password !== '') env.PGPASSWORD = profile.password;
  env.PGCONNECT_TIMEOUT = '10';
  return env;
}

function scratchUrl(profile, dbName) {
  const u = new URL(profile.url.href);
  u.pathname = `/${dbName}`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

function appEnv(profile, dbName) {
  const env = cleanEnv();
  env.DATABASE_URL = scratchUrl(profile, dbName);
  env.DB_POOL_SIZE = '2';
  delete env.WORKER_METRICS_PORT;
  return env;
}

function spawnChecked(file, args, env, label, timeout = SPAWN_TIMEOUT_MS) {
  const result = spawnSync(file, args, { env, stdio: 'inherit', timeout });
  if (result.error) fail(`${label}: ${file} failed to run: ${result.error.message}`);
  if (result.status !== 0) fail(`${label}: ${file} exited with status ${result.status}`);
}

function spawnCapture(file, args, env) {
  const result = spawnSync(file, args, { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: SPAWN_TIMEOUT_MS });
  if (result.error || result.status !== 0) return null;
  return result.stdout.toString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function psqlArgs(db, sql, { tuplesOnly = false } = {}) {
  const args = ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-d', db];
  if (tuplesOnly) args.push('-tA');
  args.push('-c', sql);
  return args;
}

let cachedAdminDb;
function adminDb(profile) {
  if (cachedAdminDb) return cachedAdminDb;
  for (const candidate of ['postgres', 'template1']) {
    if (spawnCapture('psql', psqlArgs(candidate, 'SELECT 1'), libpqEnv(profile)) !== null) {
      cachedAdminDb = candidate;
      return candidate;
    }
  }
  fail('cannot reach a maintenance database (tried postgres and template1)');
}

function databaseExists(profile, admin, name) {
  const out = spawnCapture(
    'psql',
    psqlArgs(admin, `SELECT 1 FROM pg_database WHERE datname = '${name.replace(/'/g, "''")}'`, { tuplesOnly: true }),
    libpqEnv(profile),
  );
  return out !== null && out.trim() === '1';
}

function pendingProbeCount(profile, dbName) {
  const out = spawnCapture(
    'psql',
    psqlArgs(dbName, "SELECT count(*) FROM platform_outbox WHERE event_type = 'foundation.probe.requested.v1' AND processed_at IS NULL", { tuplesOnly: true }),
    libpqEnv(profile),
  );
  if (out === null) return null;
  const count = Number(out.trim());
  return Number.isInteger(count) && count >= 0 ? count : null;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  child.kill();
  let deadline = Date.now() + 5_000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await sleep(50);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    deadline = Date.now() + 5_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await sleep(50);
  }
  return child.exitCode !== null || child.signalCode !== null;
}

async function workerVerify(profile, dbName) {
  const workerPath = path.resolve('dist', 'worker.js');
  if (!fs.existsSync(workerPath)) fail('dist/worker.js not found; run npm run build from the repository root');
  const initial = pendingProbeCount(profile, dbName);
  if (initial === null) fail(`cannot query pending probes in ${dbName}; apply migrations first`);
  if (initial === 0) fail(`no pending probe in ${dbName}; run smoke for this drill database first`);
  const child = spawn(process.execPath, [workerPath], { env: appEnv(profile, dbName), stdio: 'inherit' });
  let workerError = null;
  child.once('error', (error) => { workerError = error; });
  const deadline = Date.now() + WORKER_VERIFY_TIMEOUT_MS;
  let completed = false;
  let failure = null;
  try {
    while (Date.now() < deadline) {
      await sleep(250);
      const remaining = pendingProbeCount(profile, dbName);
      if (remaining === null) {
        failure = `lost the ability to query ${dbName} while the worker was running`;
        break;
      }
      if (remaining === 0) {
        completed = true;
        break;
      }
      if (workerError) {
        failure = `worker failed to start: ${workerError.message}`;
        break;
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        failure = `worker exited before processing the pending probe (status ${child.exitCode ?? child.signalCode})`;
        break;
      }
    }
  } finally {
    if (!completed) await stopChild(child);
  }
  if (failure) fail(failure);
  if (!completed) fail(`worker did not process the pending probe within ${WORKER_VERIFY_TIMEOUT_MS / 1000}s`);
  if (!await stopChild(child)) fail('worker did not stop cleanly; do not clean up until it exits');
  console.log(`worker processed ${initial} pending probe(s) in ${dbName}`);
}

function loadState() {
  if (!fs.existsSync(STATE_PATH)) fail('no drill state found; run `init` first');
  let state;
  try {
    state = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    fail('drill state is not valid JSON; start a new drill directory');
  }
  const invalid = () => fail('drill state is invalid; start a new drill directory');
  if (!state || typeof state !== 'object') invalid();
  if (!/^[0-9a-f]{8}$/.test(state.suffix) ||
      state.src !== `ecdrill_src_${state.suffix}` ||
      state.dst !== `ecdrill_dst_${state.suffix}` ||
      typeof state.endpoint !== 'string' ||
      !Array.isArray(state.created) ||
      state.created.some((name) => !SCRATCH_DB.test(name))) {
    invalid();
  }
  if (state.archive !== path.join(DIR, `dump-${state.suffix}.dump`)) invalid();
  return state;
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function assertEndpoint(state, profile) {
  if (state.endpoint !== profile.endpoint) {
    fail(`DATABASE_URL endpoint changed since init (${state.endpoint} -> ${profile.endpoint}); start a new drill`);
  }
}

function registeredDb(state, token) {
  if (token !== 'src' && token !== 'dst') fail(`unknown database "${token || ''}"; use src or dst`);
  const name = state[token];
  if (!SCRATCH_DB.test(name) || !state.created.includes(name)) {
    fail(`${token} is not registered as created by this drill`);
  }
  return name;
}

function dropRegistered(state, profile, name) {
  if (!SCRATCH_DB.test(name)) fail(`refusing to drop non-scratch name: ${name}`);
  if (!state.created.includes(name)) fail(`refusing to drop "${name}": not registered as created by this drill`);
  const admin = adminDb(profile);
  spawnChecked(
    'psql',
    ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-d', admin, '-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`],
    libpqEnv(profile),
    `DROP DATABASE ${name}`,
  );
  state.created = state.created.filter((n) => n !== name);
  saveState(state);
  console.log(`dropped ${name}`);
}

if (COMMAND === 'init') {
  if (fs.existsSync(STATE_PATH)) fail('drill state already exists; run cleanup or choose a new scratch directory');
  const profile = loadProfile();
  const suffix = crypto.randomBytes(4).toString('hex');
  const state = {
    endpoint: profile.endpoint,
    suffix,
    src: `ecdrill_src_${suffix}`,
    dst: `ecdrill_dst_${suffix}`,
    archive: path.join(DIR, `dump-${suffix}.dump`),
    created: [],
  };
  saveState(state);
  console.log(JSON.stringify({ dir: DIR, endpoint: profile.endpoint, src: state.src, dst: state.dst, archive: state.archive }));
  process.exit(0);
}

const state = loadState();
const profile = loadProfile();
assertEndpoint(state, profile);

switch (COMMAND) {
  case 'createdb': {
    const which = ARGS[0];
    const name = which === 'src' ? state.src : which === 'dst' ? state.dst : null;
    if (!name) fail('usage: createdb <src|dst>');
    if (!/^[a-z0-9_]+$/i.test(name)) fail(`refusing unsafe database name: ${name}`);
    if (state.created.includes(name)) fail(`${name} is already registered as created by this drill`);
    const admin = adminDb(profile);
    if (databaseExists(profile, admin, name)) {
      fail(`${name} already exists on the server; refusing to claim or drop a database this drill did not create`);
    }
    spawnChecked(
      'psql',
      ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-d', admin, '-c', `CREATE DATABASE "${name}"`],
      libpqEnv(profile),
      `CREATE DATABASE ${name}`,
    );
    state.created.push(name);
    saveState(state);
    console.log(`created ${name}`);
    break;
  }
  case 'dropdb': {
    dropRegistered(state, profile, registeredDb(state, ARGS[0]));
    break;
  }
  case 'cleanup': {
    for (const name of [...state.created]) dropRegistered(state, profile, name);
    console.log('cleanup complete');
    break;
  }
  case 'migrate':
  case 'smoke':
  case 'worker': {
    const dbName = registeredDb(state, ARGS[0]);
    const script = { migrate: 'migrate.js', smoke: 'smoke.js', worker: 'worker.js' }[COMMAND];
    spawnChecked(process.execPath, [path.join('dist', script)], appEnv(profile, dbName), COMMAND);
    break;
  }
  case 'worker-verify': {
    await workerVerify(profile, registeredDb(state, ARGS[0]));
    break;
  }
  case 'dump': {
    if (ARGS.length) fail('usage: dump');
    spawnChecked('pg_dump', ['-w', '-Fc', '-f', state.archive, '-d', registeredDb(state, 'src')], libpqEnv(profile), 'pg_dump');
    console.log(`wrote ${state.archive}`);
    break;
  }
  case 'restore': {
    if (ARGS.length) fail('usage: restore');
    spawnChecked('pg_restore', ['-w', '--exit-on-error', '-d', registeredDb(state, 'dst'), state.archive], libpqEnv(profile), 'pg_restore');
    break;
  }
  case 'query': {
    const dbName = registeredDb(state, ARGS[0]);
    const sql = ARGS.slice(1).join(' ');
    if (!sql) fail('usage: query <src|dst> <sql>');
    spawnChecked('psql', psqlArgs(dbName, sql), libpqEnv(profile), 'psql');
    break;
  }
  case 'verify-clean': {
    const admin = adminDb(profile);
    const out = spawnCapture(
      'psql',
      psqlArgs(admin, "SELECT datname FROM pg_database WHERE datname ~ '^ecdrill_' ORDER BY datname", { tuplesOnly: true }),
      libpqEnv(profile),
    );
    if (out === null) fail('verify-clean: psql query failed');
    const rows = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (rows.length > 0) {
      console.error(`leftover scratch databases:\n${rows.join('\n')}`);
      process.exit(1);
    }
    console.log('no ecdrill_* databases remain');
    break;
  }
  default:
    fail(`unknown command "${COMMAND || ''}"; see docs/runbooks/foundation-postgres-restore.md`);
}
'@
[System.IO.File]::WriteAllText((Join-Path $DRILL 'drill-env.mjs'), $helper, [System.Text.UTF8Encoding]::new($false))

# Validate DATABASE_URL and generate the scratch database names. Fails closed
# on non-PostgreSQL protocol, non-loopback host, or query/fragment.
$INFO = node (Join-Path $DRILL 'drill-env.mjs') init | ConvertFrom-Json
$INFO
```

`init` prints the scratch directory, the validated endpoint (`host:port`), the two database names (`ecdrill_src_<suffix>`, `ecdrill_dst_<suffix>`), and the archive path. The helper re-validates `DATABASE_URL` on every subsequent command and refuses the command if the endpoint differs from the one recorded at `init`, so nothing sensitive is stored in `$DRILL` except `state.json` (endpoint, names, and paths only — no credentials).

### 1. Create the two scratch databases

```powershell
node (Join-Path $DRILL 'drill-env.mjs') createdb src   # adjust admin db fallback: helper tries postgres, then template1
node (Join-Path $DRILL 'drill-env.mjs') createdb dst
```

Each command refuses if the name already exists on the server, runs `CREATE DATABASE`, and only then records the name in `state.json` for cleanup. If `CREATE` fails, the name is never registered and no `DROP` will target it.

### 2. Migrate the source

```powershell
node (Join-Path $DRILL 'drill-env.mjs') migrate src
```

Expect one result per migration file (12 at the time of the verified drill).

### 3. Seed the pending probe fixture

Minimum viable fixture is one pending diagnostic probe:

```powershell
node (Join-Path $DRILL 'drill-env.mjs') smoke src    # smoke:enqueue
```

The helper intentionally has no arbitrary `exec` command. For this drill, the pending probe above is the required fixture; richer workspace fixtures belong to a separate seeded-database rehearsal, not this helper.

Leave at least one probe **unprocessed** — do not start the worker against the source.

### 4. Dump the source

```powershell
node (Join-Path $DRILL 'drill-env.mjs') dump
```

Writes a custom-format (`-Fc`) archive to `$DRILL\dump-<suffix>.dump`, connecting to `src` with the isolated libpq environment.

### 5. Restore into the empty target

```powershell
node (Join-Path $DRILL 'drill-env.mjs') restore
```

`pg_restore --exit-on-error -d <dst>` against the empty scratch target; no `--clean`.

### 6. Verify the restored copy

```powershell
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT count(*) FROM kysely_migration"    # expect all applied migrations
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT id, processed_at FROM foundation_probe ORDER BY created_at"
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT id, event_type, attempts, processed_at FROM platform_outbox ORDER BY created_at"
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT count(*) FROM organisations"
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT id, status, revision FROM events"
```

Confirm the migration history and probe/outbox rows were restored, and that the probe/outbox rows are still pending (`processed_at IS NULL`). The organisation/event queries are schema spot checks for this minimal fixture and are expected to return no rows. Quote SQL with single-quoted PowerShell strings if it contains double quotes.

### 7. Prove the migrator is a no-op on the restored copy

```powershell
node (Join-Path $DRILL 'drill-env.mjs') migrate dst
# Expect: Database is up to date.
```

### 8. Prove worker recovery

Run the single-process check from the same PowerShell window. It requires a pending probe, starts `dist/worker.js` against `dst` only, polls until the probe is processed, then stops the worker:

```powershell
node (Join-Path $DRILL 'drill-env.mjs') worker-verify dst
# Expect: worker processed 1 pending probe(s) in ecdrill_dst_<suffix>
```

For manual debugging only, a second PowerShell window does **not** inherit `$DRILL`. Set it explicitly to the scratch directory printed by `init`, then run the worker there and stop it with Ctrl+C after the probe is processed:

```powershell
$DRILL = '<scratch directory printed by init>'
node (Join-Path $DRILL 'drill-env.mjs') worker dst
```

Back in the first window, confirm the processed state:

```powershell
node (Join-Path $DRILL 'drill-env.mjs') query dst "SELECT p.processed_at, o.processed_at, o.attempts FROM foundation_probe p JOIN platform_outbox o ON o.probe_id = p.id"
```

### 9. Clean up

```powershell
node (Join-Path $DRILL 'drill-env.mjs') cleanup        # drops ONLY the databases registered as created by this run
node (Join-Path $DRILL 'drill-env.mjs') verify-clean   # expect: no ecdrill_* databases remain
Remove-Item -LiteralPath $DRILL -Recurse -Force        # deletes state.json and the dump archive
```

`cleanup` iterates the `created` registry in `state.json`; `dropdb <src|dst>` is also available for individual drops and applies the same checks. Do not delete `$DRILL` until `cleanup` and `verify-clean` have both succeeded — `state.json` is the cleanup registry. Ensure the API/worker are not pointed at the scratch databases first — `WITH (FORCE)` terminates remaining connections.

## Partial failure and recovery

- **Validation fails at `init` or any command:** the helper exits non-zero before touching the database — wrong protocol, non-literal-loopback host (including `localhost`), query/fragment in `DATABASE_URL`, or a `host:port` endpoint that differs from `state.json`. Fix `.env` and re-run `init` in a fresh scratch directory.
- **A data command reports the database is not registered:** run the matching `createdb <src|dst>` first, or treat the drill state as untrusted and start over. `migrate`, `smoke`, `worker`, `worker-verify`, `query`, `dump`, and `restore` never target an unregistered name.
- **`CREATE DATABASE` fails or the name already exists:** the helper refuses and nothing is registered for cleanup — it will never `DROP` a database it did not create. Check for name collisions and privileges; re-run `init` for a new suffix.
- **Migration or seed fails on the source:** fix the cause, or run `dropdb src`, then `createdb src` and restart from step 2. The configured database is unaffected.
- **`pg_dump` fails or the archive is suspect:** delete the archive (`Remove-Item (Join-Path $DRILL 'dump-*.dump')`), re-run `dump`. Do not restore a partial archive.
- **`pg_restore` fails mid-restore:** the target is partial — `dropdb dst`, `createdb dst`, and retry `restore`. `--exit-on-error` stops at the first error; check stderr for missing extensions, roles, or tablespaces.
- **Verification finds missing rows:** do not proceed; the backup is not proven. Re-dump and re-restore before drawing conclusions.
- **`worker-verify` times out or the worker exits early:** check the worker output for `Worker transaction failed.`, confirm `dist/worker.js` was built, and inspect `platform_outbox` lease/attempt columns before re-running. For manual runs, confirm the second window used the same `$DRILL` path.
- **Cleanup incomplete:** `cleanup` only drops names in the `created` registry after re-checking the `ecdrill_(src|dst)_[0-9a-f]{8}` shape inside the drop path. `verify-clean` lists any leftover `ecdrill_*` databases and exits non-zero if any remain; investigate manually — never drop databases you did not create.

## Backup and deployment caveats

- **Consistency:** `pg_dump` takes a consistent snapshot at dump start inside a transaction. Writes committed after that point are not in the archive — this is a snapshot, not PITR.
- **Encryption:** the drill archive is an unencrypted file in a private temporary directory and is deleted during cleanup. Production backups must be encrypted and access-controlled per the architecture; treat any dump as sensitive data.
- **Roles and ownership:** dumps do not carry cluster roles, tablespaces, or per-database settings. Restores into a different cluster may need `--no-owner --no-privileges` or pre-provisioned roles. The schema creates the `pg_trgm` extension, so the restoring role needs permission to create extensions.
- **Scale:** `-Fc` is single-threaded. For large databases use directory format (`-Fd`) with `pg_restore -j N` and measure on representative hardware before quoting recovery times.
- **Version skew:** keep client tools at the same major version as the server where possible; `pg_dump` must be at least the server version for the features used.
- **What this does not cover:** provider webhook replay, payment/transfer reconciliation, notification/search rebuild, and worker restart sequencing are governed by `docs/architecture/09-eventos-launch-contracts.md` (finance and recovery). A logical restore drill does not satisfy those gates.

## Verified drill record — 2026-11-21

Executed on the local development PostgreSQL instance (`127.0.0.1:5432`, database `eventcompanion` used only as a connection reference; configured database untouched). This record was produced with the earlier manual procedure and remains the verified evidence for the representative workspace fixture. The current helper's safety revision was separately re-verified on 2026-11-22 with the minimal pending-probe fixture (see below).

| Item | Value |
| --- | --- |
| pg_dump / pg_restore / psql | 19.0 (`C:\Program Files\PostgreSQL\19\bin`) |
| Server | PostgreSQL 19.0 |
| Node | v24.21.0 |
| Scratch databases | `ecdrill_src_d31ae57f`, `ecdrill_dst_d31ae57f` (created, verified, dropped) |
| Source migration | 12 migrations applied via `dist/migrate.js` |
| Fixture | organisation + owner membership + audit rows, one published event with revision history and search projection, one pending probe |
| Archive | custom format (`-Fc`), 44,690 bytes, deleted after verification |

Timings (single run, small fixture — indicative only, not an SLO):

| Step | Elapsed |
| --- | --- |
| Create scratch databases | ~1.0 s |
| Apply 12 migrations to source | ~2.6 s |
| Seed fixture | ~0.2 s |
| `pg_dump -Fc` | ~0.4 s |
| `pg_restore --exit-on-error` | ~0.5 s |
| Migrator no-op on restored copy | ~1.5 s (reported `Database is up to date.`) |
| Worker claim + probe completion | ~2.1 s |

Verified results: `kysely_migration` held all 12 rows after restore; the organisation, published event, and search document were present; the probe and outbox rows were pending before restore (`processed_at IS NULL`, `attempts = 0`) and were completed by the worker after restore; rerunning the migrator on the restored copy was a no-op. Cleanup confirmed: both scratch databases dropped and no `ecdrill_*` databases remain.

### Helper safety revision re-verification — 2026-11-22

The literal-loopback, endpoint-bound, registered-only helper above was re-verified end-to-end against the same local PostgreSQL 19.0 instance with the minimal pending-probe fixture: scratch databases `ecdrill_src_9bfe4214` and `ecdrill_dst_9bfe4214`, 12 migrations, `pg_dump -Fc`, `pg_restore --exit-on-error`, migrator no-op on the restored copy, and `worker-verify dst` reporting `worker processed 1 pending probe(s)`. `cleanup` dropped both scratch databases and `verify-clean` reported no `ecdrill_*` databases remain.

Negative checks run in the same revision: `localhost` was refused as a non-literal-loopback host; a `DATABASE_URL` endpoint changed to `127.0.0.2` after `init` was refused; unregistered `migrate`, `dump`, and `dropdb` were refused; `query postgres` was refused; and a pre-existing `ecdrill_src_*` name collision was refused without registering a drop target.

### Migration 014 re-verification — 2026-11-23

The embedded helper applied all 14 migrations and seeded one pending probe in a new local source database. The restored copy contained 14 migration records and the invitation cleanup function. The migrator reported `Database is up to date.` and the worker processed the probe. The helper dropped both scratch databases, verified no `ecdrill_*` databases remained, and the temporary archive was removed.
