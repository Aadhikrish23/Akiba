import { initialsOf, revealCover, settleCover, useCover } from '../lib/cover';

/**
 * A cover over its own stand-in tile. The tile (the title, or initials where the space is small) is
 * there from the first paint; the image sits on top, invisible until it has loaded, then fades in.
 * With no cover, or one that will not load (after one more try), the tile stays and says "No cover".
 * The parent is `position: relative` with a fixed size or aspect ratio, so nothing shifts when the
 * image arrives. `plain` is the stand-in's class; its text and note use `${plain}-name` and `-note`.
 * The image is decorative: the name is next to it or on the tile.
 */
export function CoverImage({
  url,
  name,
  plain,
  initials = false,
  note = true,
  decorative = false,
}: {
  url: string | null;
  name: string;
  plain: string;
  /** Show initials, not the whole name (thumbnails, avatars). */
  initials?: boolean;
  /** Say "No cover" on the tile when there is none. */
  note?: boolean;
  /** The name is already given next to it (a link that names the show): hide the tile from readers. */
  decorative?: boolean;
}) {
  const cover = useCover(url);
  const missing = cover.failed || url === null;
  return (
    <>
      <span
        className={plain}
        {...(missing && note && !decorative
          ? { role: 'img', 'aria-label': `${name}, no cover` }
          : { 'aria-hidden': true })}
      >
        <span className={`${plain}-name`}>{initials ? initialsOf(name) : name}</span>
        {missing && note && <span className={`${plain}-note`}>No cover</span>}
      </span>
      {!missing && (
        <img
          key={cover.attempt}
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          className="cover-img"
          ref={settleCover}
          onLoad={revealCover}
          onError={cover.onError}
        />
      )}
    </>
  );
}
