import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '@akiba/shared';
import { HttpError } from '../../lib/errors.js';

/** The file cannot be read as the chosen kind of list. `detail` is safe to show: it never quotes the file. */
export const importFileInvalid = (detail: string): HttpError =>
  new HttpError({
    status: 422,
    code: 'IMPORT_FILE_INVALID',
    slug: 'import-file-invalid',
    title: 'This file cannot be imported',
    detail,
  });

export const importFileTooLarge = (): HttpError =>
  new HttpError({
    status: 413,
    code: 'IMPORT_FILE_TOO_LARGE',
    slug: 'import-file-too-large',
    title: 'File too large',
    detail: `The file is larger than ${IMPORT_MAX_BYTES / (1024 * 1024)} MB (or larger than that once unpacked).`,
  });

export const importTooManyRows = (found: number): HttpError =>
  new HttpError({
    status: 422,
    code: 'IMPORT_TOO_MANY_ROWS',
    slug: 'import-too-many-rows',
    title: 'Too many titles',
    detail: `The file lists more than ${IMPORT_MAX_ROWS.toLocaleString('en-US')} titles. Split it and import the parts one after the other.`,
    extensions: { limit: IMPORT_MAX_ROWS, found },
  });

/** One import at a time per person: a second would only fight the first for the same rows. */
export const importInProgress = (importId: string): HttpError =>
  new HttpError({
    status: 409,
    code: 'IMPORT_IN_PROGRESS',
    slug: 'import-in-progress',
    title: 'An import is still running',
    detail: 'Wait for the import that is running to finish before starting another.',
    extensions: { importId },
  });

export const importEmptyBody = (): HttpError =>
  new HttpError({
    status: 400,
    code: 'MALFORMED_REQUEST',
    slug: 'malformed-request',
    title: 'Malformed request',
    detail: 'The request has no file. Send the file itself as the request body.',
  });
