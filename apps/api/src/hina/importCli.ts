import { parseArgs } from 'node:util';
import pg from 'pg';
import { importUser } from './importUser.js';

const USAGE = `Move one person's standalone Akiba data into Hina's akiba schema.

  node apps/api/dist/hina/importCli.js --email <their address in Akiba> --hina-user <uuid> --workspace <uuid> [--apply]

  --email       the account in the standalone database
  --hina-user   the user id Hina knows them by
  --workspace   their Hina workspace id
  --schema      the schema Akiba lives in inside Hina (default: akiba)
  --catalog     all (default) | none: copy the shared catalog, or skip it when Hina already has it
  --apply       really write. Without it the whole run happens, is checked, and is rolled back

Connection strings come from the environment, never from the command line:
  SOURCE_DATABASE_URL   the standalone Akiba database (opened read-only)
  TARGET_DATABASE_URL   Hina's database, with a role that may write the akiba schema
`;

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    'hina-user': { type: 'string' },
    workspace: { type: 'string' },
    schema: { type: 'string', default: 'akiba' },
    catalog: { type: 'string', default: 'all' },
    apply: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

const sourceUrl = process.env['SOURCE_DATABASE_URL'];
const targetUrl = process.env['TARGET_DATABASE_URL'];
if (
  values.help ||
  values.email === undefined ||
  values['hina-user'] === undefined ||
  values.workspace === undefined ||
  sourceUrl === undefined ||
  targetUrl === undefined ||
  (values.catalog !== 'all' && values.catalog !== 'none')
) {
  process.stdout.write(USAGE);
  process.exit(values.help ? 0 : 2);
}
if (sourceUrl === targetUrl) {
  process.stderr.write(
    'SOURCE_DATABASE_URL and TARGET_DATABASE_URL are the same database; stopping.\n',
  );
  process.exit(2);
}

const source = new pg.Client({ connectionString: sourceUrl });
const target = new pg.Client({ connectionString: targetUrl });
await source.connect();
await target.connect();
let code: number;
try {
  const report = await importUser({
    source,
    target,
    schema: values.schema,
    email: values.email,
    hinaUserId: values['hina-user'],
    workspaceId: values.workspace,
    catalog: values.catalog,
    apply: values.apply,
    log: (line) => process.stdout.write(`${line}\n`),
  });
  for (const skipped of report.notCarried) {
    if (skipped.rows > 0) {
      process.stdout.write(
        `left     ${skipped.table.padEnd(24)} ${skipped.rows} rows: ${skipped.why}\n`,
      );
    }
  }
  for (const problem of report.problems) process.stderr.write(`PROBLEM  ${problem}\n`);
  process.stdout.write(
    report.applied
      ? '\nDone: written and checked.\n'
      : report.verified
        ? '\nDry run: everything copied and checked, then rolled back. Add --apply to keep it.\n'
        : '\nNot written: the check failed (see PROBLEM above).\n',
  );
  code = report.verified ? 0 : 1;
} catch (error) {
  process.stderr.write(
    `Failed, nothing written: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  code = 1;
} finally {
  await source.end();
  await target.end();
}
process.exit(code);
