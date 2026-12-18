import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Outlet, useEmbedded, useLocation } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { AssistantPanel } from '../components/assistant/AssistantPanel';
import { AssistantProvider, useAssistant } from '../components/assistant/AssistantProvider';
import { FloatingAsk } from '../components/FloatingAsk';
import { GlobalSearch } from '../components/GlobalSearch';
import { ProfileSetup } from '../components/ProfileSetup';
import { Button, Notice } from '../components/ui';
import { AiAccessProvider } from '../lib/aiAccess';
import { applyTheme, readTheme, watchTheme, type ThemeChoice } from '../lib/theme';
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

/** What the frame hands to its pages: the one log out, with its retries and messages. */
export interface ShellContext {
  readonly signOut: () => void;
}

/** Primary destinations: Home, the Shelf (library and catalogue) and On air (schedule and inbox). */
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
    to: '/shelf',
    label: 'Shelf',
    icon: (
      <Icon>
        <rect x="4" y="4" width="4.5" height="16" rx="1" />
        <rect x="10" y="4" width="4.5" height="16" rx="1" />
        <path d="m16.5 6 3.5 1-3 13-3.5-1" />
      </Icon>
    ),
  },
  {
    to: '/on-air',
    label: 'On air',
    icon: (
      <Icon>
        <rect x="3.5" y="6" width="17" height="12" rx="2" />
        <path d="m9 3 3 3 3-3" />
        <circle cx="12" cy="12" r="2.2" />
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
  const { state, client, deleting, retryRestore } = useAuth();
  const location = useLocation();
  const embedded = useEmbedded();
  const [signOutPhase, setSignOutPhase] = useState<'idle' | 'working' | 'failed'>('idle');
  const [scrolled, setScrolled] = useState(false);
  const [bannerGone, setBannerGone] = useState(readBannerDismissed);

  const signOut = useCallback(() => {
    setSignOutPhase('working');
    client.auth
      .logout()
      // Success ends the session, and the frame moves on to the log-in screen by itself.
      .catch(() => {
        // The server could not be told, so the session is still alive: never pretend otherwise.
        setSignOutPhase((phase) => (phase === 'working' ? 'failed' : phase));
      });
  }, [client]);

  // A failed log out keeps trying in the background until the server answers or the user stays.
  useEffect(() => {
    if (signOutPhase !== 'failed') return undefined;
    const timer = window.setTimeout(signOut, 8000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [signOutPhase, signOut]);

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
  if (state.status === 'unreachable') {
    return <Unreachable onRetry={retryRestore} />;
  }
  // A deletion in progress ends the session on purpose; its own screen takes over.
  if (state.status === 'signed-out' && deleting) return null;
  if (state.status === 'signed-out') {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    );
  }

  const bleed = location.pathname === '/';
  const showBanner = !state.user.emailVerified && !bannerGone;
  // With the banner showing, Home starts below it, so the bar is a plain bar, not a veil on the screen.
  const overHero = bleed && !scrolled && !showBanner;

  return (
    <InboxProvider>
      <AiAccessProvider>
        <AssistantProvider>
          <ShellFrame>
            <a
              href="#main"
              className="bg-ink text-paper absolute -top-20 left-2 z-50 rounded-sm px-4 py-2 focus:top-2"
            >
              Skip to content
            </a>
            <header
              className="shell-top border-rule flex items-center gap-x-4 border-b"
              data-over={overHero ? 'true' : undefined}
              data-embedded={embedded ? 'true' : undefined}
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
              <GlobalSearch />
              <MainNav />
              <AccountMenu
                name={state.user.displayName ?? state.user.email}
                email={state.user.email}
                onSignOut={signOut}
              />
            </header>
            <div
              className={`min-w-0 pb-40 min-[880px]:pb-28 ${bleed && !showBanner ? '' : 'min-[880px]:pt-16'}`}
            >
              {showBanner && (
                <VerifyBanner
                  onDismiss={() => {
                    setBannerGone(true);
                    try {
                      sessionStorage.setItem(BANNER_KEY, '1');
                    } catch {
                      // Private mode: it comes back on reload, which is fine.
                    }
                  }}
                />
              )}
              {signOutPhase !== 'idle' && (
                <div style={{ padding: '16px var(--gutter) 0' }}>
                  {signOutPhase === 'working' ? (
                    <Notice>Logging out…</Notice>
                  ) : (
                    <Notice tone="error">
                      <p>
                        Can&apos;t reach Akiba, so you are still logged in. We keep trying and will
                        log you out as soon as it answers.
                      </p>
                      <p className="mt-2 flex gap-4">
                        <Button variant="link" onClick={signOut}>
                          Try again now
                        </Button>
                        <Button
                          variant="link"
                          onClick={() => {
                            setSignOutPhase('idle');
                          }}
                        >
                          Stay logged in
                        </Button>
                      </p>
                    </Notice>
                  )}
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
                  {embedded && <ProfileSetup />}
                  <Outlet context={{ signOut } satisfies ShellContext} />
                </div>
              </main>
            </div>
            {/* Not in the nav: a round button in the corner, when the server has an assistant. */}
            <FloatingAsk />
            <AssistantPanel />
          </ShellFrame>
        </AssistantProvider>
      </AiAccessProvider>
    </InboxProvider>
  );
}

/**
 * The frame every signed-in page sits in. With the assistant panel open and pinned beside the page
 * (wide screens only, see index.css), the whole frame gives the panel its room, so nothing is covered.
 */
function ShellFrame({ children }: { children: ReactNode }) {
  const { open, docked } = useAssistant();
  return (
    <div className="min-h-dvh" data-assistant-docked={open && docked ? 'true' : 'false'}>
      {children}
    </div>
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
          {item.to === '/on-air' ? <InboxLabel label={item.label} /> : item.label}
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
  // Inside Hina, signing out is Hina's own button.
  const embedded = useEmbedded();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const initial = (name.trim()[0] ?? '?').toUpperCase();

  // A theme picked in another tab (or in Settings) shows here too.
  useEffect(() => watchTheme(setTheme), []);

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
      // Shift+Tab off the badge goes backwards out of the menu: close it too.
      if (event.key === 'Tab' && event.shiftKey && document.activeElement === button.current) {
        setOpen(false);
      }
    };
    // Tabbing past the last item leaves the panel: it closes rather than staying open over the page.
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="acct ml-2 min-[880px]:ml-3">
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
          {!embedded && (
            <button type="button" className="acct__item" onClick={onSignOut}>
              Log out
            </button>
          )}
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

const BANNER_KEY = 'akiba.verifyBannerDismissed';

function readBannerDismissed(): boolean {
  try {
    return sessionStorage.getItem(BANNER_KEY) === '1';
  } catch {
    return false;
  }
}

/** The session could not be checked (the server did not answer): not the same as being logged out. */
function Unreachable({ onRetry }: { onRetry: () => void }) {
  return (
    <main
      className="grid min-h-dvh place-items-center text-center"
      style={{ padding: 'var(--gutter)' }}
    >
      <div className="max-w-md">
        <h1 className="font-display mb-3 text-4xl font-black">Can&apos;t reach Akiba right now</h1>
        <p className="text-mute mb-6">
          You are still logged in. The server did not answer, so we could not open your shelf.
        </p>
        <Button variant="primary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </main>
  );
}

/** Q-04: an unverified account can use Akiba, but sharing needs a verified address. */
function VerifyBanner({ onDismiss }: { onDismiss: () => void }) {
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
    <section
      aria-label="Email not verified"
      className="border-rule bg-raised flex flex-wrap items-center gap-x-4 gap-y-1 border-b text-sm"
      style={{ padding: '10px var(--gutter)' }}
    >
      <p>Verify your email address to enable sharing. We sent you a link when you signed up.</p>
      {status === 'sent' ? (
        <p role="status">A new link is on its way.</p>
      ) : (
        <Button variant="link" className="!min-h-11" onClick={resend} busy={status === 'sending'}>
          Send the link again
        </Button>
      )}
      {status === 'error' && <p role="alert">Could not send the link. Try again later.</p>}
      <button
        type="button"
        className="text-mute hover:text-ink ml-auto grid size-11 place-items-center rounded-md"
        aria-label="Dismiss this notice"
        onClick={onDismiss}
      >
        <span aria-hidden="true">×</span>
      </button>
    </section>
  );
}
