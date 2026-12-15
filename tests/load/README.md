# Akiba load testing

**Run only against a disposable staging/test database. Never run the seed or write scenario against production.**

## Dataset

The database seed creates:

- 100 verified test accounts: `akiba-load-001@example.test` through `akiba-load-100@example.test`
- 5 read-fixture titles and **5 planned library entries per user** (500 entries total)
- 5 additional write-only titles reserved for the k6 API write scenario

The write-only titles are not added to users' libraries by the seed. The k6 scenario creates those 500 entries through `POST /v1/library`, avoiding duplicate-entry conflicts with the read fixture.

## 1. Seed the database

Use Node 22 and pnpm 10 as required by the repository. Point `DATABASE_URL` at a disposable database with migrations already applied.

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

Optional variables: `AUTH_ARGON2_MEMORY_KIB`, `AUTH_ARGON2_TIME_COST`, `AUTH_PASSWORD_PEPPER`, and `AKIBA_LOAD_MANIFEST_PATH`. Argon2 settings and pepper must match the API configuration.

The seed is idempotent for its named users, titles and library entries. It writes a local manifest to `tests/load/.generated/seed-manifest.json` (mode 0600), and never prints the test password.

## 2. Prepare API access tokens and assignments

Start the staging API against the same database, with its normal auth configuration. The seed accounts are already email-verified.

```bash
BASE_URL='https://staging-api.example.test' \
AKIBA_LOAD_TEST_PASSWORD="$AKIBA_LOAD_TEST_PASSWORD" \
node tests/load/prepare-load-test.mjs
```

The script logs in once per account using the mobile token transport and waits 6.1 seconds between logins to stay below the default 10 auth requests/minute IP limit. This takes about 10 minutes. It creates:

- `.generated/tokens.json`: 100 distinct access tokens
- `.generated/assignments.csv`: 500 unique token/title pairs for the 5 write-only titles

Both files contain credentials and are gitignored. Access tokens expire after 15 minutes, so run k6 promptly after preparation.

## 3. Run the API write load test

Install k6 locally. Start with a small concurrency level:

```bash
BASE_URL='https://staging-api.example.test' \
TOKENS_FILE="$(pwd)/tests/load/.generated/tokens.json" \
ASSIGNMENTS_FILE="$(pwd)/tests/load/.generated/assignments.csv" \
ENABLE_WRITES=true RECORDS=500 VUS=10 \
k6 run tests/load/akiba.bulk.js
```

Run the command from the repository root. k6 resolves `open()` file paths relative to the script file, so pass absolute paths for the generated token and assignment files. The dataset contains 500 unique write assignments. Do not set `RECORDS` above 500.

Export the shared paths before running k6 if you want to use shorter commands:

```bash
export BASE_URL='https://staging-api.example.test'
export TOKENS_FILE="$(pwd)/tests/load/.generated/tokens.json"
export ASSIGNMENTS_FILE="$(pwd)/tests/load/.generated/assignments.csv"
```

The write gate refuses to run unless `ENABLE_WRITES=true`. The script checks API liveness/readiness, validates unique user/title pairs, and records HTTP failures and latency.

**Important:** the write fixture is one-shot. After a successful bulk run, the 500 user/title pairs already exist. Reset the disposable database and rerun the seed before repeating the write test. Never delete library rows manually in a database containing real user activity.

## Expected counts

- Test users: 100
- Read-fixture titles: 5
- Initial planned library entries: 500
- Write-only titles: 5
- Prepared API write assignments: 500
- Library entries after a successful API write test: 1,000
