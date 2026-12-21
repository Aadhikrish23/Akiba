import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Link, useLocation } from '../lib/router';
import { reducedMotion } from '../lib/motion';
import { useHeadingFocus, usePageTitle } from '../lib/page';
import { AuthArt } from './AuthArt';

/** Which side the form was on last, so that it can glide across when it changes. */
let formSide: 'left' | 'right' | null = null;

/**
 * Frame of every signed-out screen: the form on one side, key art on the other. Sign up puts the
 * form on the right and plays an opening sequence; the others keep the poster wall.
 */
export function AuthLayout({
  title,
  heading = title,
  intro,
  children,
  footer,
}: {
  /** Names the page (the browser tab). */
  title: string;
  /** The large heading, where it says more than the page's name. */
  heading?: string;
  intro?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  usePageTitle(title);
  const headingRef = useHeadingFocus<HTMLHeadingElement>();
  const signUp = useLocation().pathname === '/register';
  const column = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const side = signUp ? 'right' : 'left';
    const was = formSide;
    formSide = side;
    const el = column.current;
    if (el === null || was === null || was === side) return;
    if (reducedMotion() || window.innerWidth < 900 || typeof el.animate !== 'function') return;
    const distance = (window.innerWidth - el.offsetWidth) * (side === 'right' ? -1 : 1);
    el.animate([{ transform: `translateX(${distance}px)` }, { transform: 'none' }], {
      duration: 700,
      easing: 'cubic-bezier(0.7, 0, 0.2, 1)',
    });
  }, [signUp]);

  return (
    <div className={`auth-split${signUp ? ' auth-split--signup' : ''}`}>
      <div ref={column} className="auth-col">
        <header>
          <Link to="/login" className="auth-brand">
            Akiba <span lang="ja">秋葉</span>
          </Link>
        </header>
        <main id="main" className="auth-main">
          <h1 ref={headingRef} tabIndex={-1} className="h-title outline-none">
            {heading}
          </h1>
          {intro !== undefined && <p className="text-mute mt-2 text-base">{intro}</p>}
          <div className="mt-8 grid gap-6">{children}</div>
          {footer !== undefined && (
            <footer className="border-rule mt-10 border-t pt-6 text-sm">{footer}</footer>
          )}
        </main>
      </div>
      <AuthArt kind={signUp ? 'opening' : 'wall'} />
    </div>
  );
}
