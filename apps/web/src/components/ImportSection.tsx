import {
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ROWS,
  IMPORT_POLICIES,
  type ImportJob,
  type ImportPolicy,
  type ImportPreview,
  type ImportSource,
} from '@akiba/shared';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { ApiError } from '@akiba/api-client';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { Button, Notice } from './ui';

/** How often a running import is asked how far it has got. */
export const IMPORT_POLL_MS = 1500;

interface SourceChoice {
  readonly value: ImportSource;
  readonly name: string;
  readonly note: string;
  readonly accept: string;
}

const SOURCES: readonly SourceChoice[] = [
  { value: 'akiba', name: 'Akiba export', note: '.json or .csv', accept: '.json,.csv' },
  {
    value: 'myanimelist',
    name: 'MyAnimeList',
    note: '.xml or .xml.gz',
    accept: '.xml,.gz,.xml.gz',
  },
  {
    value: 'anilist',
    name: 'AniList',
    note: 'partial, scores need a check',
    accept: '.xml,.gz,.xml.gz',
  },
];

const POLICY_LABEL: Record<ImportPolicy, { name: string; note: string }> = {
  keep_mine: { name: 'Keep what I have', note: 'Titles already on your shelf are left alone.' },
  newer_wins: {
    name: 'Newer change wins',
    note: 'A title changes only if the file has a later update than your shelf.',
  },
  overwrite: {
    name: 'Overwrite from file',
    note: 'Titles already on your shelf take the status, score and progress in the file.',
  },
};

/**
 * The import codes carry a sentence written for the person (it never quotes the file), so it is
 * shown as it is; every other failure gets the app's usual wording.
 */
function importMessage(error: unknown): string {
  if (error instanceof ApiError && error.code.startsWith('IMPORT_')) return error.detail;
  return describeError(error).message;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);
const fmt = (n: number): string => n.toLocaleString('en-US');

