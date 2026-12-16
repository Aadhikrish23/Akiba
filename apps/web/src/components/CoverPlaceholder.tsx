import type { CSSProperties } from 'react';
import { initialsOf } from '../lib/cover';

/**
 * The hue (0 to 359) a title's stand-in tile is tinted with: a hash of its name, so the same title
 * always gets the same colour wherever it appears, and different titles spread over the wheel.
 */
export function coverHue(name: string): number {
  let hash = 2166136261;
  for (const char of name.trim().toLowerCase()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % 360;
}

/**
 * The one stand-in for a cover: a dark tile tinted from the title's hash, with the title printed on
 * it in the display face (or its initials where the space is small). It is used under every cover
 * image (so nothing is blank while the art loads or when there is none) and is the only
 * placeholder on the Shelf, in For you, and in the catalogue grid.
 *
 * Screen readers meet the title once. Where the title is already given beside the tile (a link, a
 * card's name) the tile is hidden from them (`announce` false); where it stands alone with no
 * cover it is one image named "<title>, no cover", and its printed text is not read a second time.
 * `plain` is the size and type class of the place it sits in; its text and note use
 * `${plain}-name` and `${plain}-note`.
 */
export function CoverPlaceholder({
  name,
  plain,
  initials = false,
  note = false,
  announce = false,
}: {
  name: string;
  plain: string;
  /** Print initials, not the whole name (thumbnails, avatars). */
  initials?: boolean;
  /** Say "No cover" on the tile. */
  note?: boolean;
  /** Stand alone for screen readers as "<name>, no cover". */
  announce?: boolean;
}) {
  return (
    <span
      className={`cover-tile ${plain}`}
      style={{ '--tile-hue': coverHue(name) } as CSSProperties}
      {...(announce ? { role: 'img', 'aria-label': `${name}, no cover` } : { 'aria-hidden': true })}
    >
      <span className={`${plain}-name`}>{initials ? initialsOf(name) : name}</span>
      {note && <span className={`${plain}-note cover-tile__note`}>No cover</span>}
    </span>
  );
}
