import type { TitleCard } from '@akiba/shared';
import { useEffect, useRef, type CSSProperties } from 'react';
import { stockFor } from '../lib/stock';

type Glow = CSSProperties & { '--c1': string; '--c2': string };

/**
 * The featured show's screen behind its ticket. Nothing is stretched past its own resolution: a
 * colour field from the cover fills the space, the banner runs as a wide strip across the top, and
 * the poster stands sharp on the right (wide screens only). Grain and a slow projector beam keep it
 * alive; all motion stops under reduced motion.
 */
export function CinemaBackdrop({ title, reduced }: { title: TitleCard; reduced: boolean }) {
  // AniList's dominant colour (or the stock one) and a deeper shade of it. The cover is never read
  // back through a canvas: asking the CDN for it with CORS made the browser fail the visible covers.
  const c1 = title.coverColor ?? stockFor(title);
  const c2 = `color-mix(in oklab, ${c1} 72%, black)`;
  const node = useRef<HTMLDivElement>(null);

  // The poster leans a little towards the pointer.
  useEffect(() => {
    const el = node.current;
    const hero = el?.parentElement;
    if (el === null || hero == null || reduced) return;
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const r = hero.getBoundingClientRect();
      el.style.setProperty('--mx', `${((event.clientX - r.left) / r.width - 0.5) * -18}px`);
      el.style.setProperty('--my', `${((event.clientY - r.top) / r.height - 0.5) * -14}px`);
    };
    hero.addEventListener('pointermove', onMove);
    return () => {
      hero.removeEventListener('pointermove', onMove);
    };
  }, [reduced]);

  return (
    <div
      ref={node}
      className="cine-bg"
      aria-hidden="true"
      data-still={reduced ? 'true' : undefined}
      style={{ '--c1': c1, '--c2': c2 } as Glow}
    >
      <div className="cine-bg__field" />
      {title.bannerUrl !== null && (
        <div className="cine-bg__strip">
          <img src={title.bannerUrl} alt="" decoding="async" />
        </div>
      )}
      <div className="cine-bg__beam" />
      <div className="cine-bg__grain" />
      {title.coverUrl !== null && (
        <div className="cine-bg__sheet">
          <img src={title.coverUrl} alt="" decoding="async" />
        </div>
      )}
      <div className="cine-bg__shade" />
    </div>
  );
}
