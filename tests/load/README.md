# Akiba load testing

**Target only a disposable staging/test database. Never run the seed or write scenario against production.**

## Dataset

The database seed creates:

- 100 verified test accounts: `akiba-load-001@example.test` through `akiba-load-100@example.test`
- 50 read-fixture titles and **50 planned library entries per user** (5,000 entries total)
- 50 additional write-only titles reserved for the k6 API write scenario

The write-only titles are deliberately not added to users' libraries by the seed. The bulk k6 scenario creates those 5,000 entries through `POST /v1/library`, avoiding duplicate-entry conflicts with the read fixture.

## 1. Seed the database

Use Node 22 and pnpm 10 as required by the repository. Point `DATABASE_URL` at a disposable database that has already had the migrations applied.

PowerShell:

```powershell
$env:NODE_ENV = "test"
$env:DATABASE_URL = "postgresql://..."
$env:AKIBA_LOAD_SEED_CONFIRM = "YES_I_AM_ON_A_DISPOSABLE_TEST_DATABASE"
$env:AKIBA_LOAD_TEST_PASSWORD = "choose-a-long-random-test-password"
pnpm --filter @akiba/api run build
node apps/api/dist/db/loadTestSeed.js
```

Bash:

```bash
export NODE_ENV=test
export DATABASE_URL='postgresql://...'
export AKIBA_LOAD_SEED_CONFIRM='YES_I_AM_ON_A_DISPOSABLE_TEST_DATABASE'
export AKIBA_LOAD_TEST_PASSWORD='choose-a-long-random-test-password'
pnpm --filter @akiba/api run build
node apps/api/dist/db/loadTestSeed.js
```

Optional variables: `AUTH_ARGON2_MEMORY_KIB`, `AUTH_ARGON2_TIME_COST`, `AUTH_PASSWORD_PEPPER`, and `AKIBA_LOAD_MANIFEST_PATH`. The Argon2 settings must match the API configuration, including the pepper if one is configured.

The seed is idempotent for its named users, titles and library entries. It writes a local manifest to `tests/load/.generated/seed-manifest.json` (mode 0600); it never prints the test password.

## 2. Prepare API access tokens and assignments

Start the staging API against the same database, with its normal auth configuration. The seed accounts are already email-verified.

```bash
BASE_URL='https://staging-api.example.test' \
AKIBA_LOAD_TEST_PASSWORD="$AKIBA_LOAD_TEST_PASSWORD" \
node tests/load/prepare-load-test.mjs
```

The script logs in once per account using the mobile token transport and waits 6.1 seconds between logins to stay below the default 10-auth-requests/minute IP limit. This takes about 10 minutes. It creates:

- `.generated/tokens.json`: 100 distinct access tokens
- `.generated/assignments.csv`: 5,000 unique token/title pairs for the 50 write-only titles

Both files contain credentials and are gitignored. Access tokens have a limited lifetime, so start the k6 run immediately after preparation.

## 3. Run the API write load test

Install k6 locally, then start conservatively:

```bash
BASE_URL='https://staging-api.example.test' \
TOKENS_FILE='tests/load/.generated/tokens.json' \
ASSIGNMENTS_FILE='tests/load/.generated/assignments.csv' \
ENABLE_WRITES=true RECORDS=500 VUS=10 \
k6 run tests/load/akiba.bulk.js
```

Increase only after inspecting the results:

```bash
# 500 writes, 10 virtual users
ENABLE_WRITES=true RECORDS=500 VUS=10 k6 run tests/load/akiba.bulk.js

# 2,500 writes, 50 virtual users
ENABLE_WRITES=true RECORDS=2500 VUS=50 k6 run tests/load/akiba.bulk.js

# 5,000 writes, 100 virtual users
ENABLE_WRITES=true RECORDS=5000 VUS=100 k6 run tests/load/akiba.bulk.js
```

Export the shared paths before running k6 (or set them inline on each command):\n\n```bash\nexport BASE_URL='https://staging-api.example.test'\nexport TOKENS_FILE='tests/load/.generated/tokens.json'\nexport ASSIGNMENTS_FILE='tests/load/.generated/assignments.csv'\n```\n\nThe write gate refuses to run unless `ENABLE_WRITES=true`. The script checks API liveness/readiness, requires unique user/title pairs, and records HTTP failures and latency.

**Important:** the write fixture is one-shot. After a successful bulk run, those 5,000 user/title pairs already exist. Reset the disposable database and rerun the seed before repeating the write test. Do not delete library rows manually in a database with real user activity.

## Expected counts before the write test

| Dataset | Count |
|---|---:|
| Test users | 100 |
| Read-fixture titles | 50 |
| Planned library entries | 5,000 |
| Write-only titles | 50 |
| Prepared API write assignments | 5,000 |

After a successful 5,000-write run, the test accounts will each have 100 library entries.
