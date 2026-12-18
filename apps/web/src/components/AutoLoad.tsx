import { useEffect, useRef } from 'react';

/**
 * The end of a paged list: asks for the next page by itself as it comes near the screen. `children`
 * is the "Load more" button, shown instead where the browser cannot watch for that, and after a
 * page has failed, so a failing request is never repeated in a loop.
 */
export function AutoLoad({
  onLoad,
  busy,
  failed,
  className,
  children,
}: {
  onLoad: () => void;
  busy: boolean;
  failed: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const end = useRef<HTMLDivElement>(null);
  const load = useRef(onLoad);
  load.current = onLoad;
  const auto = typeof IntersectionObserver !== 'undefined' && !failed;

  // A new observer after every page: if the end is still on screen, it asks again.
  useEffect(() => {
    const element = end.current;
    if (!auto || busy || element === null) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load.current();
      },
      { rootMargin: '0px 0px 600px 0px' },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, [auto, busy]);

  if (!auto) return <>{children}</>;
  return (
    <div ref={end} role="status" className={className ?? 'text-mute min-h-6 text-center text-sm'}>
      {busy ? 'Loading more…' : ''}
    </div>
  );
}
