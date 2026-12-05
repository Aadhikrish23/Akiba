import type { ImportSource } from '@akiba/shared';
import { importFileInvalid } from './errors.js';
import { parseAkibaJson } from './parseAkibaJson.js';
import { parseAkibaCsv } from './parseCsv.js';
import { parseMalXml } from './parseMalXml.js';
import { readUpload } from './readUpload.js';
import type { ParsedImport } from './rows.js';

/** Read an uploaded file as the kind of list the user chose; a file of another kind is named, not guessed at. */
export async function parseUpload(bytes: Buffer, source: ImportSource): Promise<ParsedImport> {
  const upload = await readUpload(bytes);
  if (source === 'akiba') {
    if (upload.kind === 'json') return parseAkibaJson(upload.text);
    if (upload.kind === 'csv') return parseAkibaCsv(upload.text);
    throw importFileInvalid(
      'This looks like an XML file, but an Akiba export is JSON or CSV. Pick MyAnimeList or AniList above.',
    );
  }
  if (upload.kind !== 'xml') {
    throw importFileInvalid(
      `The ${source === 'anilist' ? 'AniList' : 'MyAnimeList'} export is an XML file (.xml or .xml.gz). This one is not. For an Akiba export, pick Akiba above.`,
    );
  }
  return parseMalXml(upload.text, source);
}
