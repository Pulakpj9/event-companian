#!/usr/bin/env bash
set -euo pipefail

# Runs only on the Linux backend CI runner with its disposable PostgreSQL service.
image="${CONTAINER_IMAGE:?Set the CI image tag}"
postgres="${CONTAINER_POSTGRES_ID:?Set the CI PostgreSQL service container ID}"
db_port="${CONTAINER_DB_PORT:?Set the published PostgreSQL service port}"
db_user="${CONTAINER_DB_USER:?Set the CI PostgreSQL user}"
db_password="${CONTAINER_DB_PASSWORD:?Set the CI PostgreSQL password}"
db_name="companion_container_$$"
api_port=3017
invitation_metrics_port=3018
# Use an unused gateway port. The disposable database contains no invitation
# delivery work, so the worker only exercises startup and its idle path.
invitation_gateway_port=3019
# Synthetic CI-only key for the disposable database, never a real credential.
invitation_key='MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY='
api="companion-ci-api-$$"
worker="companion-ci-worker-$$"
invitation="companion-ci-invitation-$$"
migrate="companion-ci-migrate-$$"
enqueue="companion-ci-enqueue-$$"

export DATABASE_URL="postgresql://${db_user}:${db_password}@127.0.0.1:${db_port}/${db_name}"
export API_BASE="http://127.0.0.1:${api_port}"

for port in "$api_port" "$invitation_metrics_port" "$invitation_gateway_port"; do
  if ! node -e '
    const server = require("node:net").createServer();
    server.once("error", error => {
      console.error(`Cannot bind container smoke port ${process.argv[1]} on loopback (${error.code}).`);
      process.exitCode = 1;
    });
    server.listen(Number(process.argv[1]), "127.0.0.1", () => server.close());
  ' "$port"; then
    exit 1
  fi
done

cleanup() {
  local result=$?
  if [[ "$result" != 0 ]]; then
    for container in "$api" "$worker" "$invitation"; do
      docker logs --tail 100 "$container" >&2 || true
    done
  fi
  docker rm -f "$api" "$worker" "$invitation" "$migrate" "$enqueue" >/dev/null 2>&1 || true
}
trap cleanup EXIT

query() {
  docker exec --env "PGPASSWORD=$db_password" --env PGCONNECT_TIMEOUT=3 \
    --env 'PGOPTIONS=-c statement_timeout=5000' "$postgres" \
    psql -X -h 127.0.0.1 -U "$db_user" -At -v ON_ERROR_STOP=1 "$@"
}

wait_for() {
  local label="$1"
  shift
  for ((attempt = 0; attempt < 45; attempt++)); do
    if "$@"; then return 0; fi
    sleep 1
  done
  printf 'Timed out waiting for %s.\n' "$label" >&2
  return 1
}

docker build --tag "$image" .
query -d postgres -c "CREATE DATABASE $db_name"

# Host networking reaches PostgreSQL's published CI port and keeps the API on loopback.
runtime=(--network host --env DATABASE_URL --env DB_POOL_SIZE=2)
invitation_runtime=("${runtime[@]}"
  --env "INVITATION_WORKER_METRICS_PORT=$invitation_metrics_port"
  --env "INVITATION_GATEWAY_URL=https://127.0.0.1:$invitation_gateway_port"
  --env INVITATION_GATEWAY_BEARER_TOKEN=ci-invitation-smoke-token
  --env "INVITATION_DELIVERY_ENCRYPTION_KEY=$invitation_key")
timeout --kill-after=5s 120s docker run --rm --name "$migrate" "${runtime[@]}" "$image" node dist/migrate.js
docker run --detach --name "$api" "${runtime[@]}" --env HOST=127.0.0.1 \
  --env "PORT=$api_port" --env API_DOCS_ENABLED=true "$image" >/dev/null

