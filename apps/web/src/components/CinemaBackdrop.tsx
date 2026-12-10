import type { TitleCard } from '@akiba/shared';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { stockFor } from '../lib/stock';

type Glow = CSSProperties & { '--c1': string; '--c2': string };

/**
 * Two colours from a cover, read from an 8×8 copy of it. A separate image asks for the cover with
 * CORS, so the visible images never depend on the CDN allowing it; any failure keeps the fallback.
 */
function useCoverColours(url: string | null, fallback: string): [string, string] {
  const [colours, setColours] = useState<[string, string]>([fallback, fallback]);
  useEffect(() => {
    // OffscreenCanvas is in every browser Akiba supports (and absent from test DOMs, which skip this).
    if (url === null || typeof OffscreenCanvas === 'undefined') return;
    let live = true;
    const probe = new Image();
    probe.crossOrigin = 'anonymous';
    probe.decoding = 'async';
    probe.onload = () => {
      try {
        const pen = new OffscreenCanvas(8, 8).getContext('2d', { willReadFrequently: true });
        if (pen === null) return;
        pen.drawImage(probe, 0, 0, 8, 8);
        const d = pen.getImageData(0, 0, 8, 8).data;
        const at = (x: number, y: number) => {
          const k = 4 * (y * 8 + x);
          return `rgb(${d[k] ?? 0} ${d[k + 1] ?? 0} ${d[k + 2] ?? 0})`;
        };
        if (live) setColours([at(5, 1), at(2, 6)]);
      } catch {
        // A cover without CORS taints the canvas: keep the fallback.
      }
    };
    probe.src = url;
    return () => {
      live = false;
      probe.onload = null;
    };
  }, [url]);
  return colours;
}

/**
 * The featured show's screen behind its ticket. Nothing is stretched past its own resolution: a
 * colour field from the cover fills the space, the banner runs as a wide strip across the top, and
 * the poster stands sharp on the right (wide screens only). Grain and a slow projector beam keep it
 * alive; all motion stops under reduced motion.
 */
export function CinemaBackdrop({ title, reduced }: { title: TitleCard; reduced: boolean }) {
  // AniList's dominant colour is there at once; the sampled pair replaces it when it loads.
  const [c1, c2] = useCoverColours(title.coverUrl, title.coverColor ?? stockFor(title));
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
