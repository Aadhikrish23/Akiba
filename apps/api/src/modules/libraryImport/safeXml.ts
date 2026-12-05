import { importFileInvalid } from './errors.js';

/**
 * A deliberately small XML reader for list exports (MyAnimeList's is plain elements and text, with
 * CDATA for names and comments). It is not a general parser, and that is the point: there is no
 * DTD, no entity expansion and no external reference to get wrong, so billion-laughs and XXE
 * attacks have nothing to work with. Anything that is not plain markup is refused:
 *
 *  - any `<!DOCTYPE`, `<!ENTITY`, `<!ELEMENT`, `<!ATTLIST` (refused outright, before parsing);
 *  - processing instructions other than the `<?xml ...?>` declaration;
 *  - any `&name;` entity other than the five XML predefines (and numeric references).
 *
 * Attributes are read and ignored. Depth and node count are capped.
 */

export interface XmlNode {
  readonly name: string;
  readonly children: XmlNode[];
  text: string;
}

const MAX_DEPTH = 8;
const MAX_NODES = 400_000;
const PREDEFINED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function refuse(detail: string): never {
  throw importFileInvalid(detail);
}

function decodeEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replaceAll(
    /&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]*);/g,
    (_all, body: string) => {
      if (body.startsWith('#')) {
        const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
        if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          return refuse('The XML contains an invalid character reference.');
        }
        return String.fromCodePoint(code);
      }
      const known = PREDEFINED[body];
      return known ?? refuse('The XML uses an entity that is not allowed.');
    },
  );
}

/** Any stray `&` that is not a complete reference is malformed XML. */
function assertNoBareAmpersand(raw: string): void {
  if (/&(?!#x[0-9a-fA-F]{1,6};|#\d{1,7};|[A-Za-z][A-Za-z0-9]*;)/.test(raw)) {
    refuse('The XML is malformed: a "&" is not part of a valid reference.');
  }
}

export function parseSafeXml(source: string): XmlNode {
  // Refuse outright, wherever they appear (also inside what looks like a comment or a CDATA).
  if (/<!\s*(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(source)) {
    refuse('The file contains a DOCTYPE or entity declaration, which is not allowed.');
  }

  const root: XmlNode = { name: '#document', children: [], text: '' };
  const stack: XmlNode[] = [root];
  let nodes = 0;
  let i = 0;
  const n = source.length;

  while (i < n) {
    const lt = source.indexOf('<', i);
    const textEnd = lt === -1 ? n : lt;
    if (textEnd > i) {
      const raw = source.slice(i, textEnd);
      const top = stack[stack.length - 1] as XmlNode;
      if (stack.length === 1) {
        if (raw.trim() !== '') refuse('The XML is malformed: text outside the root element.');
      } else {
        assertNoBareAmpersand(raw);
        top.text += decodeEntities(raw);
      }
    }
    if (lt === -1) break;

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      if (end === -1) refuse('The XML is malformed: a comment is never closed.');
      i = end + 3;
    } else if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      if (end === -1) refuse('The XML is malformed: a CDATA section is never closed.');
      if (stack.length === 1) refuse('The XML is malformed: text outside the root element.');
      (stack[stack.length - 1] as XmlNode).text += source.slice(lt + 9, end);
      i = end + 3;
    } else if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      if (end === -1) refuse('The XML is malformed: a declaration is never closed.');
      // Only the XML declaration, and only first.
      if (!/^<\?xml[\s?]/i.test(source.slice(lt, lt + 8)) || lt !== source.search(/\S/)) {
        refuse('The XML contains a processing instruction, which is not allowed.');
      }
      i = end + 2;
    } else if (source.startsWith('<!', lt)) {
      refuse('The XML contains a declaration that is not allowed.');
    } else if (source.startsWith('</', lt)) {
      const end = source.indexOf('>', lt + 2);
      if (end === -1) refuse('The XML is malformed: a closing tag is never finished.');
      const name = source.slice(lt + 2, end).trim();
      const open = stack.pop() as XmlNode;
      if (stack.length === 0 || open.name !== name)
        refuse('The XML is malformed: tags do not match.');
      i = end + 1;
    } else {
      // An opening or self-closing tag. Quoted attribute values may contain ">".
      let j = lt + 1;
      let quote: string | null = null;
      while (j < n) {
        const c = source[j] as string;
        if (quote !== null) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
        j += 1;
      }
      if (j >= n) refuse('The XML is malformed: a tag is never finished.');
      const inner = source.slice(lt + 1, j);
      const selfClosing = inner.endsWith('/');
      const head = (selfClosing ? inner.slice(0, -1) : inner).trim();
      const name = /^[A-Za-z_][\w.:-]*/.exec(head)?.[0];
      if (name === undefined) refuse('The XML is malformed: a tag has no name.');
      const attributes = head.slice(name.length);
      assertNoBareAmpersand(attributes);
      nodes += 1;
      if (nodes > MAX_NODES) refuse('The XML has too many elements.');
      const node: XmlNode = { name, children: [], text: '' };
      const parent = stack[stack.length - 1] as XmlNode;
      if (stack.length === 1 && parent.children.length > 0) {
        refuse('The XML is malformed: more than one root element.');
      }
      parent.children.push(node);
      if (!selfClosing) {
        if (stack.length > MAX_DEPTH) refuse('The XML is nested too deeply.');
        stack.push(node);
      }
      i = j + 1;
    }
  }
  if (stack.length !== 1) refuse('The XML is malformed: a tag is never closed.');
  const document = root.children[0];
  if (document === undefined) refuse('The XML has no content.');
  return document;
}