wait_for 'API readiness' curl --fail --silent --max-time 2 --output /dev/null "$API_BASE/health/ready"
docker exec "$api" node -e "
  const assert = require('node:assert/strict');
  const { existsSync } = require('node:fs');
  assert.equal(process.version, process.argv[1]);
  assert.equal(process.getuid(), 65532);
  assert.equal(process.getgid(), 65532);
  assert.equal(existsSync('/usr/local/lib/node_modules/npm/package.json'), false);
" "v$(tr -d '[:space:]' < .node-version)"
node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function get(path) {
  const response = await fetch(process.env.API_BASE + path, { signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 200, path);
  return response;
}

assert.deepEqual(await (await get('/health/live')).json(), { status: 'ok' });
assert.deepEqual(await (await get('/health/ready')).json(), { status: 'ready' });
assert.match(await (await get('/docs/')).text(), /swagger-initializer\.js/);
const { paths } = await (await get('/docs/json')).json();
for (const path of ['/health/live', '/health/ready', '/api/v1/search', '/project-progress', '/api/v1/project-progress']) {
  assert.ok(paths[path]?.get, 'Missing OpenAPI operation for ' + path);
}
const dashboard = await get('/project-progress');
assert.match(dashboard.headers.get('content-type') ?? '', /^text\/html/);
assert.match(dashboard.headers.get('content-security-policy') ?? '', /script-src 'nonce-/);
assert.match(await dashboard.text(), /Progress by phase/);
const tracker = await (await get('/api/v1/project-progress')).json();
assert.deepEqual(tracker, JSON.parse(await readFile('docs/project-progress/tracker.json', 'utf8')));
NODE

docker run --detach --name "$worker" "${runtime[@]}" "$image" node dist/worker.js >/dev/null
probe_id="$(timeout --kill-after=5s 30s docker run --rm --name "$enqueue" "${runtime[@]}" "$image" node dist/smoke.js)"
if ! [[ "$probe_id" =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]]; then
  echo 'The packaged enqueue command did not return a valid probe identifier.' >&2
  exit 1
fi
probe_processed() {
  local result
  result="$(query -d "$db_name" -c "SELECT processed_at IS NOT NULL FROM foundation_probe WHERE id = '$probe_id'")"
  [[ "$result" == t ]]
}
wait_for 'diagnostic worker to process a probe' probe_processed

# The opt-in invitation worker runs against the same migrated empty database.
# It must stay idle, expose loopback metrics and never reach the gateway.
docker run --detach --name "$invitation" "${invitation_runtime[@]}" "$image" \
  node dist/invitation-worker.js >/dev/null
invitation_metrics() {
  curl --fail --silent --show-error --max-time 2 "http://127.0.0.1:$invitation_metrics_port/metrics"
}
invitation_metrics_ready() {
  invitation_metrics >/dev/null
}
wait_for 'invitation worker metrics' invitation_metrics_ready
invitation_metric_output="$(invitation_metrics)"
# Confirm that the metrics endpoint exposes a representative initialized counter.
if ! grep -Eq '^companion_invitation_delivery_outcomes_total\{(operation="submission",outcome="confirmed"|outcome="confirmed",operation="submission")\} 0$' <<<"$invitation_metric_output"; then
  echo 'The invitation worker did not expose a zero submission confirmed outcome.' >&2
  exit 1
fi

for container in "$api" "$worker" "$invitation"; do
  if [[ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]]; then
    echo "Container $container is not running after the worker probes." >&2
    exit 1
  fi
done

docker stop --signal SIGTERM --time 10 "$api" "$worker" "$invitation"
for container in "$api" "$worker" "$invitation"; do
  state="$(docker inspect --format '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}' "$container")"
  if [[ "$state" != 'exited 0 false' ]]; then
    echo "Container $container did not shut down cleanly (status, exit code, OOMKilled: $state)." >&2
    exit 1
  fi
done

echo 'Container smoke passed for migrations, API, Swagger, dashboard, diagnostic worker probe, invitation worker metrics and SIGTERM shutdown.'
