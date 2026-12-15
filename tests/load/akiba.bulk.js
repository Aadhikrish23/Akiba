/* global __ENV, open */

import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';
import exec from 'k6/execution';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/$/, '');
const TOKEN_FILE = __ENV.TOKENS_FILE || '';
const CSV_FILE = __ENV.ASSIGNMENTS_FILE || '';
const ENABLE_WRITES = __ENV.ENABLE_WRITES === 'true';
const RECORDS = Number(__ENV.RECORDS || 500);
const VUS = Number(__ENV.VUS || 25);

if (!BASE_URL || !TOKEN_FILE || !CSV_FILE) {
  throw new Error('Set BASE_URL, TOKENS_FILE and ASSIGNMENTS_FILE.');
}
if (!ENABLE_WRITES) {
  throw new Error('Write gate: set ENABLE_WRITES=true only on disposable staging.');
}
if (!Number.isInteger(RECORDS) || RECORDS < 500) {
  throw new Error('RECORDS must be >= 500.');
}
if (!Number.isInteger(VUS) || VUS < 1 || VUS > 100) {
  throw new Error('VUS must be 1..100.');
}

const tokens = new SharedArray('bulk test tokens', () => JSON.parse(open(TOKEN_FILE)));
const assignments = new SharedArray('bulk assignments', () =>
  open(CSV_FILE)
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .filter(Boolean)
    .map((line) => {
      const [token, titleId] = line.split(',').map((part) => part.trim());
      return { token, titleId };
    }),
);
const tokenSet = new Set(tokens.map((item) => item.token));
if (tokenSet.size < 100) throw new Error('Need 100 distinct test-user tokens.');
if (assignments.length < RECORDS) {
  throw new Error(`Need at least ${RECORDS} CSV rows.`);
}

const pairs = new Set();
for (const [i, item] of assignments.slice(0, RECORDS).entries()) {
  if (!item.token || !item.titleId || !tokenSet.has(item.token)) {
    throw new Error(`Invalid CSV row ${i + 2}.`);
  }
  const key = `${item.token}:${item.titleId}`;
  if (pairs.has(key)) throw new Error('Every user/title pair must be unique.');
  pairs.add(key);
}

const inserted = new Counter('akiba_bulk_inserted');
const rejected = new Counter('akiba_bulk_rejected');

export const options = {
  scenarios: {
    bulk_library_writes: {
      executor: 'shared-iterations',
      vus: VUS,
      iterations: RECORDS,
      maxDuration: '15m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    http_req_duration: ['p(95)<2000'],
    checks: ['rate>0.98'],
  },
};

export function setup() {
  if (http.get(`${BASE_URL}/health`).status !== 200) {
    fail('API liveness check failed.');
  }
  if (http.get(`${BASE_URL}/ready`).status !== 200) {
    fail('API/database readiness check failed.');
  }
  return { startedAt: new Date().toISOString() };
}

export default function () {
  const index = exec.scenario.iterationInTest;
  if (index >= RECORDS) return;

  const item = assignments[index];
  const response = http.post(
    `${BASE_URL}/v1/library`,
    JSON.stringify({ titleId: item.titleId, status: 'planned' }),
    {
      headers: {
        Authorization: `Bearer ${item.token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      tags: { endpoint: '/v1/library', operation: 'bulk_create' },
      timeout: '20s',
    },
  );

  const ok = check(response, {
    'entry created': (res) => res.status === 201,
    'response includes ID': (res) => {
      try {
        return Boolean(JSON.parse(res.body).data?.id);
      } catch {
        return false;
      }
    },
  });

  if (ok) {
    inserted.add(1);
  } else {
    rejected.add(1);
    console.error(
      `Bulk write ${index + 1} failed with HTTP ${response.status}: ` +
        String(response.body).slice(0, 250),
    );
  }
  sleep(0.1);
}
