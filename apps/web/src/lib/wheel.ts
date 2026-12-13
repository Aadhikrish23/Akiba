import { useEffect, type RefObject } from 'react';

/**
 * The mouse wheel scrolls the Now showing rail sideways while the pointer is over it, gliding to
 * where the wheel points rather than jumping. At either end the wheel goes back to scrolling the
 * page, so the rail never traps it. Trackpads that already scroll sideways are left alone.
 */
export function useWheelSideways(rail: RefObject<HTMLElement | null>, reduced: boolean): void {
  useEffect(() => {
    const el = rail.current;
    if (el === null) return undefined;
    let target = el.scrollLeft;
    let frame = 0;
    const glide = () => {
      const gap = target - el.scrollLeft;
      if (Math.abs(gap) < 1) {
        el.scrollLeft = target;
        frame = 0;
        return;
      }
      el.scrollLeft += gap * 0.22;
      frame = requestAnimationFrame(glide);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const room = el.scrollWidth - el.clientWidth;
      if (room <= 0) return;
      const step = event.deltaMode === 1 ? event.deltaY * 40 : event.deltaY;
      const from = frame === 0 ? el.scrollLeft : target;
      if ((from <= 0 && step < 0) || (from >= room - 1 && step > 0)) return;
      event.preventDefault();
      target = Math.min(room, Math.max(0, from + step * 1.4));
      if (reduced || typeof requestAnimationFrame !== 'function') {
        el.scrollLeft = target;
        return;
      }
      if (frame === 0) frame = requestAnimationFrame(glide);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', onWheel);
    };
  }, [rail, reduced]);
}
