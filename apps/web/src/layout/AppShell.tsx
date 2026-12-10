import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import { FloatingAsk } from '../components/FloatingAsk';
import { Button, Notice } from '../components/ui';
import { AiAccessProvider } from '../lib/aiAccess';
import { describeError } from '../lib/errors';
import { applyTheme, readTheme, type ThemeChoice } from '../lib/theme';
import { InboxProvider, badgeText, useInbox } from '../lib/inbox';

interface NavItem {
  readonly to: string;
  readonly label: string;
  readonly end?: boolean;
  readonly icon: ReactNode;
}

/** One stroke width and one set of caps for every icon (doc 08 §2: icons are drawn, not glyphs). */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="size-6 shrink-0 fill-none stroke-current"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** Primary destinations. Each later milestone adds its own entry here (Schedule, …). */
const NAV: readonly NavItem[] = [
  {
    to: '/',
    label: 'Home',
    end: true,
    icon: (
      <Icon>
        <path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" />
      </Icon>
    ),
  },
  {
    to: '/discover',
    label: 'Discover',
    icon: (
      <Icon>
        <circle cx="12" cy="12" r="9" />
        <path d="m15.5 8.5-2 5-5 2 2-5z" />
      </Icon>
    ),
  },
  {
    to: '/library',
    label: 'Library',
    icon: (
      <Icon>
        <rect x="4" y="4" width="4.5" height="16" rx="1" />
        <rect x="10" y="4" width="4.5" height="16" rx="1" />
        <path d="m16.5 6 3.5 1-3 13-3.5-1" />
      </Icon>
    ),
  },
  {
    to: '/schedule',
    label: 'Schedule',
    icon: (
      <Icon>
        <rect x="4" y="5" width="16" height="15" rx="2" />
        <path d="M4 10h16M9 3v4M15 3v4" />
        <path d="M8.5 14.5h2M13.5 14.5h2" />
      </Icon>
    ),
  },
  {
    to: '/inbox',
    label: 'Inbox',
    icon: (
      <Icon>
        <path d="M4 13h4l1.5 3h5L16 13h4" />
        <path d="M5.5 5h13L20 13v6H4v-6z" />
      </Icon>
    ),
  },
];

/**
 * The signed-in frame: from 880 px up a fixed bar across the top (the wordmark, the links, the
 * account), which on Home lies over the cinema screen until the page scrolls; below 880 px a slim
 * top bar and a bottom tab bar. It is one `nav`, restyled by width, so there is one set of links.
 * Everything that is not signed in is bounced to the log-in screen, remembering where it was headed.
 */
export function AppShell() {
  const { state, client, deleting } = useAuth();
  const location = useLocation();
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [scrolled, setScrolled] = useState(false);

  // On Home the bar is see-through over the screen, and gets its own background once you scroll.
  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 48);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  if (state.status === 'loading') {
    return (
      <p aria-busy="true" role="status" className="text-mute" style={{ padding: 'var(--gutter)' }}>
        Loading…
      </p>
    );
  }
  // A deletion in progress ends the session on purpose; its own screen takes over.
  if (state.status === 'signed-out' && deleting) return null;
  if (state.status === 'signed-out') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  const bleed = location.pathname === '/';
  const signOut = () => {
    setSignOutError(null);
    client.auth.logout().catch((error: unknown) => {
      // The local session is gone either way; say so only if the server could not be told.
      setSignOutError(describeError(error).message);
    });
  };

  return (
    <InboxProvider>
      <AiAccessProvider>
        <div className="min-h-dvh">
          <a
            href="#main"
            className="bg-ink text-paper absolute -top-20 left-2 z-50 rounded-sm px-4 py-2 focus:top-2"
          >
            Skip to content
          </a>
          <header
            className="shell-top border-rule flex items-center gap-x-4 border-b"
            data-over={bleed && !scrolled ? 'true' : undefined}
            style={{ padding: '10px var(--gutter)' }}
          >
            <Link
              to="/"
              aria-label="Akiba"
              className="ui-nav-logo bg-accent text-on-accent grid size-11 shrink-0 -rotate-3 place-items-center rounded-md font-display text-3xl leading-none font-black min-[880px]:hidden"
            >
              <span lang="ja" aria-hidden="true">
                秋
              </span>
            </Link>
            <Link to="/" aria-label="Akiba" className="shell-top__word max-[879px]:hidden">
              AKIBA
            </Link>
            <MainNav />
            <AccountMenu
              name={state.user.displayName ?? state.user.email}
              email={state.user.email}
              onSignOut={signOut}
            />
          </header>
          <div className={`min-w-0 pb-40 min-[880px]:pb-28 ${bleed ? '' : 'min-[880px]:pt-16'}`}>
            {!state.user.emailVerified && <VerifyBanner />}
            {signOutError !== null && (
              <div style={{ padding: '16px var(--gutter) 0' }}>
                <Notice tone="error">{signOutError}</Notice>
              </div>
            )}
            <main
              id="main"
              tabIndex={-1}
              style={{ padding: bleed ? '0 0 28px' : '28px var(--gutter)' }}
            >
              {/* One centred column for every screen, so wide windows have equal margins; a page
                that is narrower than the column sits in its middle. Home's cinema screen runs edge
                to edge instead and centres its own sections. */}
              <div
                key={location.pathname}
                className={
                  bleed
                    ? 'route-in w-full'
                    : 'route-in mx-auto w-full max-w-[1280px] [&>*]:mx-auto [&>*]:w-full'
                }
              >
                <Outlet />
              </div>
            </main>
          </div>
          {/* Not in the nav: a round button in the corner, only when the assistant is on. */}
          <FloatingAsk />
        </div>
      </AiAccessProvider>
    </InboxProvider>
  );
}