/** Step 1 (a file), step 2 (what would happen), step 3 (how it is going): FR-IMPORT, doc 07 §6. */
export function ImportSection() {
  const { client } = useAuth();
  const headingId = useId();
  const [source, setSource] = useState<ImportSource>('akiba');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [policy, setPolicy] = useState<ImportPolicy>('keep_mine');
  const [job, setJob] = useState<ImportJob | null>(null);
  const [busy, setBusy] = useState<'preview' | 'start' | 'report' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [tick, setTick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();

  // Pick up an import that was started before the page was closed.
  useEffect(() => {
    let live = true;
    client.account
      .listImports()
      .then((jobs) => {
        const running = jobs.find((candidate) => candidate.status === 'running');
        if (live && running !== undefined) setJob((current) => current ?? running);
      })
      .catch(() => {
        // Nothing to resume is not worth a message.
      });
    return () => {
      live = false;
    };
  }, [client]);

  // While an import runs, ask how far it has got.
  const jobId = job?.id;
  const running = job?.status === 'running';
  useEffect(() => {
    if (jobId === undefined || !running) return undefined;
    let live = true;
    const timer = setTimeout(() => {
      client.account
        .getImport(jobId)
        .then((next) => {
          if (!live) return;
          setError(null);
          setJob(next);
          setTick((value) => value + 1);
        })
        .catch((failure: unknown) => {
          // Keep trying: the import goes on in the background whatever happens to this page.
          if (!live) return;
          setError(importMessage(failure));
          setTick((value) => value + 1);
        });
    }, IMPORT_POLL_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, jobId, running, tick]);

  const choose = (next: File | undefined) => {
    setError(null);
    setPreview(null);
    if (next === undefined) return;
    if (next.size > IMPORT_MAX_BYTES) {
      setFile(null);
      setError(
        `That file is larger than ${IMPORT_MAX_BYTES / 1024 / 1024} MB. Export a smaller list.`,
      );
      return;
    }
    setFile(next);
  };

  const changeSource = (next: ImportSource) => {
    setSource(next);
    setPreview(null);
    setError(null);
  };

  const runPreview = () => {
    if (file === null) return;
    setError(null);
    setBusy('preview');
    client.account
      .previewImport(source, file)
      .then((result) => {
        setPreview(result);
        setPolicy('keep_mine');
      })
      .catch((failure: unknown) => {
        setError(importMessage(failure));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const runImport = () => {
    if (file === null || preview === null) return;
    setError(null);
    setBusy('start');
    client.account
      .startImport(source, policy, file)
      .then((started) => {
        setJob(started);
      })
      .catch((failure: unknown) => {
        setError(importMessage(failure));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const download = () => {
    if (job === null) return;
    setError(null);
    setBusy('report');
    client.account
      .importReport(job.id)
      .then((report) => {
        const url = URL.createObjectURL(new Blob([report.text], { type: report.contentType }));
        const link = document.createElement('a');
        link.href = url;
        link.download = report.filename;
        document.body.append(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      })
      .catch((failure: unknown) => {
        setError(importMessage(failure));
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const startOver = () => {
    setJob(null);
    setFile(null);
    setPreview(null);
    setError(null);
    if (input.current !== null) input.current.value = '';
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    choose(event.dataTransfer.files[0]);
  };

  const choice = SOURCES.find((candidate) => candidate.value === source) ?? SOURCES[0];
  const changing = preview === null ? 0 : preview.wouldChange[policy];
  const toImport = preview === null ? 0 : preview.counts.willAdd + changing;

  return (
    <section aria-labelledby={headingId} className="border-rule grid gap-4 border-t pt-6">
      <h2 id={headingId} className="h-section">
        Import a list
      </h2>
      <p className="text-mute max-w-prose">
        Bring your shelf from another site. Nothing is saved until you have seen what would happen
        and confirmed it.
      </p>
      {error !== null && <Notice tone="error">{error}</Notice>}

      {job === null ? (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="bg-raised border-rule grid content-start gap-4 rounded-lg border p-5">
            <h3 className="text-lg font-bold">
              <span className="text-accent block text-xs tracking-widest uppercase">Step 1</span>
              Choose a file
            </h3>
            <fieldset className="grid gap-2">
              <legend className="sr-only">Where the file comes from</legend>
              {SOURCES.map((candidate) => (
                <label
                  key={candidate.value}
                  className={`flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border-[1.5px] px-3 py-2 ${
                    source === candidate.value ? 'border-accent' : 'border-rule'
                  }`}
                >
                  <span>
                    {candidate.name} <small className="text-mute">{candidate.note}</small>
                  </span>
                  <input
                    type="radio"
                    name="import-source"
                    value={candidate.value}
                    checked={source === candidate.value}
                    onChange={() => {
                      changeSource(candidate.value);
                    }}
                    className="accent-accent size-4"
                  />
                </label>
              ))}
              <p className="text-mute text-sm">Kitsu, Simkl and Anime-Planet: coming later.</p>
            </fieldset>
            {source === 'anilist' && (
              <Notice>
                AniList writes scores in the scoring system you chose there. Akiba keeps them as
                they are and does not convert them, so check them after the import.
              </Notice>
            )}
            <label
              htmlFor={inputId}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => {
                setDragging(false);
              }}
              onDrop={onDrop}
              className={`text-mute grid min-h-24 cursor-pointer place-items-center rounded-xl border-2 border-dashed p-4 text-center ${
                dragging ? 'border-accent' : 'border-rule'
              }`}
            >
              <span>
                {file === null ? (
                  <>
                    Drop a file or <u>browse</u>
                  </>
                ) : (
                  <>
                    <b className="text-ink break-all">{file.name}</b>
                    <br />
                    <u>Choose another</u>
                  </>
                )}
                <br />
                <small>
                  Up to {IMPORT_MAX_BYTES / 1024 / 1024} MB, {fmt(IMPORT_MAX_ROWS)} titles
                </small>
              </span>
            </label>
            <input
              ref={input}
              id={inputId}
              type="file"
              accept={choice?.accept}
              className="sr-only"
              aria-label={`File to import, from ${choice?.name ?? 'your list'}`}
              onChange={(event) => {
                choose(event.currentTarget.files?.[0]);
              }}
            />
            <div>
              <Button
                variant="primary"
                onClick={runPreview}
                busy={busy === 'preview'}
                disabled={file === null}
              >
                {busy === 'preview' ? 'Reading the file…' : 'See what would happen'}
              </Button>
            </div>
          </div>

          {preview !== null && (
            <PreviewCard
              preview={preview}
              policy={policy}
              onPolicy={setPolicy}
              toImport={toImport}
              busy={busy === 'start'}
              onImport={runImport}
            />
          )}
        </div>
      ) : (
        <ReportCard
          job={job}
          downloading={busy === 'report'}
          onDownload={download}
          onStartOver={startOver}
        />
      )}
    </section>
  );
}

function PreviewCard({
  preview,
  policy,
  onPolicy,
  toImport,
  busy,
  onImport,
}: {
  preview: ImportPreview;
  policy: ImportPolicy;
  onPolicy: (policy: ImportPolicy) => void;
  toImport: number;
  busy: boolean;
  onImport: () => void;
}) {
  const { counts, warnings, problems } = preview;
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="bg-raised border-rule grid content-start gap-4 rounded-lg border p-5"
    >
      <h3 id={headingId} className="text-lg font-bold">
        <span className="text-accent block text-xs tracking-widest uppercase">Step 2</span>
        Preview
      </h3>
      <dl className="grid grid-cols-3 gap-2 text-center">
        <Count label="Will add" value={counts.willAdd} />
        <Count label="Already have" value={counts.alreadyHave} />
        <Count label="Not found" value={counts.notFound} />
      </dl>
      <p className="text-mute text-sm">
        {fmt(counts.total)} {plural(counts.total, 'title', 'titles')} in the file.
        {counts.toLookUp > 0 &&
          ` ${fmt(counts.toLookUp)} ${plural(counts.toLookUp, 'is', 'are')} new to Akiba and will be looked up in the background, which takes a little while.`}
      </p>
      {warnings.length > 0 && (
        <Notice>
          <ul className="grid list-disc gap-1 pl-5">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </Notice>
      )}
      {problems.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">
            Rows that cannot be imported ({fmt(counts.notFound)})
          </summary>
          <ul className="text-mute mt-2 grid gap-1">
            {problems.map((problem) => (
              <li key={`${problem.position}-${problem.reason}`}>
                Row {problem.position}
                {problem.name === null ? '' : `, ${problem.name}`}: {problem.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      {counts.alreadyHave > 0 && (
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">If a title is on your shelf already</legend>
          {IMPORT_POLICIES.map((value) => (
            <label key={value} className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
              <input
                type="radio"
                name="import-policy"
                value={value}
                checked={policy === value}
                onChange={() => {
                  onPolicy(value);
                }}
                className="accent-accent mt-1 size-4"
              />
              <span>
                {POLICY_LABEL[value].name}
                <span className="text-mute block">
                  {POLICY_LABEL[value].note} ({fmt(preview.wouldChange[value])} would change)
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div>
        <Button variant="primary" onClick={onImport} busy={busy} disabled={toImport === 0 && !busy}>
          {busy
            ? 'Importing…'
            : toImport === 0
              ? 'Nothing to import'
              : `Import ${fmt(toImport)} ${plural(toImport, 'title', 'titles')}`}
        </Button>
      </div>
    </section>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-raised-2 rounded-lg px-1 py-2.5">
      <dd className="order-first block text-3xl leading-none font-black">{fmt(value)}</dd>
      <dt className="text-mute text-xs">{label}</dt>
    </div>
  );
}

function ReportCard({
  job,
  downloading,
  onDownload,
  onStartOver,
}: {
  job: ImportJob;
  downloading: boolean;
  onDownload: () => void;
  onStartOver: () => void;
}) {
  const headingId = useId();
  const done = job.status === 'done';
  const settled = job.total - job.pending;
  const percent = job.total === 0 ? 100 : Math.floor((settled / job.total) * 100);
  const status = done ? 'Done.' : `Adding titles, ${percent}% done. You can leave this page.`;
  return (
    <section
      aria-labelledby={headingId}
      className="bg-raised border-rule grid max-w-xl content-start gap-4 rounded-lg border p-5"
    >
      <h3 id={headingId} className="text-lg font-bold">
        <span className="text-accent block text-xs tracking-widest uppercase">Step 3</span>
        Report
      </h3>
      <div
        role="progressbar"
        aria-label="Import progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="bg-raised-2 h-2 overflow-hidden rounded"
      >
        <div className="bg-accent h-full" style={{ width: `${percent}%` }} />
      </div>
      <p role="status" aria-live="polite" className="text-sm">
        {status}
      </p>
      <table className="w-full border-collapse text-sm">
        <tbody>
          <Row label="Added" value={job.added} />
          {job.updated > 0 && <Row label="Updated" value={job.updated} />}
          <Row label="Skipped (already had)" value={job.skipped} />
          <tr className="border-rule border-t">
            <th scope="row" className="py-2 text-left font-normal">
              Not found
            </th>
            <td className="text-mute py-2 text-right">
              {fmt(job.notFound)}
              {job.notFound + job.failed > 0 && (
                <>
                  {' · '}
                  <Button variant="link" onClick={onDownload} busy={downloading}>
                    Download list
                  </Button>
                </>
              )}
            </td>
          </tr>
          {job.failed > 0 && <Row label="Failed" value={job.failed} />}
          {!done && <Row label="Still to look up" value={job.pending} />}
        </tbody>
      </table>
      {job.warnings.length > 0 && (
        <Notice>
          <ul className="grid list-disc gap-1 pl-5">
            {job.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </Notice>
      )}
      {done && (
        <div>
          <Button onClick={onStartOver}>Import another file</Button>
        </div>
      )}
    </section>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <tr className="border-rule border-t">
      <th scope="row" className="py-2 text-left font-normal">
        {label}
      </th>
      <td className="text-mute py-2 text-right">{fmt(value)}</td>
    </tr>
  );
}
