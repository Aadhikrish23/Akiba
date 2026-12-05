import { z } from 'zod';

/**
 * Contracts of the library import (doc 07 §6): `POST /me/import/preview`, `POST /me/import`,
 * `GET /me/import`, `GET /me/import/:id`. The file itself travels as the raw request body; these
 * are the query parameters that go with it and the answers.
 */

/** What the user says the file is. Akiba's own JSON and CSV share one choice: the content tells them apart. */
export const IMPORT_SOURCES = ['akiba', 'myanimelist', 'anilist'] as const;
export const importSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.infer<typeof importSourceSchema>;

/** What happens to a title that is on the shelf already when the file lists it too. */
export const IMPORT_POLICIES = ['keep_mine', 'newer_wins', 'overwrite'] as const;
export const importPolicySchema = z.enum(IMPORT_POLICIES);
export type ImportPolicy = z.infer<typeof importPolicySchema>;

/** The format the server recognised in the file. */
export const importFormatSchema = z.enum(['akiba_json', 'akiba_csv', 'myanimelist_xml']);
export type ImportFormat = z.infer<typeof importFormatSchema>;

/** Limits the server enforces (and the screen quotes). */
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5_000;

export const importPreviewQuerySchema = z.strictObject({ source: importSourceSchema });
export type ImportPreviewQuery = z.infer<typeof importPreviewQuerySchema>;

export const importStartQuerySchema = z.strictObject({
  source: importSourceSchema,
  policy: importPolicySchema.default('keep_mine'),
});
export type ImportStartQuery = z.infer<typeof importStartQuerySchema>;

const count = z.number().int().min(0);

/** A row the preview could not use, and why. At most a handful are listed. */
export const importProblemSchema = z.object({
  position: z.number().int().min(1),
  name: z.string().nullable(),
  reason: z.string(),
});
export type ImportProblem = z.infer<typeof importProblemSchema>;

export const importPreviewSchema = z.object({
  source: importSourceSchema,
  format: importFormatSchema,
  counts: z.object({
    /** Rows in the file. */
    total: count,
    /** Titles that will be put on the shelf (including the ones still to be looked up). */
    willAdd: count,
    /** Of those, titles Akiba does not know yet: they are looked up in the background. */
    toLookUp: count,
    /** On the shelf already. What happens to them is the conflict choice. */
    alreadyHave: count,
    /** Rows with no usable ID, or that could not be read. */
    notFound: count,
  }),
  /** How many of the "already have" titles each choice would change. */
  wouldChange: z.object({ keep_mine: count, newer_wins: count, overwrite: count }),
  warnings: z.array(z.string()),
  /** The first few rows that cannot be imported. */
  problems: z.array(importProblemSchema),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

export const importJobSchema = z.object({
  id: z.uuid(),
  source: importSourceSchema,
  policy: importPolicySchema,
  status: z.enum(['running', 'done']),
  createdAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** Rows in the file; always `added + updated + skipped + notFound + failed + pending`. */
  total: count,
  added: count,
  updated: count,
  skipped: count,
  notFound: count,
  failed: count,
  /** Titles still waiting to be looked up. */
  pending: count,
  warnings: z.array(z.string()),
});
export type ImportJob = z.infer<typeof importJobSchema>;

export const importJobResponseSchema = z.object({ data: importJobSchema });
export type ImportJobResponse = z.infer<typeof importJobResponseSchema>;

export const importPreviewResponseSchema = z.object({ data: importPreviewSchema });
export type ImportPreviewResponse = z.infer<typeof importPreviewResponseSchema>;

export const importListResponseSchema = z.object({ data: z.array(importJobSchema) });
export type ImportListResponse = z.infer<typeof importListResponseSchema>;