/** The main navigation. The assistant is not here: it is the floating "Ask" button. */
function MainNav() {
  return (
    <nav
      aria-label="Main"
      className="border-rule bg-paper fixed inset-x-0 bottom-0 z-40 flex justify-around border-t px-1.5 pt-1.5 pb-[calc(6px+env(safe-area-inset-bottom))] min-[880px]:static min-[880px]:z-auto min-[880px]:ml-auto min-[880px]:gap-1 min-[880px]:border-0 min-[880px]:bg-transparent min-[880px]:p-0"
    >
      {NAV.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end === true}
          className={({ isActive }) =>
            `ui-nav shell-link relative flex flex-1 flex-col items-center gap-0.5 rounded-md px-1 py-2 text-xs font-medium min-[880px]:min-h-11 min-[880px]:flex-none min-[880px]:justify-center min-[880px]:px-3 min-[880px]:text-[0.9375rem] min-[880px]:[&>svg]:hidden ${
              isActive ? 'is-active' : ''
            }`
          }
        >
          {item.icon}
          {item.to === '/inbox' ? <InboxLabel label={item.label} /> : item.label}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * The account button at the end of the bar: a round badge with the first letter of the name. It
 * opens a small panel with the name, the theme choice, Settings and Log out. Escape, a click
 * outside or picking Settings closes it, and focus goes back to the badge.
 */
function AccountMenu({
  name,
  email,
  onSignOut,
}: {
  name: string;
  email: string;
  onSignOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const initial = (name.trim()[0] ?? '?').toUpperCase();

  // A new page closes it.
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return undefined;
    panel.current?.querySelector<HTMLElement>('button, a')?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="acct ml-auto min-[880px]:ml-3">
      <button
        ref={button}
        type="button"
        className="acct__badge"
        aria-label={`Account: ${name}`}
        aria-expanded={open}
        aria-controls="account-panel"
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span aria-hidden="true">{initial}</span>
      </button>
      {open && (
        <div ref={panel} id="account-panel" className="acct__panel">
          <div className="acct__who">
            <p className="truncate font-bold" data-testid="account-name">
              {name}
            </p>
            {email !== name && <p className="text-mute truncate text-xs">{email}</p>}
          </div>
          <div role="group" aria-labelledby="account-theme" className="acct__theme">
            <p id="account-theme" className="acct__label">
              Theme
            </p>
            <div className="acct__seg">
              {(['system', 'light', 'dark'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={theme === value}
                  onClick={() => {
                    setTheme(value);
                    applyTheme(value);
                  }}
                >
                  {value === 'system' ? 'Device' : value === 'light' ? 'Light' : 'Dark'}
                </button>
              ))}
            </div>
          </div>
          <Link to="/settings" className="acct__item">
            Settings
          </Link>
          <button type="button" className="acct__item" onClick={onSignOut}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

/** "Inbox" with the unread count; the count is words for a screen reader, not just a number. */
function InboxLabel({ label }: { label: string }) {
  const { unread } = useInbox();
  return (
    <>
      {label}{' '}
      {unread !== null && unread > 0 && (
        <span className="bg-accent text-on-accent absolute top-0.5 right-2 inline-grid h-5 min-w-5 place-items-center rounded-full px-1.5 text-xs leading-none font-bold min-[880px]:-top-0.5 min-[880px]:-right-1">
          {badgeText(unread)} <span className="sr-only">unread</span>
        </span>
      )}
    </>
  );
}

/** Q-04: an unverified account can use Akiba, but sharing needs a verified address. */
function VerifyBanner() {
  const { client } = useAuth();
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const resend = () => {
    setStatus('sending');
    client.auth
      .resendVerification()
      .then(() => {
        setStatus('sent');
      })
      .catch(() => {
        setStatus('error');
      });
  };
  return (
    <div
      className="border-rule bg-raised flex flex-wrap items-center gap-x-4 gap-y-1 border-b text-sm"
      style={{ padding: '10px var(--gutter)' }}
    >
      <p>Verify your email address to enable sharing. We sent you a link when you signed up.</p>
      {status === 'sent' ? (
        <p role="status">A new link is on its way.</p>
      ) : (
        <Button variant="link" onClick={resend} busy={status === 'sending'}>
          Send the link again
        </Button>
      )}
      {status === 'error' && <p role="alert">Could not send the link. Try again later.</p>}
    </div>
  );
}
