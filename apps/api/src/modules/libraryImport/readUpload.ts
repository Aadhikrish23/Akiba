import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { IMPORT_MAX_BYTES } from '@akiba/shared';
import { importFileInvalid, importFileTooLarge } from './errors.js';

const gunzipAsync = promisify(gunzip);

/** What an upload may unpack to: a gzip bomb stops here, long before memory does. */
export const MAX_UNPACKED_BYTES = 25 * 1024 * 1024;

export type FileKind = 'json' | 'xml' | 'csv';

export interface UploadedText {
  readonly text: string;
  readonly kind: FileKind;
  readonly wasGzip: boolean;
}

const isGzip = (bytes: Uint8Array): boolean => bytes[0] === 0x1f && bytes[1] === 0x8b;

/**
 * An upload as text: size-checked, unpacked if it is gzip (with a cap on the result), decoded as
 * UTF-8 (a UTF-16 byte-order mark is understood too), and sniffed for what it is. Never evaluates
 * anything and never echoes the file in an error.
 */
export async function readUpload(bytes: Buffer): Promise<UploadedText> {
  if (bytes.length === 0) throw importFileInvalid('The file is empty.');
  if (bytes.length > IMPORT_MAX_BYTES) throw importFileTooLarge();

  let raw: Buffer = bytes;
  const wasGzip = isGzip(bytes);
  if (wasGzip) {
    try {
      raw = await gunzipAsync(bytes, { maxOutputLength: MAX_UNPACKED_BYTES });
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw importFileTooLarge();
      throw importFileInvalid('The file looks like a .gz archive but could not be unpacked.');
    }
    if (raw.length === 0) throw importFileInvalid('The file is empty.');
  }

  let text: string;
  if (raw[0] === 0xff && raw[1] === 0xfe) text = new TextDecoder('utf-16le').decode(raw);
  else if (raw[0] === 0xfe && raw[1] === 0xff) text = utf16be(raw);
  else text = new TextDecoder('utf-8').decode(raw);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) {
    throw importFileInvalid('This is not a text file. Choose the file the other service exported.');
  }

  const head = text.trimStart();
  const kind: FileKind =
    head.startsWith('{') || head.startsWith('[') ? 'json' : head.startsWith('<') ? 'xml' : 'csv';
  return { text, kind, wasGzip };
}

function utf16be(raw: Buffer): string {
  const swapped = Buffer.from(raw.subarray(2, 2 + ((raw.length - 2) & ~1)));
  swapped.swap16();
  return new TextDecoder('utf-16le').decode(swapped);
}
